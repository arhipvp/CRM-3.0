"""Запись событий распознавания без блокировки на каждом токене ответа."""

import logging
from threading import Event, Lock, Thread

from django.db import connections, transaction

from .models import ExternalJob, PolicyRecognitionEvent

logger = logging.getLogger(__name__)

_PRIVATE_FIELDS = {
    "api_key",
    "authorization",
    "headers",
    "image_url",
    "base64",
    "reasoning",
    "reasoning_content",
    "reasoning_details",
}


def _public_data(value):
    if isinstance(value, dict):
        return {
            k: _public_data(v)
            for k, v in value.items()
            if k.lower() not in _PRIVATE_FIELDS
        }
    if isinstance(value, list):
        return [_public_data(v) for v in value]
    if isinstance(value, str) and value.startswith("data:image/"):
        return "[изображение]"
    return value


class RecognitionEventWriter:
    """One writer per job. Flush deltas even when the next network read stalls."""

    interval = 0.5

    def __init__(self, job_id):
        self.job_id = job_id
        self._lock = Lock()
        self._parts = []
        self._stop = None

    def __call__(self, kind: str, data: dict):
        with self._lock:
            if kind == "response_delta":
                self._parts.append(data["text"])
                if self._stop is None:
                    self._stop = Event()
                    Thread(target=self._pump, args=(self._stop,), daemon=True).start()
                return
            self._finish_stream()
            self._save(kind, data)

    def flush(self):
        with self._lock:
            self._finish_stream()

    def _finish_stream(self):
        if self._stop is not None:
            self._stop.set()
            self._stop = None
        self._flush_parts()

    def _pump(self, stop):
        try:
            while not stop.wait(self.interval):
                with self._lock:
                    if not stop.is_set():
                        self._flush_parts()
        finally:
            # Connections are thread-local, including those created by the ORM.
            connections.close_all()

    def _flush_parts(self):
        if self._parts:
            self._save("response_delta", {"text": "".join(self._parts)})
            self._parts.clear()

    def _save(self, kind, data):
        try:
            with transaction.atomic():
                # Serialize event IDs with job completion and never resurrect a log.
                active = ExternalJob.objects.select_for_update().filter(
                    pk=self.job_id,
                    kind=ExternalJob.Kind.POLICY_RECOGNITION,
                    finished_at__isnull=True,
                )
                if active.exists():
                    PolicyRecognitionEvent.objects.create(
                        job_id=self.job_id, kind=kind, data=_public_data(data)
                    )
        except Exception as exc:
            # A logging failure must not discard a paid response or leak its text.
            logger.warning(
                "Policy recognition event failed job=%s error=%s",
                self.job_id,
                type(exc).__name__,
            )
