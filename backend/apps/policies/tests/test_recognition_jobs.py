import subprocess
from datetime import datetime, timedelta
from unittest.mock import patch
from urllib.parse import quote
from uuid import uuid4

import httpx
from apps.clients.models import Client
from apps.common.tests.auth_utils import AuthenticatedAPITestCase
from apps.deals.models import Deal
from apps.documents.external_jobs import process_next_external_job
from apps.documents.management.commands.run_policy_recognition_worker import run_one
from apps.documents.models import ExternalJob
from apps.policies.services import recognition_jobs as jobs
from apps.policies.tests.test_recognition_fallback import answer, chunk
from django.contrib.auth.models import User
from django.test import override_settings
from django.utils import timezone


@override_settings(
    POLICY_RECOGNITION_BUDGET_SECONDS=600,
    POLICY_RECOGNITION_PREPARATION_SECONDS=60,
    POLICY_RECOGNITION_RESPONSE_SECONDS=300,
)
class RecognitionJobTests(AuthenticatedAPITestCase):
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
        self.latest = f"/api/v1/policies/recognize/latest/?deal_id={self.deal.pk}"
        self.draft = {
            "results": [{"fileId": "a", "status": "parsed", "data": {"policy": {}}}],
            "verification": {"status": "unverified", "reason": "timeout"},
        }

    def start(self, files=("a", "b")):
        return self.api_client.post(
            "/api/v1/policies/recognize/?async=1",
            {"deal_id": str(self.deal.id), "file_ids": list(files)},
            format="json",
        )

    def detail(self, job):
        return self.api_client.get(f"/api/v1/external-jobs/{job.pk}/")

    def claim(self):
        self.assertEqual(self.start().status_code, 202)
        return jobs.claim_recognition()

    def test_only_one_submission_per_deal_for_user(self):
        self.assertIsNone(self.api_client.get(self.latest).data)
        first = self.start(["a", "b", "a"])
        self.assertEqual(first.status_code, 202)
        self.assertEqual(first.data["stage"], "queued")
        self.assertNotIn("payload", first.data)
        self.assertIsNone(first.data["deadline_at"])
        self.assertEqual(self.start(["b", "a"]).data["id"], first.data["id"])
        self.assertEqual(self.start(["c"]).status_code, 409)
        self.assertEqual(ExternalJob.objects.get().payload["file_ids"], ["a", "b"])
        self.assertFalse(process_next_external_job())
        job = jobs.claim_recognition()
        self.assertIsNone(jobs.claim_recognition())
        self.assertEqual(self.detail(job).data["stage"], "preparing")
        self.assertEqual(self.start().data["id"], first.data["id"])
        self.assertEqual(self.api_client.get(self.latest).data["id"], first.data["id"])

    def test_progress_draft_hidden_and_success_restored(self):
        job = self.claim()
        completed = {"results": self.draft["results"]}
        observed = []

        def recognize(
            deal,
            file_ids,
            *,
            deadline,
            on_stage,
            on_request,
            on_draft,
            on_event,
            recover_from_history,
        ):
            self.assertTrue(recover_from_history)
            on_stage("extracting")
            self.assertIsNone(self.detail(job).data["deadline_at"])
            expires = on_request()
            self.assertAlmostEqual(
                (expires - timezone.now()).total_seconds(), 300, delta=2
            )
            on_event("response_delta", {"text": "Полис"})
            observed.append(self.detail(job).data)
            on_draft(self.draft)
            self.assertEqual(
                datetime.fromisoformat(observed[0]["deadline_at"]), expires
            )
            observed.append(self.api_client.get(self.latest).data)
            return completed

        with patch.object(jobs, "recognize_policy_files", side_effect=recognize):
            jobs.execute_recognition(job.pk)
        self.assertEqual([o["stage"] for o in observed], ["extracting", "extracting"])
        self.assertTrue(all(o["result"] is None for o in observed))
        done = self.detail(job)
        self.assertEqual(done.data["stage"], "completed")
        self.assertEqual(done.data["result"], completed)
        events = list(job.recognition_events.order_by("id"))
        self.assertEqual(
            [event.kind for event in events],
            ["stage", "stage", "stage", "response_delta", "result"],
        )
        self.assertEqual(events[3].data["text"], "Полис")
        self.assertEqual(events[-1].data, completed)
        self.assertIn("no-store", done.headers["Cache-Control"])
        self.assertEqual(self.api_client.get(self.latest).data["result"], completed)

    def test_permissions_for_submit_execute_and_read(self):
        job = self.claim()
        other = User.objects.create_superuser(username="other")
        self.authenticate(other)
        self.assertEqual(self.detail(job).status_code, 404)
        self.assertEqual(self.start().status_code, 403)
        self.assertEqual(self.api_client.get(self.latest).status_code, 404)
        self.authenticate(self.user)
        Deal.objects.filter(pk=self.deal.pk).update(seller=other)
        with patch.object(jobs, "recognize_policy_files") as ai:
            jobs.execute_recognition(job.pk)
        ai.assert_not_called()
        job.refresh_from_db()
        self.assertEqual(job.status, "failed")
        self.assertEqual(self.detail(job).status_code, 404)
        self.assertEqual(self.api_client.get(self.latest).status_code, 404)

    def test_second_child_cannot_repeat_an_active_request(self):
        job = self.claim()
        with patch.object(jobs, "recognize_policy_files") as recognize:

            def reenter(*args, on_stage, **kwargs):
                on_stage("extracting")
                jobs.execute_recognition(job.pk)
                return {"results": []}

            recognize.side_effect = reenter
            jobs.execute_recognition(job.pk)
        recognize.assert_called_once()
        self.assertEqual(self.detail(job).data["status"], "succeeded")

    def test_intermediate_result_removed_on_unexpected_failure(self):
        job = self.claim()

        def fail(*args, on_draft, **kwargs):
            on_draft(self.draft)
            raise RuntimeError("private content")

        with patch.object(
            jobs, "recognize_policy_files", side_effect=fail
        ) as recognize:
            jobs.execute_recognition(job.pk)
            jobs.execute_recognition(job.pk)
        recognize.assert_called_once()
        job.refresh_from_db()
        self.assertEqual(job.status, "failed")
        self.assertIsNone(job.result)
        self.assertNotIn("private content", self.detail(job).data["error"])
        self.assertIsNone(jobs.claim_recognition())

    def test_deadline_kills_stalled_process_and_publishes_only_saved_draft(self):
        job = self.claim()
        now = job.started_at
        payload = {
            **job.payload,
            "deadline_at": (now + timedelta(seconds=330)).isoformat(
                timespec="microseconds"
            ),
        }
        ExternalJob.objects.filter(pk=job.pk).update(result=self.draft, payload=payload)

        with (
            patch("subprocess.Popen") as popen,
            patch.object(jobs, "timezone") as clock,
        ):
            process = popen.return_value.__enter__.return_value
            process.poll.return_value = None
            clock.now.return_value = now

            def wait(timeout):
                clock.now.return_value += timedelta(seconds=timeout)
                raise subprocess.TimeoutExpired("worker", timeout)

            process.wait.side_effect = wait
            run_one(job)
            self.assertEqual(
                [call.kwargs["timeout"] for call in process.wait.call_args_list],
                [60, 270],
            )
            process.kill.assert_called_once()
        self.assertEqual(self.detail(job).data["result"], self.draft)
        self.assertEqual(self.detail(job).data["status"], "succeeded")
        # A late callback cannot overwrite a terminal result.
        jobs.interrupt_recognition(job.pk, timed_out=False)
        self.assertEqual(self.detail(job).data["result"], self.draft)

    def test_abandoned_worker_without_draft_is_not_retried(self):
        job = self.claim()
        job.payload["deadline_at"] = (timezone.now() - timedelta(seconds=1)).isoformat(
            timespec="microseconds"
        )
        ExternalJob.objects.filter(pk=job.pk).update(payload=job.payload)
        self.assertFalse(process_next_external_job())
        self.assertEqual(self.detail(job).data["status"], "failed")
        self.assertEqual(self.detail(job).data["error"], jobs.TIMEOUT_ERROR)
        self.assertIsNone(jobs.claim_recognition())

    def test_expired_preparation_stops_before_paid_request(self):
        job = self.claim()
        with patch.object(jobs, "timezone") as clock:
            clock.now.return_value = job.started_at + timedelta(seconds=60)
            jobs.maintain_recognitions()
        self.assertEqual(self.detail(job).data["error"], jobs.PREPARATION_ERROR)
        self.assertIsNone(self.detail(job).data["deadline_at"])

    def test_legacy_running_job_keeps_original_deadline(self):
        job = self.claim()
        job.payload.pop("preparation_deadline_at")
        ExternalJob.objects.filter(pk=job.pk).update(payload=job.payload)
        with patch.object(jobs, "timezone") as clock:
            clock.now.return_value = job.started_at + timedelta(seconds=350)
            jobs.maintain_recognitions()
            self.assertEqual(self.detail(job).data["status"], "running")
            clock.now.return_value = job.started_at + timedelta(seconds=600)
            jobs.maintain_recognitions()
            self.assertEqual(self.detail(job).data["status"], "failed")

    def test_queue_does_not_run_stale_requests(self):
        self.start()
        job = ExternalJob.objects.get()
        ExternalJob.objects.filter(pk=job.pk).update(
            created_at=timezone.now() - timedelta(seconds=601)
        )
        self.assertIsNone(jobs.claim_recognition())
        jobs.maintain_recognitions()
        self.assertIsNone(jobs.claim_recognition())
        self.assertEqual(self.detail(job).data["status"], "failed")
        self.assertEqual(self.detail(job).data["attempts"], 0)

    def test_expired_result_hidden_and_erased(self):
        job = self.claim()
        yesterday = timezone.now() - timedelta(hours=24)
        ExternalJob.objects.filter(pk=job.pk).update(
            result=self.draft, finished_at=yesterday, status="succeeded"
        )
        other = ExternalJob.objects.create(
            kind=ExternalJob.Kind.DEAL_DRIVE_LIST,
            created_by=self.user,
            finished_at=yesterday,
            status="succeeded",
            result={"files": []},
        )
        self.assertIsNone(self.api_client.get(self.latest).data)
        self.assertEqual(self.detail(job).status_code, 404)
        jobs.maintain_recognitions()
        expired = ExternalJob.objects.with_deleted().get(pk=job.pk)
        self.assertFalse(job.recognition_events.exists())
        self.assertIsNone(expired.result)
        self.assertEqual(expired.payload, {})
        self.assertIsNotNone(expired.deleted_at)
        self.assertEqual(self.detail(other).data["result"], other.result)

    @override_settings(AI_API_KEY=uuid4().hex, POLICY_RECOGNITION_MODEL="test-model")
    @patch("apps.policies.recognition_stream.recover_answer", return_value=None)
    def test_stream_disconnect_restores_draft_and_replayable_journal(self, _history):
        job = self.claim()
        Deal.objects.filter(pk=self.deal.pk).update(drive_folder_id="folder")
        service = "apps.policies.services.recognition"

        def broken():
            yield chunk(answer()[:30])
            yield chunk(answer()[30:])
            raise ConnectionError("internal detail")

        with (
            patch(
                f"{service}.build_drive_file_tree_map",
                return_value={"a": {"name": "a.docx"}},
            ),
            patch(f"{service}.download_drive_file", return_value=b"data"),
            patch(f"{service}.extract_text_from_bytes", return_value="Полис DEMO-1"),
            patch("apps.policies.ai_service.openai.OpenAI") as sdk,
        ):
            create = sdk.return_value.chat.completions.create
            create.return_value = broken()
            jobs.execute_recognition(job.pk)
        create.assert_called_once()
        job.refresh_from_db()
        self.assertEqual(job.status, "succeeded")
        self.assertNotIn("verification", job.result)
        request = job.recognition_events.get(kind="request")
        self.assertEqual(
            datetime.fromisoformat(request.data["deadline_at"]),
            datetime.fromisoformat(self.detail(job).data["deadline_at"]),
        )
        response = self.api_client.get(f"/api/v1/external-jobs/{job.pk}/events/")
        self.assertNotContains(response, "internal detail")
        self.assertNotContains(response, "PRIVATE")
        events = response.json()["events"]
        self.assertEqual(
            "".join(e["data"]["text"] for e in events if e["kind"] == "response_delta"),
            answer(),
        )
        self.assertEqual(events[-1]["data"], job.result)

    @override_settings(
        AI_API_KEY=uuid4().hex,
        AI_BASE_URL="https://polza.ai/api/v1",
        POLICY_RECOGNITION_MODEL="test-model",
    )
    def test_new_job_recovers_from_log_without_another_completion(self):
        job = self.claim()
        Deal.objects.filter(pk=self.deal.pk).update(drive_folder_id="folder")
        service = "apps.policies.services.recognition"
        paths = []
        link = "https://example.org/полис"

        def broken():
            yield chunk('{"policy":', id="gen_test")
            raise ConnectionError()

        def respond(request):
            self.assertEqual(request.method, "GET")
            paths.append(request.url.path)
            if request.url.path.endswith("/log"):
                messages = create.call_args.kwargs["messages"]
                user = messages[-1]
                self.assertIn(link, user["content"])
                encoded = user["content"].replace(link, quote(link, safe=":/"))
                choice = {
                    "finishReason": "stop",
                    "message": {
                        "role": "assistant",
                        "content": answer(),
                        "reasoning": "PRIVATE",
                    },
                }
                return httpx.Response(
                    200,
                    json={
                        "generationId": "gen_test",
                        "isTruncated": False,
                        "request": {
                            "model": "test-model",
                            "messages": [*messages[:-1], {**user, "content": encoded}],
                        },
                        "response": {"choices": [choice]},
                    },
                )
            return httpx.Response(
                200,
                json={
                    "id": "gen_test",
                    "status": "completed",
                    "hasLog": True,
                    "finishReason": "stop",
                },
            )

        client = httpx.Client(transport=httpx.MockTransport(respond))
        with (
            patch(
                f"{service}.build_drive_file_tree_map",
                return_value={"a": {"name": "a.docx"}},
            ),
            patch(f"{service}.download_drive_file", return_value=b"data"),
            patch(
                f"{service}.extract_text_from_bytes",
                return_value=f"Полис DEMO-1 {link}",
            ),
            patch("apps.policies.ai_service.openai.OpenAI") as sdk,
            patch("apps.policies.polza_history.httpx.Client", return_value=client),
        ):
            create = sdk.return_value.chat.completions.create
            create.return_value = broken()
            jobs.execute_recognition(job.pk)
        create.assert_called_once()
        path = "/api/v1/history/generations/gen_test"
        self.assertEqual(paths, [path, path + "/log"])
        result = self.detail(job).data["result"]
        self.assertTrue(result["recovered"])
        self.assertNotIn("verification", result)
        response = self.api_client.get(f"/api/v1/external-jobs/{job.pk}/events/")
        self.assertNotContains(response, "PRIVATE")
        events = response.json()["events"]
        self.assertEqual(
            [e["data"]["text"] for e in events if e["kind"] == "recovered"], [answer()]
        )
        self.assertEqual(events[-1]["data"], result)

    def test_request_deadline_starts_after_preparation_and_cannot_restart(self):
        job = self.claim()
        called = []

        def delayed(*args, on_request, **kwargs):
            clock.now.return_value += timedelta(seconds=30)
            monotonic.monotonic.return_value += 30
            expires = on_request()
            called.append(expires)
            with self.assertRaises(TimeoutError):
                on_request()
            clock.now.return_value += timedelta(seconds=299)
            monotonic.monotonic.return_value += 299
            jobs.maintain_recognitions()
            return {"results": []}

        with (
            patch.object(jobs, "timezone") as clock,
            patch.object(jobs, "time") as monotonic,
            patch.object(jobs, "recognize_policy_files", side_effect=delayed),
        ):
            clock.now.return_value = job.started_at
            monotonic.monotonic.return_value = 10
            jobs.execute_recognition(job.pk)
        self.assertEqual(called, [job.started_at + timedelta(seconds=330)])
        self.assertEqual(self.detail(job).data["status"], "succeeded")
        self.assertEqual(
            datetime.fromisoformat(
                self.api_client.get(self.latest).data["deadline_at"]
            ),
            called[0],
        )
