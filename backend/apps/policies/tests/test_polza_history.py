from contextlib import nullcontext
from unittest.mock import Mock, patch
from uuid import uuid4

import httpx
from apps.policies import polza_history as history
from django.test import SimpleTestCase


class PolzaHistoryTests(SimpleTestCase):
    def setUp(self):
        self.run = Mock()
        self.deadline = 300
        self.cancelled = Mock()
        self.cancelled.is_set.return_value = False
        self.now = 0
        self.messages = [{"role": "user", "content": "Полис №1"}]
        self.credential = uuid4().hex
        self.enterContext(
            patch.object(history, "monotonic", side_effect=lambda: self.now)
        )

        def advance(seconds):
            self.assertLessEqual(seconds, 10)
            self.now += seconds

        self.cancelled.wait.side_effect = advance
        self.client = self.enterContext(
            patch.object(history.httpx, "Client")
        ).return_value.__enter__.return_value

    def recover(self, *responses, gid="gen_1"):
        self.client.stream.side_effect = [
            (
                r
                if isinstance(r, Exception)
                else nullcontext(
                    httpx.Response(200, json=r) if isinstance(r, dict) else r
                )
            )
            for r in responses
        ]
        answer = history.recover_answer(
            api_key=self.credential,
            model="qwen",
            generation_id=gid,
            deadline=self.deadline,
            cancelled=self.cancelled,
            emit=self.run.emit,
        )
        self.assertNotIn(self.credential, str(self.run.emit.call_args_list))
        self.assertNotIn("PRIVATE", str(self.run.emit.call_args_list))
        self.assertTrue(
            all(call.args[0] == "GET" for call in self.client.stream.call_args_list)
        )
        return answer

    def detail(self, gid="gen_1", **overrides):
        return {
            "id": gid,
            "status": "completed",
            "hasLog": True,
            "finishReason": "stop",
            **overrides,
        }

    def log(self, gid="gen_1", messages=None, **overrides):
        return {
            "generationId": gid,
            "isTruncated": False,
            "request": {"model": "qwen", "messages": messages or self.messages},
            "response": {
                "id": "upstream",
                "choices": [
                    {
                        "finishReason": "stop",
                        "message": {
                            "role": "assistant",
                            "content": '{"id":1}',
                            "reasoning": "PRIVATE",
                        },
                    }
                ],
            },
            **overrides,
        }

    def test_id_reads_only_detail_and_log(self):
        self.assertEqual(self.recover(self.detail(), self.log()), '{"id":1}')
        self.assertEqual(
            [call.args[1] for call in self.client.stream.call_args_list],
            [history._HISTORY + "/gen_1", history._HISTORY + "/gen_1/log"],
        )

    def test_text_differences_do_not_block_id_match(self):
        for request in [
            {"model": "qwen", "messages": [{"role": "user", "content": "PRIVATE"}]},
            {"model": "qwen", "stream": True},
        ]:
            with self.subTest(request=request):
                self.assertEqual(
                    self.recover(self.detail(), self.log(request=request)), '{"id":1}'
                )

    def test_no_history_requests_without_valid_id(self):
        for gid in (None, "", "gen_", "invalid"):
            self.assertIsNone(self.recover(gid=gid))
        self.client.stream.assert_not_called()

    def test_truncated_or_mismatched_response_rejected(self):
        for log in (
            self.log(isTruncated=True),
            self.log("gen_2"),
            self.log(response={"choices": [{"finishReason": "length"}]}),
            self.log(request={"model": "other", "messages": self.messages}),
        ):
            self.assertIsNone(self.recover(self.detail(), log))
        self.assertIsNone(self.recover(self.detail(finishReason="length")))
        self.assertIsNone(self.recover(self.detail("gen_2")))

    def test_pending_generation_and_delayed_log(self):
        self.assertEqual(
            self.recover(
                self.detail(status="pending"),
                self.detail(hasLog=False),
                self.detail(),
                httpx.Response(404),
                httpx.ReadTimeout("PRIVATE"),
                self.detail(),
                self.log(),
            ),
            '{"id":1}',
        )
        self.assertEqual(self.now, 40)

    def test_generation_can_finish_after_previous_two_minute_limit(self):
        self.now = 30
        for finish in (83, 160, 299):
            with self.subTest(finish=finish):
                self.now = 30
                polls = (finish - 30 + 9) // 10
                self.assertEqual(
                    self.recover(
                        *[self.detail(status="pending")] * polls,
                        self.detail(),
                        self.log()
                    ),
                    '{"id":1}',
                )
                self.assertEqual(self.now, min(30 + polls * 10, 299))

    def test_cancel_stops_pending_poll(self):
        self.cancelled.wait.side_effect = [True]
        self.assertIsNone(self.recover(self.detail(status="pending")))
        self.client.stream.assert_called_once()

    def test_no_log_stops_at_deadline(self):
        self.assertIsNone(self.recover(*[self.detail(hasLog=False)] * 31))
        self.assertEqual(self.now, 300)
        self.deadline = 304
        self.assertIsNone(self.recover(httpx.Response(503), httpx.Response(503)))
        self.assertEqual(self.client.stream.call_args_list[-2].kwargs["timeout"], 4)
        self.assertEqual(self.now, 304)
        self.client.reset_mock()
        self.assertIsNone(self.recover())
        self.client.stream.assert_not_called()

    def test_rejects_untrusted_paths_and_redirects(self):
        self.assertIsNone(self.recover(gid="../chat/completions"))
        self.client.stream.assert_not_called()
        self.assertIsNone(self.recover(httpx.Response(302)))
        self.assertIsNone(self.recover(httpx.Response(403)))
