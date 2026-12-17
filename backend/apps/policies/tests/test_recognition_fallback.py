import json
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import patch

from apps.policies.ai_service import PolicyRecognitionError
from apps.policies.services.recognition import (
    _recognition_payload,
    recognize_policy_files,
)
from django.test import SimpleTestCase, TestCase, override_settings
from PIL import Image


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
            message = SimpleNamespace(content=answer(number=str(self.now)))
            return SimpleNamespace(choices=[SimpleNamespace(message=message)])

        sdk.return_value.chat.completions.create.side_effect = respond
        result = self.recognize()
        self.assertEqual(self.events, ["extracting", "draft", "verifying"])
        self.assertEqual([c.kwargs["timeout"] for c in sdk.call_args_list], [600, 250])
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
    def test_no_fallback_or_paid_retries_on_invalid_response_or_auth_error(self, chat):
        for replies in (
            ["bad-json"],
            [PolicyRecognitionError("Таймаут", code="ai_timeout")],
            [answer(), "bad-json"],
            [answer(), "{}"],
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
