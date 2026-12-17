import logging
from typing import Any, Callable, List

from apps.common.ai_diagnostics import log_ai_diagnostic
from apps.common.drive import (
    DriveError,
    build_drive_file_tree_map,
    download_drive_file,
    ensure_deal_folder,
)
from apps.deals.models import Bank, InsuranceCompany, InsuranceType

from ..ai_service import (
    PolicyRecognitionError,
    PolicyRecognitionRun,
    PolicyRecovery,
    extract_text_from_bytes,
    is_image_filename,
    is_pdf_filename,
    is_policy_image_filename,
    policy_file_requires_vision,
    policy_vision_fallback_enabled,
    recognize_policy_from_pdf_images,
    recognize_policy_from_text,
)

logger = logging.getLogger(__name__)

EventCallback = Callable[[str, dict], None]


class PolicyRecognitionFolderMissing(Exception):
    pass


def recognize_policy_files(
    deal,
    file_ids: list[str],
    *,
    deadline: float | None = None,
    on_stage: Callable[[str], None] | None = None,
    on_draft: Callable[[dict], None] | None = None,
    on_event: EventCallback | None = None,
    recover_from_history: bool = False,
) -> dict:
    if on_event:
        on_event("processing", {"message": "Поиск документов в папке сделки"})
    folder_id = deal.drive_folder_id
    if not folder_id:
        try:
            folder_id = ensure_deal_folder(deal)
        except DriveError as exc:
            logger.warning("Failed to ensure drive folder: %s", exc)
            raise
    if not folder_id:
        raise PolicyRecognitionFolderMissing("Файловая папка сделки не настроена.")

    try:
        file_map = build_drive_file_tree_map(folder_id)
    except DriveError:
        logger.exception("Cannot list drive files")
        raise

    seen = set()
    results: List[dict] = []
    company_names = list(
        InsuranceCompany.objects.filter(name__isnull=False)
        .exclude(name__exact="")
        .order_by("name")
        .values("name", "description")
        .distinct()
    )
    type_names = list(
        InsuranceType.objects.filter(name__isnull=False)
        .exclude(name__exact="")
        .order_by("name")
        .values("name", "description")
        .distinct()
    )
    bank_names = list(
        Bank.objects.filter(name__isnull=False)
        .exclude(name__exact="")
        .order_by("name")
        .values("name", "description")
        .distinct()
    )

    downloaded_files: List[dict[str, object]] = []
    for file_id in file_ids:
        if file_id in seen:
            continue
        seen.add(file_id)

        file_info = file_map.get(file_id)
        if not file_info:
            results.append(
                {
                    "fileId": file_id,
                    "status": "error",
                    "message": "Файл не найден в папке сделки.",
                    "error": {
                        "code": "file_not_found",
                        "message": "Файл не найден в папке сделки.",
                        "retryable": False,
                    },
                }
            )
            continue

        if on_event:
            on_event("processing", {"message": f"Загрузка файла «{file_info['name']}»"})
        try:
            content = download_drive_file(file_id)
        except DriveError as exc:
            message = (
                "Не удалось загрузить файл из Google Drive."
                if deadline is not None
                else str(exc)
            )
            results.append(
                {
                    "fileId": file_id,
                    "fileName": file_info["name"],
                    "status": "error",
                    "message": message,
                    "error": {
                        "code": "drive_error",
                        "message": message,
                        "retryable": True,
                    },
                }
            )
            continue

        if is_image_filename(file_info["name"]) and not is_policy_image_filename(
            file_info["name"]
        ):
            results.append(
                {
                    "fileId": file_id,
                    "fileName": file_info["name"],
                    "status": "error",
                    "message": (
                        "Неподдерживаемый формат изображения для распознавания "
                        "полиса. Поддерживаются JPG, JPEG и PNG."
                    ),
                    "error": {
                        "code": "unsupported_file_type",
                        "message": "Неподдерживаемый формат изображения для распознавания полиса. Поддерживаются JPG, JPEG и PNG.",
                        "retryable": False,
                    },
                }
            )
            continue

        extracted_text = ""
        if not is_policy_image_filename(file_info["name"]):
            try:
                options = (
                    {"on_event": on_event}
                    if on_event and is_pdf_filename(file_info["name"])
                    else {}
                )
                extracted_text = extract_text_from_bytes(
                    content, file_info["name"], **options
                )
            except PolicyRecognitionError as exc:
                if not (
                    policy_vision_fallback_enabled()
                    and is_pdf_filename(file_info["name"])
                ):
                    results.append(
                        {
                            "fileId": file_id,
                            "fileName": file_info["name"],
                            "status": "error",
                            "message": str(exc),
                            "error": _recognition_error_payload(exc),
                        }
                    )
                    continue

        if on_event:
            on_event(
                "processing",
                {
                    "message": f"Файл «{file_info['name']}» обработан",
                    "bytes": len(content),
                    "characters": len(extracted_text),
                },
            )
        downloaded_files.append(
            {
                "id": file_id,
                "name": file_info["name"],
                "text": extracted_text,
                "content": content,
            }
        )

    if on_event:
        for failure in results:
            on_event(
                "warning",
                {"message": failure["message"], "file": failure.get("fileName")},
            )
    if downloaded_files:
        return _recognition_payload(
            results,
            downloaded_files,
            company_names=company_names,
            type_names=type_names,
            bank_names=bank_names,
            deadline=deadline,
            on_stage=on_stage,
            on_draft=on_draft,
            on_event=on_event,
            recover_from_history=recover_from_history,
        )

    return {"results": results}


def _recognition_payload(
    results: list[dict],
    downloaded_files: list[dict[str, object]],
    *,
    company_names: list[dict],
    type_names: list[dict],
    bank_names: list[dict],
    deadline: float | None,
    on_stage: Callable[[str], None] | None,
    on_draft: Callable[[dict], None] | None,
    on_event: EventCallback | None = None,
    recover_from_history: bool = False,
) -> dict:
    combined_text = "\n\n".join(
        f"Файл {file_data['name']}:\n{file_data['text']}"
        for file_data in downloaded_files
    ).strip()
    if not combined_text:
        combined_text = downloaded_files[0]["text"]

    needs_vision = any(
        policy_file_requires_vision(
            str(file_data["name"]), str(file_data.get("text") or "")
        )
        for file_data in downloaded_files
    )
    has_text = any(
        str(file_data.get("text") or "").strip() for file_data in downloaded_files
    )
    if on_event:
        mode = (
            "текст и изображения"
            if needs_vision and has_text
            else "изображения" if needs_vision else "текст"
        )
        on_event("processing", {"message": f"Режим распознавания — {mode}"})
    if deadline is None:
        log_ai_diagnostic(
            "policy.batch_mode_selected",
            files=downloaded_files,
            combined_text=combined_text,
            can_use_vision=policy_vision_fallback_enabled() and needs_vision,
            text_is_poor=needs_vision,
            mode=(
                "mixed"
                if needs_vision and has_text
                else "vision" if needs_vision else "text"
            ),
        )
    recovery = (
        PolicyRecovery() if recover_from_history and deadline is not None else None
    )
    draft_payload: dict | None = None

    def save_draft(draft: dict) -> None:
        nonlocal draft_payload
        draft_results = results.copy()
        _append_parsed_files(
            draft_results,
            downloaded_files,
            draft,
            needs_vision,
            has_text,
            unverified=True,
        )
        draft_payload = {
            "results": draft_results,
            "verification": {"status": "unverified", "reason": "timeout"},
        }
        if recovery and recovery.recovered_stage == "extracting":
            draft_payload["verification"]["reason"] = "recovered"
            draft_payload["recovered"] = True
        if on_draft:
            on_draft(draft_payload)

    options: dict[str, Any] = {
        "extra_companies": company_names,
        "extra_types": type_names,
        "extra_banks": bank_names,
    }
    if deadline is not None:
        options["run"] = PolicyRecognitionRun(
            deadline, on_stage, save_draft, on_event=on_event, recovery=recovery
        )

    try:
        if needs_vision:
            if not policy_vision_fallback_enabled():
                raise PolicyRecognitionError(
                    "Vision-распознавание полисов отключено в настройках."
                )
            data, _ = recognize_policy_from_pdf_images(downloaded_files, **options)
        else:
            data, _ = recognize_policy_from_text(str(combined_text), **options)
    except PolicyRecognitionError as exc:
        if on_event:
            on_event("warning", {"message": str(exc), "code": exc.code})
        reason = _fallback_reason(exc)
        if draft_payload is not None and reason:
            return {
                "results": draft_payload["results"],
                "verification": {"status": "unverified", "reason": reason},
            }
        _append_recognition_error_results(
            results,
            downloaded_files,
            message=str(exc),
            error=exc,
        )
        return {"results": results}

    if recovery and recovery.recovered_stage == "extracting":
        # The validated first response was saved via on_draft. Fail closed if absent.
        if draft_payload is None or not draft_payload.get("recovered"):
            raise PolicyRecognitionError("Не удалось восстановить черновик полиса.")
        return draft_payload

    _append_parsed_files(results, downloaded_files, data, needs_vision, has_text)
    payload = {"results": results}
    if deadline is not None:
        payload["verification"] = {"status": "verified"}
    if recovery and recovery.recovered_stage == "verifying":
        payload["recovered"] = True
    return payload


def _fallback_reason(error: PolicyRecognitionError) -> str | None:
    if (
        error.code == "ai_timeout"
        or error.status_code in {408, 504}
        or isinstance(error.cause, TimeoutError)
    ):
        return "timeout"
    # 502 также является значением по умолчанию для локальных ошибок.
    if error.code in {
        "ai_provider_unavailable",
        "ai_invalid_response",
        "ai_rate_limited",
    } or error.status_code in {429, 500, 503}:
        return "unavailable"
    return None


def _append_parsed_files(
    results: list[dict],
    downloaded_files: list[dict[str, object]],
    data: dict,
    used_vision: bool,
    has_text: bool,
    *,
    unverified: bool = False,
) -> None:
    primary_file_id = downloaded_files[0]["id"]
    for file_data in downloaded_files:
        is_primary = file_data["id"] == primary_file_id
        if is_primary and unverified:
            message = "Самопроверка не завершена. Сверьте данные с полисом."
        elif is_primary and used_vision and has_text:
            message = "Распознано по тексту и изображениям."
        elif is_primary and used_vision:
            message = "Распознано через Vision ИИ."
        elif is_primary:
            message = "Полис распознан."
        else:
            message = (
                "Файл использован в общем распознавании, результат см. "
                "в первом файле."
            )
        payload = {
            "fileId": file_data["id"],
            "fileName": file_data["name"],
            "status": "parsed",
            "message": message,
        }
        if is_primary:
            payload["data"] = data
        results.append(payload)


def _append_recognition_error_results(
    results: list[dict],
    downloaded_files: list[dict[str, object]],
    *,
    message: str,
    error: Exception | None = None,
) -> None:
    for file_data in downloaded_files:
        results.append(
            {
                "fileId": file_data["id"],
                "fileName": file_data["name"],
                "status": "error",
                "message": message,
                "error": (
                    _recognition_error_payload(error)
                    if error
                    else {
                        "code": "recognition_error",
                        "message": message,
                        "retryable": False,
                    }
                ),
            }
        )


def _recognition_error_payload(exc: Exception) -> dict:
    return {
        "code": getattr(exc, "code", "recognition_error"),
        "message": str(exc),
        "retryable": bool(getattr(exc, "retryable", False)),
    }
