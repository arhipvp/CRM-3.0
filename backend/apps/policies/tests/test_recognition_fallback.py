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


def iter_response(text):
    yield chunk(text, "stop")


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
    def test_single_paid_call_with_no_sdk_retries(self, sdk, _config):
        create = sdk.return_value.chat.completions.create
        create.return_value = (part for part in [chunk(answer(), "stop")])
        result = self.recognize(deadline=500)
        self.assertEqual(self.events, ["extracting", "draft"])
        create.assert_called_once()
        self.assertTrue(create.call_args.kwargs["stream"])
        self.assertEqual(sdk.call_args.kwargs["max_retries"], 0)
        self.assertNotIn("verification", result)
        self.assertEqual(result["field_issues"], [])
        self.assertEqual([result], self.drafts)
        self.assertEqual(
            result["results"][1]["data"]["policy"]["policy_number"], "DEMO-1"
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
        self.assertEqual(result["field_issues"], [])
        self.assertEqual(len(requests), 1)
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
            files=[
                {
                    "id": "p",
                    "name": "полис.png",
                    "content": image.getvalue(),
                    "text": "",
                }
            ],
        )
        self.assertEqual(result["field_issues"], [])
        events = json.dumps(self.journal, ensure_ascii=False)
        self.assertNotIn("base64", events)
        self.assertNotIn("PRIVATE", events)
        self.assertIn("80x80", events)
        self.assertEqual(
            "".join(d["text"] for k, d in self.journal if k == "response_delta"),
            answer(),
        )
        self.assertEqual(
            [
                d["usage"]["total_tokens"]
                for k, d in self.journal
                if k == "response_end"
            ],
            [30],
        )

    @staticmethod
    def interrupted_stream():
        yield chunk(id="gen_first")
        raise TimeoutError()

    @patch("apps.policies.recognition_stream.recover_answer")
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

    @patch("apps.policies.recognition_stream.recover_answer")
    def test_recovered_first_answer_skips_paid_verification(self, history):
        history.return_value = answer()
        result = self.stream(
            self.interrupted_stream(), recover=True, base_url="https://polza.ai/api/v1/"
        )
        self.assertEqual(self.events, ["extracting"])
        self.assertEqual(result, self.drafts[0])
        self.assertTrue(result["recovered"])
        self.assertNotIn("verification", result)
        history.assert_called_once()
        self.assertEqual(history.call_args.kwargs["generation_id"], "gen_first")
        request = next(d for k, d in self.journal if k == "request")
        self.assertNotIn("fingerprint", request)
        self.assertEqual(request["stage"], "extracting")
        self.assertEqual(
            [d for k, d in self.journal if k == "recovered"],
            [{"stage": "extracting", "text": answer()}],
        )

    @patch("apps.policies.recognition_stream.recover_answer")
    def test_recovered_field_errors_keep_other_data(self, history):
        history.return_value = answer(start="2026-02-31", vin="INVALID", amount=0)
        result = self.stream(
            self.interrupted_stream(), recover=True, base_url="https://polza.ai/api/v1"
        )
        self.assertTrue(result["recovered"])
        self.assertCountEqual(
            result["field_issues"],
            [
                "policy.start_date",
                "policy.vehicle_vin",
                "payments.0.amount",
                "payments.0.payment_date",
            ],
        )
        self.assertEqual(
            result["results"][0]["data"]["policy"]["policy_number"], "DEMO-1"
        )

    @patch("apps.policies.recognition_stream.recover_answer")
    def test_no_history_for_old_jobs_other_hosts_and_rejected_requests(self, history):
        self.stream(TimeoutError(), base_url="https://polza.ai/api/v1")
        self.stream(TimeoutError(), recover=True, base_url="https://example.invalid/v1")
        error = Exception("Unauthorized")
        error.status_code = 401
        self.stream(error, recover=True, base_url="https://polza.ai/api/v1")
        history.assert_not_called()

    @patch("apps.policies.recognition_stream.recover_answer")
    def test_invalid_or_missing_log_does_not_create_draft(self, history):
        for content in [
            None,
            answer()[:-1],
            answer() + " trailing",
            '{"policy":{"unknown":true}}',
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
        self.assertEqual(result, self.drafts[0])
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
            self.assertEqual(result, self.drafts[0])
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
            result = self.stream(response())
            self.assertEqual(result["field_issues"], [])
        finally:
            release.set()

    @patch("apps.policies.ai_service._chat_request")
    def test_provider_error_body_not_persisted(self, chat):
        error = Exception("private content")
        error.status_code = 400
        error.body = {"message": "private content"}
        chat.side_effect = error
        result = self.recognize()
        self.assertNotIn("private content", json.dumps(result))
        self.assertEqual(result["results"][1]["error"]["code"], "ai_invalid_request")

    def test_blank_bad_fields_do_not_discard_other_payments(self):
        raw = json.loads(answer())
        raw["payments"].insert(0, {"amount": "1x2", "payment_date": "2026-02-31"})
        raw["policy"].update({"policy_number": None, "end_date": "2025-01-01"})
        raw["policy"]["extra"] = "PRIVATE"
        result = self.stream(iter_response(json.dumps(raw)))
        data = result["results"][0]["data"]
        self.assertEqual(data["policy"]["end_date"], "")
        self.assertNotIn("extra", data["policy"])
        self.assertEqual(
            data["payments"][0],
            {"amount": "", "payment_date": "", "actual_payment_date": ""},
        )
        self.assertEqual(data["payments"][1]["amount"], "1320")
        self.assertCountEqual(
            result["field_issues"],
            [
                "policy.policy_number",
                "policy.end_date",
                "payments.0.amount",
                "payments.0.payment_date",
            ],
        )

    def test_valid_date_and_amount_survive_invalid_vin_and_deductible(self):
        raw = json.loads(answer(vin="bad"))
        raw["policy"].update(insurance_type="КАСКО", deductible="неизвестно")
        result = self.stream(iter_response(json.dumps(raw)))
        self.assertCountEqual(
            result["field_issues"], ["policy.vehicle_vin", "policy.deductible"]
        )
        data = result["results"][0]["data"]
        self.assertEqual(data["policy"]["vehicle_vin"], "")
        self.assertEqual(data["policy"]["deductible"], "")
        self.assertEqual(data["payments"][0]["payment_date"], "2026-03-01")
        self.assertEqual(data["payments"][0]["amount"], "1320")

    def test_missing_sections_and_invalid_types_are_local_errors(self):
        for raw in [
            {"policy": {"policy_number": "ABC"}, "payments": [None]},
            {"payments": [{"amount": 42}]},
        ]:
            with self.subTest(raw=raw):
                result = self.stream(iter_response(json.dumps(raw)))
                self.assertEqual(result["results"][0]["status"], "parsed")
                self.assertIn("policy.insurance_type", result["field_issues"])
                self.assertIn("payments.0.payment_date", result["field_issues"])

    @patch("apps.policies.ai_service._chat")
    def test_no_fallback_or_paid_retries_on_invalid_first_response_or_auth_error(
        self, chat
    ):
        for replies in (
            ["bad-json"],
            [PolicyRecognitionError("Таймаут", code="ai_timeout")],
            [PolicyRecognitionError("Ошибка авторизации", status_code=401)],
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
        chat.return_value = answer()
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
