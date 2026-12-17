from datetime import timedelta
from threading import Event
from unittest.mock import patch
from uuid import uuid4

from apps.clients.models import Client
from apps.common.tests.auth_utils import AuthenticatedAPITestCase
from apps.deals.models import Deal
from apps.documents.models import ExternalJob, PolicyRecognitionEvent
from apps.documents.recognition_events import RecognitionEventWriter
from apps.documents.views import ExternalJobEventsView
from apps.policies.services.recognition_jobs import maintain_recognitions
from django.contrib.auth.models import User
from django.utils import timezone


class RecognitionEventTests(AuthenticatedAPITestCase):
    def setUp(self):
        super().setUp()
        self.enterContext(patch("apps.clients.signals.ensure_client_folder"))
        self.enterContext(patch("apps.deals.signals.ensure_deal_folder"))
        self.user = User.objects.create_user(username="seller")
        self.authenticate(self.user)
        self.deal = Deal.objects.create(
            title="Полис",
            client=Client.objects.create(name="Тест"),
            seller=self.user,
            status="open",
            stage_name="initial",
        )
        self.job = ExternalJob.objects.create(
            created_by=self.user,
            kind=ExternalJob.Kind.POLICY_RECOGNITION,
            status=ExternalJob.Status.RUNNING,
            payload={"deal_id": str(self.deal.pk)},
            started_at=timezone.now(),
        )
        self.url = f"/api/v1/external-jobs/{self.job.pk}/events/"
        self.emit = RecognitionEventWriter(self.job.pk)
        self.addCleanup(self.emit.flush)

    @patch.object(ExternalJobEventsView, "page_size", 2)
    def test_batch_and_resume_without_repeating_events(self):
        self.emit("request", {"model": "qwen"})
        self.emit("response_delta", {"text": "Полис "})
        self.emit("response_delta", {"text": "777"})
        self.emit("response_end", {})
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertIn("no-store", response.headers["Cache-Control"])
        first = response.json()
        self.assertEqual(first["status"], "running")
        self.assertTrue(first["has_more"])
        self.assertEqual(
            [e["kind"] for e in first["events"]], ["request", "response_delta"]
        )
        self.assertEqual(first["events"][1]["data"], {"text": "Полис 777"})
        self.assertEqual(first["next_after"], first["events"][1]["id"])
        last = self.client.get(self.url, {"after": first["next_after"]}).json()
        self.assertFalse(last["has_more"])
        self.assertEqual([e["kind"] for e in last["events"]], ["response_end"])
        empty = self.client.get(self.url, {"after": last["next_after"]}).json()
        self.assertEqual(empty["events"], [])
        self.assertEqual(empty["next_after"], last["next_after"])

    def test_flush_during_stalled_stream(self):
        # The test transaction is private to this thread. Observe the write call.
        saved = Event()
        self.emit.interval = 0.02
        with patch.object(
            self.emit, "_save", side_effect=lambda *_: saved.set()
        ) as save:
            self.emit("response_delta", {"text": "ответ"})
            self.assertTrue(saved.wait(2))
            self.emit.flush()
            save.assert_called_once_with("response_delta", {"text": "ответ"})

    def test_sensitive_protocol_fields_excluded(self):
        marker = uuid4().hex
        self.emit(
            "request",
            {
                "api_key": marker,
                "headers": {"Authorization": marker},
                "messages": [
                    {"text": "Фамилия", "reasoning_content": marker},
                    {"image_url": {"url": f"data:image/jpeg;base64,{marker}"}},
                ],
            },
        )
        response = self.client.get(self.url)
        self.assertNotContains(response, marker)
        self.assertContains(response, "Фамилия")

    def test_denies_non_author_even_admin_and_revoked_access(self):
        self.emit("stage", {"stage": "preparing"})
        other = User.objects.create_superuser(username="other")
        self.authenticate(other)
        self.assertEqual(self.client.get(self.url).status_code, 404)
        self.authenticate(self.user)
        Deal.objects.filter(pk=self.deal.pk).update(seller=other)
        self.assertEqual(self.client.get(self.url).status_code, 404)

    def test_expired_events_are_hidden_then_purged(self):
        self.emit("request", {"text": "полис"})
        self.assertTrue(self.job.recognition_events.exists())
        ExternalJob.objects.filter(pk=self.job.pk).update(
            status="failed", finished_at=timezone.now() - timedelta(hours=25)
        )
        self.assertEqual(self.client.get(self.url).status_code, 404)
        maintain_recognitions()
        self.emit("response_end", {"text": "late"})
        self.assertFalse(PolicyRecognitionEvent.objects.filter(job=self.job).exists())

    def test_invalid_cursor_and_unrelated_job(self):
        for value in ("-1", "x", str(2**63), "", "1.5"):
            with self.subTest(value=value):
                self.assertEqual(
                    self.client.get(self.url, {"after": value}).status_code, 400
                )
        ExternalJob.objects.filter(pk=self.job.pk).update(
            kind=ExternalJob.Kind.DEAL_DRIVE_LIST
        )
        self.assertEqual(self.client.get(self.url).status_code, 404)
