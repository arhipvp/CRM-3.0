import json
from io import BytesIO
from threading import Event
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import httpx
import openai
from apps.policies.ai_service import PolicyRecognitionError
from apps.policies.services.recognition import (
    _recognition_payload,
    recognize_policy_files,
)
from django.test import SimpleTestCase, TestCase, override_settings
from PIL import Image


def chunk(text="", finish=None, **extra):
    delta = SimpleNamespace(content=text, reasoning_content="PRIVATE")
    return SimpleNamespace(
        choices=[SimpleNamespace(delta=delta, finish_reason=finish)], **extra
    )


def answer(*, number="DEMO-1", start="2026-03-01", amount=1320, vin="", contractor=""):
    return json.dumps(
        {
            "client_name": "Тест",
            "policy": {
                "policy_number": number,
                "start_date": start,
                "end_date": "2027-02-28",
                "insurance_type": "ОСАГО",
                "insurance_company": "Пример",
                "contractor": contractor,
                "sales_channel": "",
                "vehicle_brand": "",
                "vehicle_model": "",
                "vehicle_vin": vin,
            },
            "payments": [
                {"amount": amount, "payment_date": start, "actual_payment_date": start}
            ],
        },
        ensure_ascii=False,
    )


@override_settings(
    AI_DIAGNOSTICS_ENABLED=False, POLICY_RECOGNITION_VISION_FALLBACK_ENABLED=True
)
class RecognitionFallbackTests(SimpleTestCase):
    def setUp(self):
        self.events = []
        self.drafts = []
        self.files = [
            {"id": "p", "name": "полис.docx", "text": "Полис № DEMO-1"},
            {"id": "q", "name": "чек.docx", "text": "Оплачено"},
        ]
        self.now = 100
        self.enterContext(
            patch("apps.policies.ai_service.time.monotonic", lambda: self.now)
        )

    def recognize(self, *, deadline=700):
        def save(data):
            self.events.append("draft")
            self.drafts.append(data)

        return _recognition_payload(
            [{"fileId": "missing", "status": "error"}],
            self.files,
            company_names=[],
            type_names=[],
            bank_names=[],
            deadline=deadline,
            on_draft=save,
            on_stage=self.events.append,
        )

    @patch(
        "apps.policies.ai_service._resolve_ai_client_config",
        return_value=("k", "u", "m"),
    )
    @patch("apps.policies.ai_service.openai.OpenAI")
    def test_slow_extraction_leaves_less_time_for_verification(self, sdk, _config):
        def respond(**kwargs):
            self.now += 350 if self.now == 100 else 20
            self.assertTrue(kwargs["stream"])
            return (part for part in [chunk(answer(number=str(self.now)), "stop")])

        sdk.return_value.chat.completions.create.side_effect = respond
        result = self.recognize(deadline=500)
        self.assertEqual(self.events, ["extracting", "draft", "verifying"])
        self.assertEqual([c.kwargs["timeout"] for c in sdk.call_args_list], [90, 50])
        self.assertEqual([c.kwargs["max_retries"] for c in sdk.call_args_list], [0, 0])
        self.assertEqual(result["verification"], {"status": "verified"})
        self.assertEqual(result["results"][1]["data"]["policy"]["policy_number"], "470")
        draft = self.drafts[0]
        self.assertEqual(draft["results"][1]["data"]["policy"]["policy_number"], "450")
        self.assertEqual(
            draft["verification"], {"status": "unverified", "reason": "timeout"}
        )

    @patch(
        "apps.policies.ai_service._resolve_ai_client_config",
        return_value=("k", "u", "m"),
    )
    @patch("apps.policies.ai_service.openai.OpenAI")
    def test_expired_deadline_does_not_send_request(self, sdk, _config):
        result = self.recognize(deadline=self.now)
        sdk.assert_not_called()
        self.assertEqual(result["results"][1]["error"]["code"], "ai_timeout")
        self.assertNotIn("verification", result)

    def stream(self, *streams, files=None, recover=False, base_url="url"):
        self.journal = []
        with patch(
            "apps.policies.ai_service._resolve_ai_client_config",
            return_value=("key", base_url, "model"),
        ), patch("apps.policies.ai_service.openai.OpenAI") as sdk:
            create = sdk.return_value.chat.completions.create
            create.side_effect = streams
            result = _recognition_payload(
                [],
                files or self.files,
                company_names=[],
                type_names=[],
                bank_names=[],
                deadline=700,
                on_draft=self.drafts.append,
                on_stage=self.events.append,
                on_event=lambda kind, data: self.journal.append((kind, data)),
                recover_from_history=recover,
            )
            self.assertEqual(create.call_count, len(streams))
            return result

    @override_settings(AI_API_KEY=uuid4().hex, AI_BASE_URL="https://example.invalid/v1")
    def test_real_sdk_processes_sse_without_paid_calls(self):
        requests = []

        def respond(request):
            requests.append(json.loads(request.content))
            tokens = [answer()[:23], answer()[23:]]
            events = []
            for index, token in enumerate(tokens):
                event = {
                    "id": "local",
                    "created": 123,
                    "object": "chat.completion.chunk",
                    "model": "test",
                    "choices": [
                        {
                            "index": 0,
                            "delta": {"content": token},
                            "finish_reason": "stop" if index else None,
                        }
                    ],
                }
                events.append("data: " + json.dumps(event, ensure_ascii=False) + "\n\n")
            return httpx.Response(
                200,
                headers={"Content-Type": "text/event-stream"},
                content="".join(events) + "data: [DONE]\n\n",
            )

        sdk = openai.OpenAI
        with httpx.Client(transport=httpx.MockTransport(respond)) as http, patch(
            "apps.policies.ai_service.openai.OpenAI",
            side_effect=lambda **opts: sdk(http_client=http, **opts),
        ):
            result = self.recognize()
        self.assertEqual(result["verification"]["status"], "verified")
        self.assertEqual(len(requests), 2)
        for request in requests:
            self.assertTrue(request["stream"])
            self.assertTrue(request["stream_options"]["include_usage"])

    def test_stream_journal_has_text_usage_and_image_dimensions_only(self):
        image = BytesIO()
        Image.new("RGB", (80, 80)).save(image, format="PNG")
        usage = SimpleNamespace(prompt_tokens=10, completion_tokens=20, total_tokens=30)

        def response():
            yield chunk(answer()[:25])
            yield chunk(answer()[25:], "stop")
            yield SimpleNamespace(choices=[], usage=usage)

        result = self.stream(
            response(),
            response(),
            files=[
                {
                    "id": "p",
                    "name": "полис.png",
                    "content": image.getvalue(),
                    "text": "",
                }
            ],
        )
        self.assertEqual(result["verification"]["status"], "verified")
        events = json.dumps(self.journal, ensure_ascii=False)
        self.assertNotIn("base64", events)
        self.assertNotIn("PRIVATE", events)
        self.assertIn("80x80", events)
        self.assertEqual(
            "".join(d["text"] for k, d in self.journal if k == "response_delta"),
            answer() * 2,
        )
        self.assertEqual(
            [
                d["usage"]["total_tokens"]
                for k, d in self.journal
                if k == "response_end"
            ],
            [30, 30],
        )

    @staticmethod
    def interrupted_stream():
        yield chunk(id="gen_first")
        raise TimeoutError()

    @patch("apps.policies.ai_service.recover_answer")
    def test_extraction_without_id_skips_history(self, history):
        timeout = openai.APITimeoutError(
            request=httpx.Request("POST", "https://polza.ai/api/v1/chat/completions")
        )
        result = self.stream(timeout, recover=True, base_url="https://polza.ai/api/v1")
        history.assert_not_called()
        self.assertEqual(self.events, ["extracting"])
        self.assertEqual(result["results"][0]["error"]["code"], "ai_timeout")
        self.assertTrue(
            any(
                kind == "warning" and "ID генерации" in data["message"]
                for kind, data in self.journal
            )
        )

    @patch("apps.policies.ai_service.recover_answer")
    def test_recovered_first_answer_skips_paid_verification(self, history):
        history.return_value = answer()
        result = self.stream(
            self.interrupted_stream(), recover=True, base_url="https://polza.ai/api/v1/"
        )
        self.assertEqual(self.events, ["extracting", "recovering"])
        self.assertEqual(result, self.drafts[0])
        self.assertTrue(result["recovered"])
        self.assertEqual(
            result["verification"], {"status": "unverified", "reason": "recovered"}
        )
        history.assert_called_once()
        self.assertEqual(history.call_args.kwargs["generation_id"], "gen_first")
        request = next(d for k, d in self.journal if k == "request")
        self.assertNotIn("fingerprint", request)
        self.assertEqual(request["stage"], "extracting")
        self.assertEqual(
            [d for k, d in self.journal if k == "recovered"],
            [{"stage": "extracting", "text": answer()}],
        )

    @patch("apps.policies.ai_service.recover_answer")
    def test_verification_recovers_only_its_own_stream(self, history):
        def extraction():
            yield chunk(answer(), "stop", id="gen_first")

        def verification():
            yield chunk("incomplete", id="gen_second")
            raise ConnectionError("broken")

        history.return_value = answer(number="CHECKED")
        result = self.stream(
            extraction(),
            verification(),
            recover=True,
            base_url="https://polza.ai/api/v1",
        )
        self.assertTrue(result["recovered"])
        self.assertEqual(result["verification"], {"status": "verified"})
        self.assertEqual(
            result["results"][0]["data"]["policy"]["policy_number"], "CHECKED"
        )
        self.assertEqual(history.call_args.kwargs["generation_id"], "gen_second")
        self.assertEqual(self.events, ["extracting", "verifying", "recovering"])
        self.assertEqual(
            [d["stage"] for k, d in self.journal if k == "recovered"], ["verifying"]
        )

    @patch("apps.policies.ai_service.recover_answer")
    def test_verification_without_frames_does_not_reuse_first_id_or_replace_valid_draft(
        self, history
    ):
        def extraction():
            yield chunk(answer(), "stop", id="gen_first")

        result = self.stream(
            extraction(),
            TimeoutError(),
            recover=True,
            base_url="https://polza.ai/api/v1",
        )
        history.assert_not_called()
        self.assertNotIn("recovered", result)
        self.assertEqual(result["verification"]["status"], "unverified")
        self.assertEqual(result["results"], self.drafts[0]["results"])

    @patch("apps.policies.ai_service.recover_answer")
    def test_no_history_for_old_jobs_other_hosts_and_rejected_requests(self, history):
        self.stream(TimeoutError(), base_url="https://polza.ai/api/v1")
        self.stream(TimeoutError(), recover=True, base_url="https://example.invalid/v1")
        error = Exception("Unauthorized")
        error.status_code = 401
        self.stream(error, recover=True, base_url="https://polza.ai/api/v1")
        history.assert_not_called()

    @patch("apps.policies.ai_service.recover_answer")
    def test_invalid_or_missing_log_does_not_create_draft(self, history):
        for content in [
            None,
            answer()[:-1],
            answer() + " trailing",
            answer(start="2026-02-31"),
            answer(vin="INVALID"),
            answer(amount=0),
            "{}",
        ]:
            with self.subTest(content=content):
                history.return_value = content
                result = self.stream(
                    self.interrupted_stream(),
                    recover=True,
                    base_url="https://polza.ai/api/v1",
                )
                history.assert_called_once()
                history.reset_mock()
                self.assertFalse(self.drafts)
                self.assertNotIn("recovered", result)
                self.assertEqual(result["results"][0]["status"], "error")
                self.assertNotIn("recovered", [k for k, _ in self.journal])

    def test_complete_draft_survives_disconnect(self):
        def broken():
            yield chunk(answer())
            raise ConnectionError("PRIVATE")

        result = self.stream(broken())
        self.assertEqual(
            result["verification"], {"status": "unverified", "reason": "unavailable"}
        )
        self.assertEqual(len(self.drafts), 1)
        self.assertNotIn("PRIVATE", str(self.journal))

    def test_partial_json_never_becomes_a_draft(self):
        def broken():
            yield chunk(answer()[:-1])

        result = self.stream(broken())
        self.assertFalse(self.drafts)
        self.assertEqual(result["results"][0]["status"], "error")

    @patch("apps.policies.recognition_stream.IDLE_SECONDS", 0.15)
    def test_idle_socket_recovers_draft_without_waiting_for_eof(self):
        release = Event()

        def stalled():
            yield chunk(answer())
            release.wait(5)

        try:
            result = self.stream(stalled())
            self.assertEqual(
                result["verification"], {"status": "unverified", "reason": "timeout"}
            )
            self.assertEqual(len(self.drafts), 1)
        finally:
            release.set()

    @patch("apps.policies.recognition_stream.IDLE_SECONDS", 0.10)
    def test_idle_before_first_visible_text_does_not_wait_for_global_deadline(self):
        for initial in ([], [chunk(id="gen_test")]):
            with self.subTest(initial=bool(initial)):
                release = Event()

                def stalled():
                    yield from initial
                    release.wait(5)

                try:
                    result = self.stream(stalled())
                    self.assertFalse(release.is_set())
                    self.assertEqual(
                        result["results"][0]["error"]["code"], "ai_timeout"
                    )
                    self.assertFalse(self.drafts)
                    self.assertNotIn("PRIVATE", str(self.journal))
                    if initial:
                        self.assertIn("gen_test", str(self.journal))
                    end = next(
                        data for kind, data in self.journal if kind == "response_end"
                    )
                    self.assertEqual(end["frames"], len(initial))
                    self.assertIsNone(end["first_token_ms"])
                finally:
                    release.set()

    @patch("apps.policies.recognition_stream.USAGE_GRACE_SECONDS", 0.05)
    def test_stop_does_not_wait_for_socket_close(self):
        release = Event()

        def response():
            yield chunk(answer(), "stop")
            release.wait(5)

        try:
            result = self.stream(response(), response())
            self.assertEqual(result["verification"]["status"], "verified")
        finally:
            release.set()

    def test_partial_verification_preserves_first_answer(self):
        def response(done):
            yield chunk(answer() if done else answer()[:70], "stop" if done else None)

        result = self.stream(response(True), response(False))
        self.assertEqual(
            result["verification"], {"status": "unverified", "reason": "unavailable"}
        )
        self.assertEqual(self.events, ["extracting", "verifying"])

    @patch("apps.policies.ai_service._chat_request")
    def test_provider_error_body_not_persisted(self, chat):
        error = Exception("private content")
        error.status_code = 400
        error.body = {"message": "private content"}
        chat.side_effect = error
        result = self.recognize()
        self.assertNotIn("private content", json.dumps(result))
        self.assertEqual(result["results"][1]["error"]["code"], "ai_invalid_request")

    @patch("apps.policies.ai_service._chat_request")
    def test_late_verification_returns_snapshot_with_files(self, chat):
        def respond(*args, **kwargs):
            self.now += 301
            return answer(number=str(self.now))

        chat.side_effect = respond
        result = self.recognize()
        self.assertEqual(result, self.drafts[0])
        self.assertEqual(result["verification"]["reason"], "timeout")
        self.assertEqual(
            [r["fileId"] for r in result["results"]], ["missing", "p", "q"]
        )
        self.assertEqual(result["results"][0]["status"], "error")
        self.assertEqual(result["results"][1]["data"]["policy"]["policy_number"], "401")
        self.assertNotIn("data", result["results"][2])
        self.assertEqual(chat.call_count, 2)

    @patch("apps.policies.ai_service._chat")
    def test_vision_outage_returns_unverified_draft(self, chat):
        image = BytesIO()
        Image.new("RGB", (50, 50)).save(image, format="PNG")
        self.files = [
            {"id": "p", "name": "полис.png", "content": image.getvalue(), "text": ""}
        ]
        chat.side_effect = [
            answer(),
            PolicyRecognitionError("Сервис недоступен", status_code=503),
        ]
        result = self.recognize()
        self.assertEqual(self.events, ["extracting", "draft", "verifying"])
        self.assertEqual(
            result["verification"], {"status": "unverified", "reason": "unavailable"}
        )
        self.assertEqual(result["results"], self.drafts[0]["results"])
        self.assertEqual(self.drafts[0]["verification"]["reason"], "timeout")
        self.assertNotIn("image_url", json.dumps(result))

    @patch("apps.policies.ai_service._chat")
    def test_unsafe_draft_is_not_exposed_on_timeout(self, chat):
        for draft in (
            answer(vin="INVALID"),
            answer(number=""),
            answer(start="2026-02-31"),
            answer(start="2027-03-01"),
            answer(contractor="Неверный контрагент"),
            answer(amount="неизвестно"),
            answer(amount=-10),
            "{}",
        ):
            with self.subTest(draft=draft):
                chat.side_effect = [
                    draft,
                    PolicyRecognitionError("Таймаут", code="ai_timeout"),
                ]
                result = self.recognize()
                self.assertEqual(self.drafts, [])
                self.assertNotIn("verification", result)
                self.assertTrue(all(r["status"] == "error" for r in result["results"]))

    @patch("apps.policies.ai_service._chat")
    def test_invalid_verification_only_keeps_the_validated_draft(self, chat):
        for invalid in ("bad-json", "{}"):
            with self.subTest(invalid=invalid):
                chat.reset_mock()
                chat.side_effect = [answer(), invalid]
                result = self.recognize()
                self.assertEqual(chat.call_count, 2)
                self.assertEqual(result["verification"]["status"], "unverified")
                self.assertEqual(result["results"], self.drafts[-1]["results"])

    @patch("apps.policies.ai_service._chat")
    def test_no_fallback_or_paid_retries_on_invalid_first_response_or_auth_error(
        self, chat
    ):
        for replies in (
            ["bad-json"],
            [PolicyRecognitionError("Таймаут", code="ai_timeout")],
            [answer(), PolicyRecognitionError("Ошибка авторизации", status_code=401)],
        ):
            with self.subTest(replies=replies):
                chat.reset_mock()
                chat.side_effect = replies
                result = self.recognize()
                self.assertEqual(chat.call_count, len(replies))
                self.assertNotIn("verification", result)
                self.assertTrue(all(r["status"] == "error" for r in result["results"]))

    @patch("apps.policies.ai_service._chat")
    def test_synchronous_path_does_not_expose_draft(self, chat):
        chat.side_effect = [
            answer(),
            PolicyRecognitionError("Таймаут", code="ai_timeout"),
        ]
        result = self.recognize(deadline=None)
        self.assertEqual(self.events, [])
        self.assertEqual(set(result), {"results"})
        self.assertEqual(result["results"][1]["error"]["code"], "ai_timeout")


@override_settings(AI_DIAGNOSTICS_ENABLED=False)
class RecognitionSnapshotTests(TestCase):
    @patch("apps.policies.services.recognition.build_drive_file_tree_map")
    @patch(
        "apps.policies.services.recognition.download_drive_file", return_value=b"doc"
    )
    @patch("apps.policies.services.recognition.extract_text_from_bytes")
    @patch("apps.policies.ai_service._chat_request")
    def test_snapshot_reconciles_source_vin_and_keeps_only_file_references(
        self, chat, extract, _download, tree
    ):
        tree.return_value = {"id": {"name": "пример.docx"}}
        extract.return_value = "Договор страхования. VIN WAUZZZF4XNN010456"
        chat.side_effect = [answer(), TimeoutError()]
        snapshots = []
        result = recognize_policy_files(
            SimpleNamespace(drive_folder_id="folder"),
            ["missing", "id", "id"],
            deadline=float("inf"),
            on_draft=snapshots.append,
        )
        self.assertEqual([result], snapshots)
        missing, primary = result["results"]
        self.assertEqual(missing["error"]["code"], "file_not_found")
        self.assertEqual(primary["data"]["policy"]["vehicle_vin"], "WAUZZZF4XNN010456")
        self.assertNotIn(extract.return_value, json.dumps(result, ensure_ascii=False))
