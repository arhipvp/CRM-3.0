"""Race the policy text stream against the provider's read-only generation log."""

from dataclasses import dataclass
from queue import Empty, Full, Queue
from threading import Event, Thread
from time import monotonic

from apps.common.ai_errors import AIRecognitionError, classify_ai_error

from .polza_history import recover_answer

HISTORY_DELAY_SECONDS = 30
IDLE_SECONDS = 300
USAGE_GRACE_SECONDS = 0.1


@dataclass
class _HistoryResult:
    text: str | None


@dataclass
class _HistoryEvent:
    kind: str
    data: dict


def _send(queue, cancelled, item):
    while not cancelled.is_set():
        try:
            queue.put(item, timeout=0.1)
            return
        except Full:
            continue


def _read(stream, queue, cancelled):
    # The worker supervises one isolated subprocess per job. A stuck reader
    # cannot delay subprocess exit or access Django connections.
    try:
        for chunk in stream:
            if cancelled.is_set():
                return
            _send(queue, cancelled, chunk)
    except Exception as exc:
        _send(queue, cancelled, exc)
    finally:
        _send(queue, cancelled, None)
        stream.close()


def _read_history(queue, cancelled, **kwargs):
    def forward(kind, **data):
        _send(queue, cancelled, _HistoryEvent(kind, data))

    text = None
    try:
        text = recover_answer(cancelled=cancelled, emit=forward, **kwargs)
    except Exception:
        # A transport/client failure must not stop a still-healthy stream.
        forward("warning", message="Не удалось проверить журнал Polza.ai.")
    finally:
        _send(queue, cancelled, _HistoryResult(text))


def _stream_failure(exc):
    if exc is not None:
        if isinstance(exc, TimeoutError) or classify_ai_error(exc).code == "ai_timeout":
            return AIRecognitionError(
                "Превышено время ожидания данных Polza.ai.",
                code="ai_timeout",
                status_code=504,
            )
    return AIRecognitionError(
        "Поток ответа Polza.ai завершился без полного результата.",
        code="ai_provider_unavailable",
        status_code=503,
    )


def stream_answer(client, request, run, *, history_key=None):
    """Only the main worker thread accepts candidates and writes job events."""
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
    accepted = False
    history_started = False
    history_pending = False
    closed = False
    failure = None
    history = run.recovery if history_key else None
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
            if history and history.generation_id and not history_started:
                delay = last + HISTORY_DELAY_SECONDS - monotonic()
                if closed or delay <= 0:
                    run.emit(
                        "processing",
                        stage="recovering",
                        message="Проверяем готовность ответа в журнале Polza.ai.",
                    )
                    history_started = history_pending = True
                    Thread(
                        target=_read_history,
                        args=(queue, cancelled),
                        kwargs={
                            "api_key": history_key,
                            "model": request["model"],
                            "generation_id": history.generation_id,
                            "deadline": monotonic() + run.remaining(),
                        },
                        daemon=True,
                    ).start()
                else:
                    wait = min(wait, delay)
            if closed and not history_pending:
                if failure is not None:
                    raise failure
                if finish != "stop" or not parts:
                    raise _stream_failure(None)
                break
            if history is None:
                wait = min(wait, last + IDLE_SECONDS - monotonic())
            try:
                chunk = queue.get(timeout=max(0, wait))
            except Empty:
                if history is not None:
                    continue
                raise AIRecognitionError(
                    "Превышено время ожидания данных Polza.ai.",
                    code="ai_timeout",
                    status_code=504,
                ) from None
            run.remaining()
            if isinstance(chunk, _HistoryEvent):
                run.emit(chunk.kind, **chunk.data)
                continue
            if isinstance(chunk, _HistoryResult):
                history_pending = False
                if chunk.text:
                    history.recovered_stage = "extracting"
                    if run.on_candidate and run.on_candidate(chunk.text):
                        run.emit("recovered", text=chunk.text, stage="extracting")
                        status = "success"
                        return chunk.text
                    history.recovered_stage = None
                    run.emit(
                        "warning",
                        message="В журнале Polza.ai нет пригодного черновика.",
                    )
                continue
            if closed:
                continue
            if isinstance(chunk, Exception) or chunk is None:
                closed = True
                failure = _stream_failure(chunk)
                continue
            frames += 1
            generation_id = getattr(chunk, "id", None)
            new_id = history and not history.generation_id and generation_id
            if new_id:
                history.generation_id = generation_id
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
                usage = _usage(stats)
            if not chunk.choices:
                continue
            choice = chunk.choices[0]
            finish = choice.finish_reason
            closed = bool(finish)
            text = getattr(choice.delta, "content", None)
            if text:
                # Keep JSON whitespace, but only visible characters reset the
                # history timer. Hidden reasoning and empty frames never do.
                if text.strip():
                    last = monotonic()
                    if first is None:
                        first = last
                parts.append(text)
                count += len(text)
                run.emit("response_delta", text=text)
                if run.on_candidate and ("}" in text or "```" in text):
                    accepted = run.on_candidate("".join(parts))
            if accepted or (finish == "stop" and not run.on_candidate and parts):
                # Never wait for EOF. Pick up already arriving usage metadata only.
                if not usage:
                    usage = _read_usage(
                        queue, min(USAGE_GRACE_SECONDS, run.remaining() / 2)
                    )
                break
        status = "success"
        return "".join(parts)
    except Exception as exc:
        error = classify_ai_error(exc)
        if (
            history
            and not history.generation_id
            and error.code in {"ai_timeout", "ai_provider_unavailable"}
        ):
            run.emit(
                "warning",
                message="Восстановление пропущено. Поток Polza.ai не передал ID генерации.",
                stage="extracting",
            )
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


def _usage(stats):
    return {
        key: getattr(stats, key, None)
        for key in ("prompt_tokens", "completion_tokens", "total_tokens")
    }


def _read_usage(queue, grace):
    until = monotonic() + grace
    while (wait := until - monotonic()) > 0:
        try:
            frame = queue.get(timeout=wait)
        except Empty:
            break
        if frame is None or isinstance(frame, Exception):
            break
        if stats := getattr(frame, "usage", None):
            return _usage(stats)
    return {}
