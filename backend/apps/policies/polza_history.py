"""Восстановление уже оплаченного ответа Polza.ai по журналу текущего ключа."""

import hashlib
import json
import re
from datetime import datetime, timedelta
from time import monotonic, sleep

import httpx

_HISTORY = "https://polza.ai/api/v1/history/generations"
_POLL = 10
_MAX_CANDIDATES = 4


def request_fingerprint(messages: list[dict]) -> str:
    """Compare original messages, including image bytes, without storing them."""
    encoded = json.dumps(
        messages, sort_keys=True, ensure_ascii=False, separators=(",", ":")
    )
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


class _NotReady(Exception):
    pass


class _Reject(Exception):
    pass


def _get(client, deadline, path="", params=None):
    remaining = deadline - monotonic()
    if remaining <= 0:
        raise _NotReady
    with client.stream(
        "GET", _HISTORY + path, params=params, timeout=min(remaining, 5)
    ) as response:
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


def _candidates(client, deadline, model, sent_at):
    start, end = sent_at - timedelta(seconds=2), sent_at + timedelta(seconds=8)
    page = _get(
        client,
        deadline,
        params={
            "requestType": "chat",
            "dateFrom": start.isoformat(),
            "dateTo": end.isoformat(),
            "limit": 100,
        },
    )
    items = page["items"]
    if not isinstance(items, list) or len(items) >= 100:
        raise _Reject
    for meta in (page.get("meta", {}), page.get("pagination", {})):
        if (
            meta.get("total", len(items)) != len(items)
            or meta.get("totalPages", 1) > 1
            or meta.get("hasMore")
        ):
            raise _Reject
    candidates = []
    for item in items:
        if item["model"] != model or item.get("requestType", "chat") != "chat":
            continue
        created = datetime.fromisoformat(item["createdAt"].replace("Z", "+00:00"))
        if start <= created <= end:
            candidates.append(item["id"])
    if len(candidates) > _MAX_CANDIDATES:
        raise _Reject
    if not candidates or datetime.now(sent_at.tzinfo) < end:
        raise _NotReady
    return candidates


def _lookup(client, deadline, ids, model, fingerprint, run):
    match = None
    for gid in ids:
        if not isinstance(gid, str) or not re.fullmatch(
            r"gen_[a-zA-Z0-9_-]{1,128}", gid
        ):
            raise _Reject
        detail = _get(client, deadline, "/" + gid)
        if detail["id"] != gid:
            raise _Reject
        if detail["status"] in ("failed", "cancelled") or detail.get("isCancelled"):
            continue
        if detail["status"] != "completed" or not detail.get("hasLog"):
            raise _NotReady
        if (
            detail.get("finishReason") != "stop"
            or detail.get("requestType", "chat") != "chat"
            or detail.get("responseMode", "stream") != "stream"
        ):
            continue
        log = _get(client, deadline, f"/{gid}/log")
        if log["generationId"] != gid or log.get("isTruncated") is not False:
            raise _Reject
        request = log["request"]
        if (
            request.get("stream", True) is not True
            or request["model"] != model
            or request_fingerprint(request["messages"]) != fingerprint
        ):
            continue
        if match is not None:
            raise _Reject
        # The nested response.id can be the upstream model provider's own ID.
        choices = log["response"]["choices"]
        if (
            not isinstance(choices, list)
            or len(choices) != 1
            or choices[0].get("finishReason") != "stop"
        ):
            raise _Reject
        message = choices[0]["message"]
        text = message.get("content")
        if (
            message.get("role") != "assistant"
            or not isinstance(text, str)
            or not text.strip()
        ):
            raise _Reject
        match = (gid, text, detail)
    if not match:
        raise _Reject
    gid, text, detail = match
    duration = detail.get("generationTimeMs")
    tokens = (detail.get("usage") or {}).get("completion_tokens")
    run.emit(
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
    fingerprint: str,
    sent_at: datetime,
    generation_id: str | None,
    run,
) -> str | None:
    """Return only visible answer text. Never issue another completion request."""
    deadline = monotonic() + min(120, run.remaining() - 2)
    if not api_key or deadline <= monotonic():
        return None
    run.emit("processing", message="Поиск ответа в журнале Polza.ai.")
    with httpx.Client(
        headers={"Authorization": f"Bearer {api_key}"}, follow_redirects=False
    ) as client:
        while monotonic() < deadline:
            try:
                ids = (
                    [generation_id]
                    if generation_id
                    else _candidates(client, deadline, model, sent_at)
                )
                text = _lookup(client, deadline, ids, model, fingerprint, run)
                if monotonic() < deadline:
                    return text
                break
            except (_NotReady, httpx.TransportError):
                if deadline - monotonic() <= _POLL:
                    break
                sleep(_POLL)
            except (
                _Reject,
                ValueError,
                TypeError,
                KeyError,
                AttributeError,
                httpx.HTTPError,
            ):
                run.emit(
                    "warning",
                    message="Не удалось однозначно подтвердить ответ в журнале Polza.ai.",
                )
                return None
    run.emit(
        "warning", message="Журнал Polza.ai не предоставил ответ за отведённое время."
    )
    return None
