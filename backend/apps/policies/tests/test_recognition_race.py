from threading import Barrier, Event, get_ident
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

from apps.common.ai_errors import AIRecognitionError
from apps.policies import recognition_stream as stream
from django.test import SimpleTestCase


def frame(text="", *, gid="gen_1", finish=None):
    delta = SimpleNamespace(content=text, reasoning_content="PRIVATE")
    return SimpleNamespace(
        id=gid, choices=[SimpleNamespace(delta=delta, finish_reason=finish)]
    )


class RecognitionRaceTests(SimpleTestCase):
    def setUp(self):
        self.release = Event()
        self.addCleanup(self.release.set)
        self.lookup = self.enterContext(patch.object(stream, "recover_answer"))
        self.clock = 0
        self.enterContext(
            patch.object(stream, "monotonic", side_effect=lambda: self.clock)
        )
        self.threads = set()
        self.events = []
        self.accepted = []
        self.recovery = SimpleNamespace(generation_id=None, recovered_stage=None)

    def invoke(self, frames):
        def emit(kind, **data):
            self.threads.add(get_ident())
            self.events.append((kind, data))

        def accept(text):
            self.threads.add(get_ident())
            if text.endswith("}"):
                self.accepted.append(text)
                return True
            return False

        def remaining():
            if self.clock >= 300:
                raise AIRecognitionError("expired", code="ai_timeout")
            return 300 - self.clock

        run = SimpleNamespace(
            recovery=self.recovery, remaining=remaining, on_candidate=accept, emit=emit
        )
        client = Mock()
        create = client.chat.completions.create
        create.return_value = frames
        try:
            return stream.stream_answer(
                client, {"model": "qwen"}, run, history_key=uuid4().hex
            )
        finally:
            create.assert_called_once()
            self.assertEqual(self.threads, {get_ident()})
            self.assertNotIn("PRIVATE", str(self.events))
            self.assertEqual([k for k, d in self.events].count("response_end"), 1)

    def test_silent_stream_history_wins_without_eof(self):
        sent = Event()

        def frames():
            yield frame()
            self.clock = 30
            yield frame(" ")
            sent.wait(2)
            self.release.wait(2)
            yield frame('{"late":1}')

        def lookup(**kwargs):
            sent.set()
            kwargs["emit"]("processing", message="Из истории")
            return '{"history":1}'

        self.lookup.side_effect = lookup
        self.assertEqual(self.invoke(frames()), '{"history":1}')
        self.assertEqual(self.accepted, ['{"history":1}'])
        self.assertEqual(self.recovery.recovered_stage, "extracting")
        self.assertEqual(self.lookup.call_args.kwargs["deadline"], 300)
        self.assertTrue(self.lookup.call_args.kwargs["cancelled"].is_set())
        self.assertEqual([k for k, d in self.events].count("recovered"), 1)

    def test_history_cannot_block_stream_or_replace_accepted_result(self):
        started = Event()
        stopped = Event()

        def lookup(**kwargs):
            started.set()
            kwargs["cancelled"].wait(2)
            stopped.set()
            return '{"late":1}'

        def frames():
            self.clock = 30
            yield frame()
            if started.wait(1):
                yield frame('{"stream":1}', finish="stop")

        self.lookup.side_effect = lookup
        self.assertEqual(self.invoke(frames()), '{"stream":1}')
        self.assertTrue(stopped.wait(1))
        self.assertEqual(self.accepted, ['{"stream":1}'])
        self.assertIsNone(self.recovery.recovered_stage)

    def test_history_failure_does_not_cancel_stream(self):
        for value in (None, '{"truncated":', RuntimeError("PRIVATE")):
            with self.subTest(value=value):
                self.clock = 0
                self.events.clear()
                self.accepted.clear()
                self.recovery.generation_id = None
                gate = Event()

                def lookup(**kwargs):
                    gate.set()
                    if isinstance(value, Exception):
                        raise value
                    return value

                def frames():
                    self.clock = 30
                    yield frame()
                    if gate.wait(1):
                        yield frame('{"ok":1}')

                self.lookup.side_effect = lookup
                self.assertEqual(self.invoke(frames()), '{"ok":1}')
                self.assertEqual(self.accepted, ['{"ok":1}'])
                self.assertIsNone(self.recovery.recovered_stage)

    def test_immediate_recovery_on_disconnect_never_combines_text(self):
        def frames():
            yield frame('{"partial":')
            raise ConnectionError()

        self.lookup.return_value = '{"log":1}'
        self.assertEqual(self.invoke(frames()), '{"log":1}')
        self.assertEqual(self.clock, 0)
        self.assertEqual(self.lookup.call_args.kwargs["generation_id"], "gen_1")
        self.assertEqual(self.accepted, ['{"log":1}'])

    def test_missing_id_does_not_start_history(self):
        def frames():
            yield frame(gid=None)
            raise TimeoutError()

        with self.assertRaises(AIRecognitionError):
            self.invoke(frames())
        self.lookup.assert_not_called()
        self.assertTrue(
            any("ID генерации" in data.get("message", "") for kind, data in self.events)
        )

    def test_concurrent_answers_accept_exactly_one(self):
        barrier = Barrier(2, timeout=1)

        def frames():
            self.clock = 30
            yield frame()
            barrier.wait()
            yield frame('{"stream":1}', finish="stop")

        def lookup(**kwargs):
            barrier.wait()
            return '{"log":1}'

        self.lookup.side_effect = lookup
        result = self.invoke(frames())
        self.assertIn(result, ('{"stream":1}', '{"log":1}'))
        self.assertEqual(self.accepted, [result])
        self.assertEqual(
            self.recovery.recovered_stage is not None, result == '{"log":1}'
        )

    def test_visible_progress_postpones_history_until_next_stall(self):
        # Deliver fragments at 29s, 58s, 59s, each within 30s of the last.
        def frames():
            yield frame('{"key":')
            yield frame("1")
            yield frame("}")

        times = iter((29, 58, 59, 60))
        now = [0]

        def clock():
            return now[0]

        def advance(frame):
            now[0] = next(times)
            return frame

        class TimedQueue(stream.Queue):
            def get(self, *args, **kwargs):
                return advance(super().get(*args, **kwargs))

        with patch.object(stream, "monotonic", side_effect=clock), patch.object(
            stream, "Queue", TimedQueue
        ):
            self.assertEqual(self.invoke(frames()), '{"key":1}')
        self.lookup.assert_not_called()

    def test_deadline_rejects_late_history(self):
        def frames():
            yield frame()

        def lookup(**kwargs):
            self.clock = 301
            return '{"late":1}'

        self.lookup.side_effect = lookup
        with self.assertRaises(AIRecognitionError):
            self.invoke(frames())
        self.assertFalse(self.accepted)
