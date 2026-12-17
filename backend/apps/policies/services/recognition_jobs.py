"""Очередь распознавания полисов. Платное задание запускается только один раз."""

import logging
import time
from datetime import timedelta

from apps.common.drive import DriveError
from apps.deals.models import Deal
from apps.documents.external_jobs import create_external_job
from apps.documents.models import ExternalJob, PolicyRecognitionEvent
from apps.documents.recognition_events import RecognitionEventWriter
from django.conf import settings
from django.db import transaction
from django.db.models import Case, Q, Value, When
from django.utils import timezone

from ..permissions import user_can_modify_deal
from .recognition import PolicyRecognitionFolderMissing, recognize_policy_files

logger = logging.getLogger(__name__)
KIND = ExternalJob.Kind.POLICY_RECOGNITION
Status = ExternalJob.Status
RETENTION = timedelta(hours=24)
TIMEOUT_ERROR = "Время распознавания истекло. Не удалось подготовить черновик полиса."
WORKER_ERROR = "Обработка полиса прервана. Попробуйте ещё раз."


def _jobs():
    return ExternalJob.objects.filter(kind=KIND)


def _budget():
    return timedelta(seconds=settings.POLICY_RECOGNITION_BUDGET_SECONDS)


def _deal_for(user, deal_id):
    if not user.is_active:
        return None
    deal = Deal.objects.filter(pk=deal_id).first()
    if deal and user_can_modify_deal(user, deal):
        return deal
    return None


def can_read_recognition(job, user):
    return (
        job.created_by_id == user.pk
        and (not job.finished_at or job.finished_at > timezone.now() - RETENTION)
        and bool(_deal_for(user, job.payload["deal_id"]))
    )


def _user_jobs(user, deal_id):
    return _jobs().filter(created_by=user, payload__deal_id=str(deal_id))


def latest_recognition(user, deal_id):
    return (
        _user_jobs(user, deal_id)
        .filter(
            Q(finished_at__isnull=True) | Q(finished_at__gt=timezone.now() - RETENTION)
        )
        .order_by("-created_at")
        .first()
    )


@transaction.atomic
def enqueue_recognition(user, deal, file_ids):
    # Serialize concurrent submissions even when no job exists yet.
    Deal.objects.select_for_update().only("id").get(pk=deal.pk)
    jobs = _user_jobs(user, deal.pk)
    _expire_overdue(jobs)
    current = jobs.filter(status__in=[Status.QUEUED, Status.RUNNING]).first()
    if current:
        if set(current.payload["file_ids"]) == set(file_ids):
            return current
        return None
    job = create_external_job(
        kind=KIND,
        user=user,
        payload={
            "deal_id": str(deal.pk),
            "file_ids": list(dict.fromkeys(file_ids)),
            "recover_from_history": True,
        },
    )
    RecognitionEventWriter(job.pk)(
        "stage", {"stage": "queued", "files": len(job.payload["file_ids"])}
    )
    return job


def _finish(jobs, *, result=None, error=""):
    now = timezone.now()
    return jobs.update(
        status=Status.FAILED if error else Status.SUCCEEDED,
        result=result,
        error=error,
        finished_at=now,
        updated_at=now,
    )


def _expire_overdue(jobs):
    cutoff = timezone.now() - _budget()
    waiting = jobs.filter(status=Status.QUEUED, created_at__lte=cutoff)
    _finish(waiting, error="Время ожидания в очереди истекло. Попробуйте ещё раз.")
    running = jobs.filter(status=Status.RUNNING, started_at__lte=cutoff)
    finish_timeout(running)


def finish_timeout(running):
    # Only on_draft writes a non-null result before completion. It has already
    # passed the policy schema checks and carries the manual review warning.
    now = timezone.now()
    running.update(
        status=Case(
            When(result__isnull=True, then=Value(Status.FAILED)),
            default=Value(Status.SUCCEEDED),
        ),
        error=Case(
            When(result__isnull=True, then=Value(TIMEOUT_ERROR)), default=Value("")
        ),
        finished_at=now,
        updated_at=now,
    )


def maintain_recognitions():
    _expire_overdue(_jobs())
    # Soft deletion alone would leave personal data in the result column.
    now = timezone.now()
    PolicyRecognitionEvent.objects.filter(
        job__finished_at__lte=now - RETENTION
    ).delete()
    _jobs().filter(finished_at__lte=now - RETENTION).update(
        result=None, payload={}, error="", deleted_at=now, updated_at=now
    )


@transaction.atomic
def claim_recognition():
    queued = _jobs().filter(
        status=Status.QUEUED, attempts=0, created_at__gt=timezone.now() - _budget()
    )
    job = queued.select_for_update(skip_locked=True).order_by("created_at").first()
    if not job:
        return None
    now = timezone.now()
    if not queued.filter(pk=job.pk).update(
        status=Status.RUNNING, started_at=now, updated_at=now, attempts=1
    ):
        return None
    job.started_at = now
    job.status = Status.RUNNING
    job.attempts = 1
    return job


def remaining_seconds(job):
    return (job.started_at + _budget() - timezone.now()).total_seconds()


def refresh_overdue(job):
    # A worker may have been stopped during deployment. Never requeue the AI call.
    if job.status in (Status.RUNNING, Status.QUEUED):
        if (job.started_at or job.created_at) + _budget() <= timezone.now():
            _expire_overdue(_jobs().filter(pk=job.pk))
            job.refresh_from_db()
    return job


def interrupt_recognition(job_id, *, timed_out):
    running = _jobs().filter(pk=job_id, status=Status.RUNNING)
    if timed_out:
        finish_timeout(running)
    else:
        _finish(running, error=WORKER_ERROR)


def execute_recognition(job_id):
    running = _jobs().filter(pk=job_id, status=Status.RUNNING)
    job = running.select_related("created_by").first()
    if job is None:
        return
    # Protect the paid steps even if the child command is invoked twice.
    job.payload["stage"] = "preparing"
    if not running.filter(payload__stage__isnull=True).update(
        payload=job.payload, updated_at=timezone.now()
    ):
        return
    deadline = time.monotonic() + remaining_seconds(job)
    events = RecognitionEventWriter(job.pk)

    def report_stage(stage):
        job.payload["stage"] = stage
        if time.monotonic() >= deadline or not running.update(
            payload=job.payload, updated_at=timezone.now()
        ):
            raise TimeoutError
        events("stage", {"stage": stage})
        logger.info("Policy recognition job=%s stage=%s", job.pk, stage)

    def store_draft(draft):
        running.update(result=draft, updated_at=timezone.now())

    try:
        deal = _deal_for(job.created_by, job.payload["deal_id"])
        if not deal:
            _finish(running, error="Нет доступа к сделке.")
            return
        if time.monotonic() >= deadline:
            raise TimeoutError
        events(
            "stage",
            {
                "stage": "preparing",
                "budget_seconds": settings.POLICY_RECOGNITION_BUDGET_SECONDS,
            },
        )
        try:
            result = recognize_policy_files(
                deal,
                job.payload["file_ids"],
                deadline=deadline,
                on_stage=report_stage,
                on_draft=store_draft,
                on_event=events,
                recover_from_history=job.payload.get("recover_from_history") is True,
            )
        finally:
            events.flush()
        if time.monotonic() >= deadline:
            finish_timeout(running)
        else:
            events("result", result)
            _finish(running, result=result)
    except TimeoutError:
        finish_timeout(running)
    except PolicyRecognitionFolderMissing as exc:
        _finish(running, error=str(exc))
    except DriveError:
        _finish(running, error="Не удалось получить файлы сделки из Google Drive.")
    except Exception as exc:
        logger.error("Policy recognition job=%s failed: %s", job.pk, type(exc).__name__)
        _finish(running, error=WORKER_ERROR)
