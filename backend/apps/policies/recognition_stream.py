"""Read the OpenAI stream without letting a blocked socket stall draft recovery."""

from queue import Empty, Queue
from threading import Event, Thread
from time import monotonic

from apps.common.ai_errors import AIRecognitionError, classify_ai_error

IDLE_SECONDS = 90
USAGE_GRACE_SECONDS = 1


def _read(stream, queue, cancelled):
    # The worker supervises one isolated subprocess per job. A stuck reader
    # cannot delay subprocess exit or access Django connections.
    try:
        for chunk in stream:
            if cancelled.is_set():
                return
            queue.put(chunk)
    except Exception as exc:
        queue.put(exc)
    finally:
        queue.put(None)
        stream.close()


def stream_answer(client, request, run):
    """Process only visible text. All callbacks run on the worker's main thread."""
    started = monotonic()
    first = None
    last = started
    frames = 0
    usage = {}
    parts = []
    count = 0
    status = "error"
    cancelled = Event()
    queue = Queue(maxsize=128)
    finish = None
    stop_at = None
    try:
        stream = client.chat.completions.create(
            **request,
            stream=True,
            extra_body={"stream_options": {"include_usage": True}},
        )
        run.emit("processing", message="Polza.ai открыла поток ответа.")
        Thread(target=_read, args=(stream, queue, cancelled), daemon=True).start()
        while True:
            wait = run.remaining()
            if stop_at is not None:
                wait = min(wait, stop_at + USAGE_GRACE_SECONDS - monotonic())
            else:
                wait = min(wait, last + IDLE_SECONDS - monotonic())
            try:
                if wait <= 0:
                    raise Empty
                chunk = queue.get(timeout=wait)
            except Empty as exc:
                if stop_at is not None:
                    break
                raise AIRecognitionError(
                    (
                        "Polza.ai не передала первый фрагмент текста за отведённое время."
                        if first is None
                        else "Превышено время ожидания данных Polza.ai."
                    ),
                    code="ai_timeout",
                    status_code=504,
                ) from exc
            if isinstance(chunk, Exception):
                if finish == "stop":
                    break
                error = classify_ai_error(chunk)
                if error.code == "ai_timeout" or isinstance(chunk, TimeoutError):
                    raise AIRecognitionError(
                        "Превышено время ожидания данных Polza.ai.",
                        code="ai_timeout",
                        status_code=504,
                    ) from chunk
                raise AIRecognitionError(
                    "Поток ответа Polza.ai прерван.",
                    code="ai_provider_unavailable",
                    status_code=503,
                ) from chunk
            if chunk is None:
                break
            frames += 1
            generation_id = getattr(chunk, "id", None)
            new_id = (
                run.recovery is not None
                and not run.recovery.generation_id
                and bool(generation_id)
            )
            if new_id:
                run.recovery.generation_id = generation_id
            if frames == 1 or new_id:
                run.emit(
                    "processing",
                    message=(
                        "Получен первый пакет потока Polza.ai."
                        if frames == 1
                        else "Получен идентификатор генерации."
                    ),
                    generation_id=generation_id,
                )
            if stats := getattr(chunk, "usage", None):
                usage = {
                    key: getattr(stats, key, None)
                    for key in ("prompt_tokens", "completion_tokens", "total_tokens")
                }
            if stop_at is not None:
                if usage:
                    break
                continue
            if not chunk.choices:
                continue
            choice = chunk.choices[0]
            finish = choice.finish_reason or finish
            if finish == "stop":
                stop_at = monotonic()
            text = getattr(choice.delta, "content", None)
            if not text:
                # The model can be active before it starts returning visible JSON.
                # Never store reasoning or let empty heartbeat frames prolong a stall.
                if first is None and (
                    getattr(choice.delta, "reasoning_content", None)
                    or getattr(choice.delta, "reasoning", None)
                ):
                    last = monotonic()
                continue
            last = monotonic()
            if first is None:
                first = last
            parts.append(text)
            count += len(text)
            run.emit("response_delta", text=text)
            if run.on_candidate and ("}" in text or "```" in text):
                run.on_candidate("".join(parts))
        if finish != "stop" or not parts:
            raise AIRecognitionError(
                "Поток ответа Polza.ai завершился без полного результата.",
                code="ai_provider_unavailable",
                status_code=503,
            )
        status = "success"
        return "".join(parts)
    except Exception as exc:
        error = classify_ai_error(exc)
        run.emit(
            "warning", message="Ошибка получения ответа Polza.ai.", code=error.code
        )
        raise
    finally:
        cancelled.set()
        run.emit(
            "response_end",
            status=status,
            characters=count,
            frames=frames,
            usage=usage,
            first_token_ms=None if first is None else round((first - started) * 1000),
            duration_ms=round((monotonic() - started) * 1000),
        )
