import logging
import subprocess
import sys
import time
from uuid import UUID

from apps.policies.services.recognition_jobs import (
    claim_recognition,
    execute_recognition,
    interrupt_recognition,
    maintain_recognitions,
    refresh_overdue,
    remaining_seconds,
)
from django.conf import settings
from django.core.management.base import BaseCommand
from django.db import close_old_connections

logger = logging.getLogger(__name__)


def run_one(job):
    # A transport read timeout is not a wall-clock deadline. Isolate blocking
    # Drive, PDF and provider calls so even a stalled client cannot hold the queue.
    command = [
        sys.executable,
        str(settings.BASE_DIR / "manage.py"),
        "run_policy_recognition_worker",
        "--skip-checks",
        "--execute",
        str(job.pk),
    ]
    try:
        with subprocess.Popen(command) as process:
            try:
                while True:
                    try:
                        code = process.wait(timeout=max(0, remaining_seconds(job)))
                    except subprocess.TimeoutExpired:
                        # Sending the request replaces the preparation deadline.
                        # Refresh only at a deadline, not on a polling loop.
                        job.refresh_from_db()
                        refresh_overdue(job)
                        if job.finished_at:
                            return
                        continue
                    if code:
                        raise subprocess.CalledProcessError(code, command)
                    return
            finally:
                if process.poll() is None:
                    process.kill()
    except (OSError, subprocess.CalledProcessError) as exc:
        logger.error("Policy recognition job=%s failed: %s", job.pk, type(exc).__name__)
        interrupt_recognition(job.pk, timed_out=False)


class Command(BaseCommand):
    help = "Выполняет фоновые задания распознавания полисов."

    def add_arguments(self, parser):
        parser.add_argument("--once", action="store_true")
        parser.add_argument("--execute", type=UUID, help="Внутренний запуск задания")

    def handle(self, *args, **options):
        if options["execute"]:
            execute_recognition(options["execute"])
            return
        next_cleanup = 0
        while True:
            close_old_connections()
            if time.monotonic() >= next_cleanup:
                maintain_recognitions()
                next_cleanup = time.monotonic() + 30
            job = claim_recognition()
            if job:
                run_one(job)
            if options["once"]:
                return
            if not job:
                time.sleep(max(0.1, settings.EXTERNAL_JOB_POLL_SECONDS))
