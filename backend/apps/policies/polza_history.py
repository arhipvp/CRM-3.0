"""Восстановление уже оплаченного ответа Polza.ai по журналу текущего ключа."""

import json
import re
from threading import Event
from time import monotonic

import httpx

_HISTORY = "https://polza.ai/api/v1/history/generations"
_POLL = 10


class _NotReady(Exception):
    pass


class _Reject(Exception):
    pass


def _get(client, deadline, path):
    remaining = deadline - monotonic()
    if remaining <= 0:
        raise _NotReady
    with client.stream("GET", _HISTORY + path, timeout=min(remaining, 5)) as response:
        if response.status_code in {404, 408, 429} or response.status_code >= 500:
            raise _NotReady
        if response.status_code != 200:
            raise _Reject
        body = bytearray()
        for part in response.iter_bytes():
            if monotonic() >= deadline:
                raise _NotReady
            body.extend(part)
            if len(body) > 32 * 1024 * 1024:
                raise _Reject
        data = json.loads(body)
    if not isinstance(data, dict):
        raise _Reject
    return data


def _lookup(client, deadline, gid, model, emit, cancelled):
    detail = _get(client, deadline, "/" + gid)
    if detail["id"] != gid:
        raise _Reject("Идентификатор запроса в истории Polza.ai не совпадает.")
    if detail["status"] in ("failed", "cancelled") or detail.get("isCancelled"):
        raise _Reject("Polza.ai отменила запрос или завершила его с ошибкой.")
    if detail["status"] != "completed" or not detail.get("hasLog"):
        raise _NotReady
    if (
        detail.get("finishReason") != "stop"
        or detail.get("requestType", "chat") != "chat"
        or detail.get("responseMode", "stream") != "stream"
    ):
        raise _Reject("В истории Polza.ai нет полного потокового ответа.")
    if cancelled.is_set():
        return None
    log = _get(client, deadline, f"/{gid}/log")
    if log["generationId"] != gid:
        raise _Reject("Идентификатор генерации в журнале Polza.ai не совпадает.")
    if log.get("isTruncated") is not False:
        raise _Reject("Журнал Polza.ai не подтверждает полноту ответа.")
    request = log["request"]
    if request.get("stream", True) is not True or request["model"] != model:
        raise _Reject("Модель или режим запроса в журнале Polza.ai не совпадает.")
    # The nested response.id can be the upstream model provider's own ID.
    choices = log["response"]["choices"]
    if (
        not isinstance(choices, list)
        or len(choices) != 1
        or choices[0].get("finishReason") != "stop"
    ):
        raise _Reject("В журнале Polza.ai нет единственного завершённого ответа.")
    message = choices[0]["message"]
    text = message.get("content")
    if (
        message.get("role") != "assistant"
        or not isinstance(text, str)
        or not text.strip()
    ):
        raise _Reject("В журнале Polza.ai нет текста ответа модели.")
    duration = detail.get("generationTimeMs")
    tokens = (detail.get("usage") or {}).get("completion_tokens")
    emit(
        "processing",
        message="В журнале Polza.ai найден завершённый запрос.",
        generation_id=gid,
        duration_ms=duration if isinstance(duration, int) else None,
        tokens=tokens if isinstance(tokens, int) else None,
    )
    return text


def recover_answer(
    *,
    api_key: str,
    model: str,
    generation_id: str,
    deadline: float,
    cancelled: Event,
    emit,
) -> str | None:
    """Return only visible answer text. Never issue another completion request."""
    if not isinstance(generation_id, str) or not re.fullmatch(
        r"gen_[a-zA-Z0-9_-]{1,128}", generation_id
    ):
        emit(
            "warning",
            message="Восстановление пропущено из-за неверного ID генерации Polza.ai.",
        )
        return None
    if not api_key or deadline <= monotonic():
        return None
    with httpx.Client(
        headers={"Authorization": f"Bearer {api_key}"}, follow_redirects=False
    ) as client:
        while not cancelled.is_set() and monotonic() < deadline:
            now = monotonic()
            next_poll = now + _POLL
            # One final status check before the job expires, even when the
            # regular cadence would land exactly on the deadline.
            if now < deadline - 1 and next_poll >= deadline:
                next_poll = deadline - 1
            try:
                text = _lookup(client, deadline, generation_id, model, emit, cancelled)
                if monotonic() < deadline:
                    return text
                break
            except (_NotReady, httpx.TransportError):
                # Poll at a fixed cadence, including the time spent reading the log.
                if cancelled.wait(max(0, min(deadline, next_poll) - monotonic())):
                    return None
            except _Reject as exc:
                emit(
                    "warning",
                    message=str(exc)
                    or "Polza.ai не предоставила доступный журнал ответа.",
                )
                return None
            except (
                ValueError,
                TypeError,
                KeyError,
                AttributeError,
                httpx.HTTPError,
            ):
                emit(
                    "warning",
                    message="Не удалось прочитать данные ответа в журнале Polza.ai.",
                )
                return None
    emit("warning", message="Журнал Polza.ai не предоставил ответ за отведённое время.")
    return None
