import subprocess
from datetime import timedelta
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


@override_settings(POLICY_RECOGNITION_BUDGET_SECONDS=600)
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
        verified = {**self.draft, "verification": {"status": "verified"}}
        observed = []

        def recognize(
            deal,
            file_ids,
            *,
            deadline,
            on_stage,
            on_draft,
            on_event,
            recover_from_history,
        ):
            self.assertTrue(recover_from_history)
            on_stage("extracting")
            on_event("response_delta", {"text": "Полис"})
            observed.append(self.detail(job).data)
            on_draft(self.draft)
            on_stage("verifying")
            observed.append(self.api_client.get(self.latest).data)
            return verified

        with patch.object(jobs, "recognize_policy_files", side_effect=recognize):
            jobs.execute_recognition(job.pk)
        self.assertEqual([o["stage"] for o in observed], ["extracting", "verifying"])
        self.assertTrue(all(o["result"] is None for o in observed))
        done = self.detail(job)
        self.assertEqual(done.data["stage"], "completed")
        self.assertEqual(done.data["result"], verified)
        events = list(job.recognition_events.order_by("id"))
        self.assertEqual(
            [event.kind for event in events],
            ["stage", "stage", "stage", "response_delta", "stage", "result"],
        )
        self.assertEqual(events[3].data["text"], "Полис")
        self.assertEqual(events[-1].data, verified)
        self.assertIn("no-store", done.headers["Cache-Control"])
        self.assertEqual(self.api_client.get(self.latest).data["result"], verified)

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
        job.started_at -= timedelta(seconds=350)
        ExternalJob.objects.filter(pk=job.pk).update(
            result=self.draft, started_at=job.started_at
        )
        with patch(
            "subprocess.run", side_effect=subprocess.TimeoutExpired("worker", 250)
        ) as process:
            run_one(job)
        self.assertAlmostEqual(process.call_args.kwargs["timeout"], 250, delta=3)
        self.assertEqual(self.detail(job).data["result"], self.draft)
        self.assertEqual(self.detail(job).data["status"], "succeeded")
        # A late callback cannot overwrite a terminal result.
        jobs.interrupt_recognition(job.pk, timed_out=False)
        self.assertEqual(self.detail(job).data["result"], self.draft)

    def test_abandoned_worker_without_draft_is_not_retried(self):
        job = self.claim()
        ExternalJob.objects.filter(pk=job.pk).update(
            started_at=timezone.now() - timedelta(hours=1)
        )
        self.assertFalse(process_next_external_job())
        self.assertEqual(self.detail(job).data["status"], "failed")
        self.assertEqual(self.detail(job).data["error"], jobs.TIMEOUT_ERROR)
        self.assertIsNone(jobs.claim_recognition())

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
    @patch("apps.policies.ai_service.recover_answer", return_value=None)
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
        self.assertEqual(job.result["verification"]["status"], "unverified")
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
            self.assertEqual(self.detail(job).data["stage"], "recovering")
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
        self.assertEqual(
            result["verification"], {"status": "unverified", "reason": "recovered"}
        )
        response = self.api_client.get(f"/api/v1/external-jobs/{job.pk}/events/")
        self.assertNotContains(response, "PRIVATE")
        events = response.json()["events"]
        self.assertEqual(
            [e["data"]["text"] for e in events if e["kind"] == "recovered"], [answer()]
        )
        self.assertEqual(events[-1]["data"], result)

    def test_two_pass_request_can_take_longer_than_five_minutes(self):
        job = self.claim()
        Deal.objects.filter(pk=self.deal.pk).update(drive_folder_id="folder")
        service = "apps.policies.services.recognition"
        stages = []

        def fake_chat(*args, **kwargs):
            stages.append(self.detail(job).data["stage"])
            clock.monotonic.return_value += 180
            return answer()

        with (
            patch.object(jobs, "time") as clock,
            patch("apps.policies.ai_service.time", clock),
            patch(
                f"{service}.build_drive_file_tree_map",
                return_value={"a": {"name": "a.docx"}},
            ),
            patch(f"{service}.download_drive_file", return_value=b"data"),
            patch(f"{service}.extract_text_from_bytes", return_value="Полис"),
            patch("apps.policies.ai_service._chat", side_effect=fake_chat),
        ):
            clock.monotonic.return_value = 10
            jobs.execute_recognition(job.pk)
        self.assertEqual(stages, ["extracting", "verifying"])
        messages = [
            event.data["message"]
            for event in job.recognition_events.filter(kind="processing")
        ]
        self.assertIn("Режим распознавания — текст", messages)
        self.assertIn("Файл «a.docx» обработан", messages)
        response = self.detail(job).data
        self.assertEqual(response["status"], "succeeded")
        self.assertEqual(response["result"]["verification"], {"status": "verified"})
        self.assertEqual(
            response["result"]["results"][0]["error"]["code"], "file_not_found"
        )
        self.assertEqual(response["result"]["results"][1]["fileId"], "a")
