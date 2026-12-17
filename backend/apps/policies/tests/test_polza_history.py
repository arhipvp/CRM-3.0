from contextlib import nullcontext
from datetime import datetime, timezone
from unittest.mock import Mock, patch
from uuid import uuid4

import httpx
from apps.policies import polza_history as history
from django.test import SimpleTestCase


class PolzaHistoryTests(SimpleTestCase):
    def setUp(self):
        self.run = Mock()
        self.run.remaining.return_value = 600
        self.now = 0
        self.sent = datetime(2026, 1, 1, tzinfo=timezone.utc)
        self.messages = [{"role": "user", "content": "Полис №1"}]
        self.credential = uuid4().hex
        self.enterContext(
            patch.object(history, "monotonic", side_effect=lambda: self.now)
        )

        def advance(seconds):
            self.assertEqual(seconds, 10)
            self.now += seconds

        self.enterContext(patch.object(history, "sleep", side_effect=advance))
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
            fingerprint=history.request_fingerprint(self.messages),
            generation_id=gid,
            sent_at=self.sent,
            run=self.run,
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

    def listing(self):
        return {
            "items": [
                {"id": gid, "model": "qwen", "createdAt": self.sent.isoformat()}
                for gid in ["gen_2", "gen_1"]
            ]
        }

    def test_id_reads_only_detail_and_log(self):
        self.assertEqual(self.recover(self.detail(), self.log()), '{"id":1}')
        self.assertEqual(
            [call.args[1] for call in self.client.stream.call_args_list],
            [history._HISTORY + "/gen_1", history._HISTORY + "/gen_1/log"],
        )

    def test_concurrent_requests_need_exact_request_match(self):
        self.assertEqual(
            self.recover(
                self.listing(),
                self.detail("gen_2"),
                self.log("gen_2", messages=[{"role": "user", "content": "Полис №2"}]),
                self.detail(),
                self.log(),
                gid=None,
            ),
            '{"id":1}',
        )
        params = self.client.stream.call_args_list[0].kwargs["params"]
        self.assertLess(datetime.fromisoformat(params["dateFrom"]), self.sent)
        self.assertGreater(datetime.fromisoformat(params["dateTo"]), self.sent)

    def test_ambiguous_or_incomplete_listing_fails_closed(self):
        self.assertIsNone(
            self.recover(
                self.listing(),
                self.detail("gen_2"),
                self.log("gen_2"),
                self.detail(),
                self.log(),
                gid=None,
            )
        )
        self.assertIsNone(
            self.recover({**self.listing(), "meta": {"totalPages": 2}}, gid=None)
        )
        self.assertIsNone(
            self.recover({**self.listing(), "pagination": {"total": 3}}, gid=None)
        )
        self.assertIsNone(self.recover(self.detail(responseMode="sync")))

    def test_truncated_or_mismatched_response_rejected(self):
        for log in (
            self.log(isTruncated=True),
            self.log("gen_2"),
            self.log(messages=[{"role": "user", "content": "PRIVATE"}]),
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

    def test_no_log_stops_at_deadline(self):
        self.assertIsNone(self.recover(*[self.detail(hasLog=False)] * 12))
        self.assertEqual(self.now, 110)
        self.run.remaining.return_value = 6
        self.assertIsNone(self.recover(httpx.Response(503)))
        self.assertEqual(self.client.stream.call_args.kwargs["timeout"], 4)
        self.run.remaining.return_value = 1
        self.client.reset_mock()
        self.assertIsNone(self.recover())
        self.client.stream.assert_not_called()

    def test_rejects_untrusted_paths_and_redirects(self):
        self.assertIsNone(self.recover(gid="../chat/completions"))
        self.client.stream.assert_not_called()
        self.assertIsNone(self.recover(httpx.Response(302)))
        self.assertIsNone(self.recover(httpx.Response(403)))

    def test_fingerprint_covers_image_bytes_and_ignores_key_order(self):
        fingerprint = history.request_fingerprint
        self.assertEqual(
            fingerprint(self.messages),
            fingerprint([{"content": "Полис №1", "role": "user"}]),
        )
        self.assertNotEqual(
            fingerprint([{"image_url": "AAA"}]), fingerprint([{"image_url": "BBB"}])
        )
