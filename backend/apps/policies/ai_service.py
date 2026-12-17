"""Сервис распознавания полисов через AI-провайдера."""

from __future__ import annotations

import base64
import json
import logging
import re
import shutil
import subprocess
import tempfile
import time
from copy import deepcopy
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from io import BytesIO
from pathlib import Path
from typing import Callable, List, Tuple

import openai
import pymupdf
import pytesseract
from apps.common.ai_diagnostics import log_ai_diagnostic
from apps.common.ai_errors import AIRecognitionError, classify_ai_error
from apps.deals.insurance_type_descriptions import AI_INSURANCE_TYPE_DESCRIPTIONS
from django.conf import settings
from docx import Document
from PIL import Image, ImageOps, UnidentifiedImageError
from PyPDF2 import PdfReader

from .polza_history import recover_answer, request_fingerprint
from .recognition_stream import IDLE_SECONDS, stream_answer

logger = logging.getLogger(__name__)

try:
    from jsonschema import ValidationError, validate
except ModuleNotFoundError:  # pragma: no cover - optional dependency
    HAVE_JSONSCHEMA = False
    ValidationError = Exception

    def validate(instance, schema):  # type: ignore[unused-argument]
        """Пустая проверка схемы, если jsonschema недоступна."""
        logger.warning("jsonschema не установлен, проверка схемы пропущена")

else:
    HAVE_JSONSCHEMA = True


CONTROL_CHARS_RE = re.compile(r"[\x00-\x1F\x7F]")
BAD_CONTROL_CHARS_RE = re.compile(r"[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]")
WHITESPACE_RE = re.compile(r"\s+")
CatalogEntry = str | dict[str, object]

DEFAULT_PROMPT = """Ты — ассистент, отвечающий за импорт данных из страховых полисов в CRM.
На основе переданных документов сформируй один JSON по указанной схеме.
В JSON нужны client_name, объект policy и массив payments. Заполняй значения
только из данного договора; не используй типовые или примерные даты и суммы.
ОБЩИЕ ПРАВИЛА
Только по переданным тексту и страницам документов. Никаких догадок или вымышленных данных.

В запросе всегда один договор/полис → всегда один JSON.
Текст может включать несколько документов (уведомление, заявление, полис и т.п.), но все они относятся к одному договору.

СПЕЦИАЛЬНЫЕ ПРАВИЛА
contractor
Всегда пустое поле. Никогда не заполняется, даже если страхователь указан в документе.

sales_channel
Если в документе указаны фамилии агентов "Перебоева" или "Лежнев" — это канал продаж.
Возвращай policy.sales_channel = "Гриша. Ресо" только если страховщик — РЕСО-Гарантия и Музыченко указан среди агентов или представителей страховщика.
Возвращай policy.sales_channel = "Гриша. Сбер" только если страховщик — СберСтрахование и Музыченко указан среди агентов или представителей страховщика.
Возвращай policy.sales_channel = "Гриша. Ренессанс" только если страховщик — Ренессанс страхование и Музыченко указан среди агентов или представителей страховщика. Название страховщика в документе может быть указано как «Ренессанс Страхование» или ПАО «Группа Ренессанс Страхование».
Упоминание банка Сбер или Сбербанка в ипотечных реквизитах не подтверждает страховщика СберСтрахование и не является основанием для канала "Гриша. Сбер".
Распознавай фамилию Музыченко независимо от регистра и наличия инициалов (например, "МУЗЫЧЕНКО Г. В." или "Г. В. Музыченко") в тексте и на сканах.
Если Музыченко указан только как страхователь, застрахованный, собственник или иной клиент, эти правила не применяются.
Для другого страховщика (кроме РЕСО-Гарантии, СберСтрахования и Ренессанс страхования) или если роль Музыченко как агента или представителя страховщика не подтверждена, используй остальные правила канала продаж. Если канал подтвердить не удалось, оставляй поле пустым ("").

insurance_type
Выбирай тип полиса строго из передаваемого справочника CRM: если документ явно говорит об ипотечном покрытии жизни — "Ипотечное страхование (жизнь)", об ипотечном покрытии имущества — "Ипотечное страхование (имущество)", о жизни и имуществе одновременно — "Комплексное ипотечное страхование". При авто- или имущественном покрытии обязателен точный выбор из списка ("Каско", "Авто. Прочее страхование", "ОСАГО" и т.п.), также страховщика выбирай из того же справочника. 
Если можно точно определить тип (например, "Жизнь" или "Квартира"), ищи полное совпадение по справочнику и используй его.
Не придумывай значения, если не получается подобрать запись из справочника, оставляй поле пустым ("").

vehicle_vin
Если указан — обязательно включить и убедиться, что он состоит строго из 17 латинских букв и цифр.
Если не указан — оставить пустым ("").

Параметры КАСКО
Заполняй deductible, official_dealer и gap только для полисов КАСКО.
Если тип полиса не КАСКО — deductible = 0, official_dealer = "", gap = false.
deductible — франшиза числом без пробелов и валюты. Если франшиза не указана — 0.
official_dealer — true, если явно указан ремонт/обслуживание у официального дилера; false, если явно указан неофициальный дилер или ремонт не у дилера; если информации нет — "".
gap — true, если явно указан риск/покрытие GAP; если GAP не найден — false.

Ипотечные реквизиты
Заполняй mortgage_bank и loan_agreement_number только для ипотечных типов страхования.
mortgage_bank выбирай строго из справочника банков CRM; если банк не удалось подтвердить или подобрать, оставляй пустую строку.
loan_agreement_number — номер кредитного договора без добавления вымышленных символов. Для неипотечных типов оба поля оставляй пустыми строками.

payments
Первый элемент массива payments всегда должен иметь payment_date, равную start_date полиса, даже если в документе или графике указана другая плановая дата.
Это правило относится только к payment_date: actual_payment_date заполняй по фактической дате из документа и не меняй её на дату начала полиса без основания.
Если есть общий график — использовать его.
Если указаны только частичные платежи — использовать их.
Если вообще нет дат платежей — считать, что первый платеж = start_date.
Всегда указывай сумму в поле amount как число без пробелов и разделителей.
Если в документе упоминается только общая страховая премия, используй её как единственный платеж и привязывай его к дате начала полиса.
Не путай страховую премию или платеж со страховой суммой, лимитом покрытия,
остатком кредита, франшизой и суммами по другим договорам.

Формат дат
Всегда в ISO-формате: YYYY-MM-DD.
Для start_date и end_date бери срок действия именно этого полиса. Не подставляй
дату оформления, рождения, начала кредита или предыдущего договора.
Дата окончания полиса не может быть больше даты начала + 1 год. Если полис больше чем на 1 год, то ставь дату окончания полиса = дата начала действия + 1 год

ОБРАБОТКА ТЕКСТА
Удаляй пробелы, табуляции, переносы строк и мусор.
Значения полей должны быть очищены и отформатированы.
Не допускаются значения null, -, N/A, undefined и т.п.
Если не уверены в значении поля — оставляйте пустым строкой ("").

ПОРЯДОК ОБРАБОТКИ
Обработай весь текст целиком как один договор/полис:
Определи объект страхования, страховую компанию, тип, даты.
Извлеки и очисти все поля по правилам выше.
Сформируй итоговый JSON.

ЧЕКЛИСТ ПЕРЕД ВЫДАЧЕЙ JSON
 Все даты в формате YYYY-MM-DD
 VIN указан? → обязателен
 VIN состоит из 17 латинских букв и цифр
 contractor = "" всегда
 Для не-КАСКО: deductible = 0, official_dealer = "", gap = false
 Для неипотечных типов: mortgage_bank = "", loan_agreement_number = ""
 insurance_type корректно определён (при возможности)
  Нет null, -, N/A и прочего
"""


def _build_prompt(
    extra_companies: List[CatalogEntry] | None = None,
    extra_types: List[CatalogEntry] | None = None,
    extra_banks: List[CatalogEntry] | None = None,
    *,
    mode: str = "extract",
) -> str:
    """Вернуть системный промпт для распознавания полисов."""

    prompt = getattr(settings, "AI_POLICY_PROMPT", "") or DEFAULT_PROMPT
    if mode == "verify":
        prompt += (
            "\n\nРЕЖИМ САМОПРОВЕРКИ\n"
            "Ты получишь исходный текст/страницы, черновой JSON и список формальных "
            "замечаний от CRM. Сверь каждое поле с документом и верни один финальный "
            "JSON по той же схеме. Исправляй только поля, которые можно подтвердить "
            "по документу. Особенно проверь start_date, end_date и суммы каждого "
            "платежа: не заменяй подтверждённое значение без явного основания в "
            "документе и не копируй значения из примеров или других договоров. "
            "Если поле нельзя подтвердить, оставь пустую строку. "
            "Не добавляй пояснения вне JSON."
        )
    else:
        schema = json.dumps(POLICY_SCHEMA, ensure_ascii=False, separators=(",", ":"))
        prompt += (
            "\n\nРЕЖИМ ИЗВЛЕЧЕНИЯ\n"
            "Сначала извлеки черновой JSON. После этого CRM может отправить его "
            "на отдельную ИИ-самопроверку вместе с формальными замечаниями. "
            "Верни только JSON по этой схеме: "
            f"{schema}"
        )
    if extra_companies:
        companies_line = _format_catalog_entries(extra_companies)
        prompt += (
            "\n\nСправочник CRM содержит следующие страховые компании: "
            f"{companies_line}. Используй точное название из этого списка."
        )
    if extra_types:
        types_line = _format_catalog_entries(
            extra_types,
            default_descriptions=AI_INSURANCE_TYPE_DESCRIPTIONS,
        )
        prompt += (
            "\n\nСправочник CRM содержит следующие виды страхования: "
            f"{types_line}. Описания являются подсказками для выбора. "
            "Отображай значение только если оно есть в этом списке."
        )
    if extra_banks:
        banks_line = _format_catalog_entries(extra_banks)
        prompt += (
            "\n\nСправочник CRM содержит следующие банки: "
            f"{banks_line}. Для mortgage_bank используй точное название из этого списка."
        )
    return prompt


def _format_catalog_entries(
    entries: List[CatalogEntry],
    *,
    default_descriptions: dict[str, str] | None = None,
) -> str:
    """Сформировать компактный список справочника для промпта."""

    formatted: list[str] = []
    seen: set[str] = set()
    for entry in entries:
        if isinstance(entry, dict):
            name = _sanitize_text(entry.get("name"))
            description = _sanitize_text(entry.get("description"))
        else:
            name = _sanitize_text(entry)
            description = ""
        if not name or name in seen:
            continue
        seen.add(name)
        description = description or (default_descriptions or {}).get(name, "")
        if description:
            formatted.append(f"{name}: {description}")
        else:
            formatted.append(name)
    return "; ".join(formatted)


def _log_conversation(label: str, messages: List[dict]) -> str:
    """Записать безопасные метаданные диалога без его содержимого."""

    visual_inputs = sum(
        1
        for message in messages
        if isinstance(message.get("content"), list)
        for item in message["content"]
        if isinstance(item, dict) and item.get("type") == "image_url"
    )
    logger.info(
        "AI policy recognition completed: label=%s messages=%s visual_inputs=%s",
        label,
        len(messages),
        visual_inputs,
    )
    return ""


def _resolve_ai_client_config(*, policy_model: bool = True) -> Tuple[str, str, str]:
    """Вернуть настройки доступа к AI-провайдеру."""

    api_key = getattr(settings, "AI_API_KEY", "")
    if not api_key:
        raise ValueError("AI_API_KEY не задан")
    model = getattr(settings, "AI_MODEL", "") or "google/gemini-2.5-flash-lite"
    if policy_model:
        model = getattr(settings, "POLICY_RECOGNITION_MODEL", "") or model
    base_url = getattr(settings, "AI_BASE_URL", "") or AI_DEFAULT_BASE_URL
    return api_key, base_url, model


MAX_ATTEMPTS = 3
REMINDER = (
    "Ответ должен содержать только один валидный JSON (без ``` и без пояснений). "
    'Все строки должны быть в двойных кавычках; если значение неизвестно — поставь пустую строку ("").'
)
AI_DEFAULT_BASE_URL = "https://polza.ai/api/v1"

DATE_PATTERN = r"^\d{4}-\d{2}-\d{2}$"
VIN_PATTERN = r"^[A-Za-z0-9]{17}$"
AMOUNT_PATTERN = r"^-?\d+(?:[.,]\d{1,2})?$"
SOURCE_VIN_RE = re.compile(r"(?<![A-Za-z0-9])([A-Za-z0-9]{17})(?![A-Za-z0-9])")
SEGMENTED_SOURCE_VIN_RE = re.compile(
    r"(?<![A-Za-z0-9])([A-Za-z0-9](?:[ \t\r\n|]+[A-Za-z0-9]){16})(?![A-Za-z0-9])"
)

CODE_FENCE_RE = re.compile(
    r"```(?:json)?\s*(.*?)\s*```", flags=re.IGNORECASE | re.DOTALL
)
MISSING_VALUE_RE = re.compile(r'("[^"]+"\s*:\s*)(?=,|})')
MISSING_QUOTE_VALUE_RE = re.compile(r'("[^"]+"\s*:\s*)"(?=\s*[,}])')
TRAILING_COMMA_RE = re.compile(r",\s*([}\]])")

POLICY_SCHEMA = {
    "type": "object",
    "properties": {
        "client_name": {"type": "string"},
        "policy": {
            "type": "object",
            "properties": {
                "policy_number": {"type": "string"},
                "insurance_type": {"type": "string"},
                "insurance_company": {"type": "string"},
                "contractor": {"type": "string"},
                "sales_channel": {"type": "string"},
                "start_date": {"type": "string", "pattern": DATE_PATTERN},
                "end_date": {"type": "string", "pattern": DATE_PATTERN},
                "vehicle_brand": {"type": "string"},
                "vehicle_model": {"type": "string"},
                "vehicle_vin": {"type": "string", "pattern": f"^$|{VIN_PATTERN}"},
                "deductible": {
                    "anyOf": [
                        {"type": "number"},
                        {"type": "string", "pattern": AMOUNT_PATTERN},
                    ]
                },
                "official_dealer": {
                    "anyOf": [
                        {"type": "boolean"},
                        {"type": "string", "enum": [""]},
                    ]
                },
                "gap": {"type": "boolean"},
                "mortgage_bank": {"type": "string"},
                "loan_agreement_number": {"type": "string"},
                "note": {"type": "string"},
            },
            "required": [
                "policy_number",
                "insurance_type",
                "insurance_company",
                "contractor",
                "sales_channel",
                "start_date",
                "end_date",
                "vehicle_brand",
                "vehicle_model",
                "vehicle_vin",
                "deductible",
                "official_dealer",
                "gap",
                "mortgage_bank",
                "loan_agreement_number",
                "note",
            ],
            "additionalProperties": False,
        },
        "payments": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "amount": {
                        "anyOf": [
                            {"type": "number"},
                            {"type": "string", "pattern": AMOUNT_PATTERN},
                        ]
                    },
                    "payment_date": {"type": "string", "pattern": DATE_PATTERN},
                    "actual_payment_date": {"type": "string", "pattern": DATE_PATTERN},
                },
                "required": ["amount", "payment_date", "actual_payment_date"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["client_name", "policy", "payments"],
    "additionalProperties": False,
}

POLICY_FUNCTION = {
    "name": "extract_policy",
    "description": "Структурированный JSON результата распознавания полиса",
    "parameters": POLICY_SCHEMA,
}

VISION_USER_PROMPT = (
    "Распознай страховой полис по тексту документов и изображениям. "
    "Если передано несколько файлов, считай их частями одного договора/полиса. "
    "Верни JSON строго по схеме."
)
POLICY_TEXT_TERMS = (
    "полис",
    "страх",
    "договор",
    "осаго",
    "каско",
    "страхователь",
    "страховщик",
    "премия",
    "транспорт",
    "vin",
    "policy",
)


def _bool_setting(name: str, default: bool) -> bool:
    value = getattr(settings, name, default)
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in {"1", "true", "yes", "on"}


def policy_vision_fallback_enabled() -> bool:
    """Вернуть, включён ли vision-фолбэк распознавания полисов."""

    return _bool_setting("POLICY_RECOGNITION_VISION_FALLBACK_ENABLED", True)


def is_pdf_filename(filename: str) -> bool:
    """Проверить, похож ли файл на PDF по имени."""

    return (filename or "").lower().endswith(".pdf")


SUPPORTED_POLICY_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png"}
IMAGE_EXTENSIONS = SUPPORTED_POLICY_IMAGE_EXTENSIONS | {
    ".bmp",
    ".gif",
    ".heic",
    ".heif",
    ".tif",
    ".tiff",
    ".webp",
}


def is_policy_image_filename(filename: str) -> bool:
    """Проверить, поддерживается ли изображение для распознавания полиса."""

    return Path(filename or "").suffix.lower() in SUPPORTED_POLICY_IMAGE_EXTENSIONS


def policy_file_requires_vision(filename: str, text: str) -> bool:
    """Использовать Vision для изображений и PDF без пригодного текста."""

    return is_policy_image_filename(filename) or (
        is_pdf_filename(filename) and is_extracted_policy_text_poor(text)
    )


def is_image_filename(filename: str) -> bool:
    """Проверить, является ли файл изображением по расширению."""

    return Path(filename or "").suffix.lower() in IMAGE_EXTENSIONS


def is_extracted_policy_text_poor(text: str) -> bool:
    """Оценить, можно ли доверять текстовому слою документа."""

    if not isinstance(text, str):
        return True
    stripped = text.strip()
    if len(stripped) < 10:
        return True

    lowered = stripped.lower()
    if lowered.startswith("%pdf-") or (
        "\nobj" in lowered and "stream" in lowered and "endstream" in lowered
    ):
        return True
    term_hits = sum(1 for term in POLICY_TEXT_TERMS if term in lowered)
    if len(stripped) < 40 and term_hits == 0:
        return True

    bad_control_count = len(BAD_CONTROL_CHARS_RE.findall(stripped))
    if bad_control_count > 12 and bad_control_count / max(len(stripped), 1) > 0.001:
        return True

    cyrillic_count = len(re.findall(r"[а-яё]", lowered))
    if term_hits == 0 and cyrillic_count / max(len(stripped), 1) < 0.03:
        return True

    return False


def is_policy_recognition_result_poor(data: dict) -> bool:
    """Оценить, достаточно ли полей вернул text-mode ИИ."""

    if not isinstance(data, dict):
        return True
    if any(
        str(data.get(key) or "").strip() for key in ("policyNumber", "policy_number")
    ):
        return False
    policy = data.get("policy")
    if not isinstance(policy, dict):
        return True

    key_fields = (
        "policy_number",
        "insurance_type",
        "insurance_company",
        "start_date",
        "end_date",
    )
    vehicle_fields = ("vehicle_brand", "vehicle_model", "vehicle_vin")
    filled_key_fields = sum(
        1 for key in key_fields if str(policy.get(key) or "").strip()
    )
    has_vehicle = any(str(policy.get(key) or "").strip() for key in vehicle_fields)
    payments = data.get("payments")
    has_payment = any(
        isinstance(payment, dict)
        and str(payment.get("amount") or "").strip()
        and str(payment.get("payment_date") or "").strip()
        for payment in payments or []
    )
    return filled_key_fields < 2 and not has_vehicle and not has_payment


def extract_text_from_bytes(
    content: bytes,
    filename: str,
    *,
    on_event: Callable[[str, dict], None] | None = None,
) -> str:
    """Извлечь текст из PDF, DOCX или DOC файла."""

    normalized_name = (filename or "").lower()

    if normalized_name.endswith(".docx"):
        try:
            document = Document(BytesIO(content))
        except Exception as exc:
            raise PolicyRecognitionError(
                f"Не удалось извлечь текст из Word-файла {filename}."
            ) from exc

        paragraphs = [paragraph.text.strip() for paragraph in document.paragraphs]
        text = "\n".join(part for part in paragraphs if part)
        if text:
            return text
        raise PolicyRecognitionError(
            f"Не удалось извлечь текст из Word-файла {filename}."
        )

    if normalized_name.endswith(".doc"):
        soffice_path = shutil.which("soffice")
        if not soffice_path:
            raise PolicyRecognitionError(
                "Не удалось извлечь текст из Word-файла. "
                "Для файлов .doc нужен установленный LibreOffice/headless converter (soffice)."
            )
        with tempfile.TemporaryDirectory(prefix="policy-doc-") as temp_dir:
            temp_path = Path(temp_dir)
            input_path = temp_path / "source.doc"
            output_path = temp_path / "source.txt"
            input_path.write_bytes(content)
            try:
                subprocess.run(
                    [
                        soffice_path,
                        "--headless",
                        "--convert-to",
                        "txt:Text",
                        "--outdir",
                        str(temp_path),
                        str(input_path),
                    ],
                    check=True,
                    capture_output=True,
                    text=True,
                    timeout=60,
                )
            except subprocess.TimeoutExpired as exc:
                raise PolicyRecognitionError(
                    f"Не удалось извлечь текст из Word-файла {filename}."
                ) from exc
            except subprocess.CalledProcessError as exc:
                raise PolicyRecognitionError(
                    "Не удалось извлечь текст из Word-файла. "
                    "Для файлов .doc нужен установленный LibreOffice/headless converter (soffice)."
                ) from exc

            if not output_path.exists():
                raise PolicyRecognitionError(
                    f"Не удалось извлечь текст из Word-файла {filename}."
                )

            text = output_path.read_text(encoding="utf-8", errors="ignore").strip()
            if text:
                return text
            raise PolicyRecognitionError(
                f"Не удалось извлечь текст из Word-файла {filename}."
            )

    if normalized_name.endswith(".pdf"):
        try:
            reader = PdfReader(
                content if hasattr(content, "read") else BytesIO(content)
            )
            if on_event:
                on_event(
                    "processing", {"message": f"Страниц в PDF — {len(reader.pages)}"}
                )
            text = "\n".join(page.extract_text() or "" for page in reader.pages)
            if text:
                return text
        except Exception as exc:
            logger.warning("Не удалось прочитать PDF: %s", type(exc).__name__)
            raise PolicyRecognitionError(
                f"Не удалось извлечь текст из PDF-файла {filename}."
            ) from exc
    try:
        return content.decode("utf-8")
    except UnicodeDecodeError:
        return content.decode("utf-8", "ignore")


class PolicyRecognitionError(AIRecognitionError):
    """Ошибка распознавания полиса."""

    def __init__(self, message: str, transcript: str = "", **kwargs) -> None:
        super().__init__(message, **kwargs)
        self.transcript = transcript


@dataclass
class PolicyRecovery:
    """Shared only by the two passes of one newly queued job."""

    generation_id: str | None = None
    recovered_stage: str | None = None


@dataclass(frozen=True)
class PolicyRecognitionRun:
    """Ограничения и события одного фонового распознавания."""

    deadline: float
    on_stage: Callable[[str], None] | None
    on_draft: Callable[[dict], None]
    on_event: Callable[[str, dict], None] | None = None
    on_candidate: Callable[[str], None] | None = None
    recovery: PolicyRecovery | None = None

    def emit(self, kind: str, **data) -> None:
        if self.on_event:
            self.on_event(kind, data)

    def remaining(self) -> float:
        seconds = self.deadline - time.monotonic()
        if seconds <= 0:
            raise PolicyRecognitionError(
                "Истекло время распознавания полиса.",
                code="ai_timeout",
                retryable=True,
                status_code=504,
            )
        return seconds


def _to_data_uri(image_bytes: bytes, mime_type: str) -> str:
    encoded = base64.b64encode(image_bytes).decode("utf-8")
    return f"data:{mime_type};base64,{encoded}"


def _render_pdf_pages_for_vision(
    content: bytes,
    filename: str,
    *,
    remaining_pages: int | None = None,
) -> list[bytes]:
    """Отрендерить и нормализовать страницы PDF для vision-модели."""

    dpi = int(getattr(settings, "POLICY_RECOGNITION_PDF_RENDER_DPI", 180))
    max_pages = int(getattr(settings, "POLICY_RECOGNITION_MAX_VISION_PAGES", 6))
    if remaining_pages is not None:
        max_pages = max(0, min(max_pages, remaining_pages))
    if max_pages <= 0:
        return []

    images: list[bytes] = []
    try:
        with pymupdf.open(stream=content, filetype="pdf") as document:
            for page in document:
                if len(images) >= max_pages:
                    break
                pix = page.get_pixmap(dpi=dpi)
                images.append(_prepare_pdf_page_for_vision(pix.tobytes("png")))
    except Exception as exc:
        raise PolicyRecognitionError(
            f"Не удалось подготовить PDF для vision-распознавания: {filename}."
        ) from exc
    return images


def _detect_pdf_page_rotation(image: Image.Image) -> int:
    """Вернуть требуемый поворот PDF-страницы по OSD или 0 при неопределённости."""

    try:
        osd = pytesseract.image_to_osd(
            image,
            output_type=pytesseract.Output.DICT,
        )
        rotation = int(osd.get("rotate", 0))
        confidence = float(osd.get("orientation_conf", 0))
    except (
        OSError,
        RuntimeError,
        TypeError,
        ValueError,
        AttributeError,
        KeyError,
        pytesseract.TesseractError,
        pytesseract.TesseractNotFoundError,
    ) as exc:
        logger.info(
            "Не удалось определить ориентацию PDF-страницы через OSD: %s",
            type(exc).__name__,
        )
        return 0

    if rotation not in {90, 180, 270}:
        return 0
    if confidence < 5:
        logger.info(
            "OSD не повернул PDF-страницу из-за низкой уверенности: %.2f", confidence
        )
        return 0
    return rotation


def _normalize_image_for_vision(
    image: Image.Image,
    *,
    apply_osd_rotation: bool = False,
) -> bytes:
    """Нормализовать изображение и ограничить его размер для vision-модели."""

    image = ImageOps.exif_transpose(image)
    if apply_osd_rotation:
        rotation = _detect_pdf_page_rotation(image)
        if rotation:
            image = image.rotate(360 - rotation, expand=True)

    max_dimension = int(
        getattr(settings, "POLICY_RECOGNITION_MAX_IMAGE_DIMENSION", 2048)
    )
    if max_dimension > 0:
        image.thumbnail((max_dimension, max_dimension), Image.Resampling.LANCZOS)

    normalized = BytesIO()
    has_alpha = "A" in image.getbands() or "transparency" in image.info
    if has_alpha:
        image.convert("RGBA").save(normalized, format="PNG", optimize=True)
    else:
        image.convert("RGB").save(
            normalized,
            format="JPEG",
            quality=90,
            optimize=True,
        )
    return normalized.getvalue()


def _prepare_pdf_page_for_vision(content: bytes) -> bytes:
    """Нормализовать отрендеренную PDF-страницу и исправить её ориентацию по OSD."""

    try:
        with Image.open(BytesIO(content)) as source:
            source.load()
            return _normalize_image_for_vision(source, apply_osd_rotation=True)
    except (OSError, UnidentifiedImageError, ValueError) as exc:
        raise PolicyRecognitionError(
            "Не удалось подготовить PDF-страницу для vision-распознавания."
        ) from exc


def _prepare_image_for_vision(content: bytes, filename: str) -> bytes:
    """Нормализовать загруженное изображение, применить EXIF-поворот и ограничить размер."""

    if not is_policy_image_filename(filename):
        raise PolicyRecognitionError(
            "Неподдерживаемый формат изображения для распознавания полиса: "
            f"{filename}. Поддерживаются JPG, JPEG и PNG."
        )
    try:
        with Image.open(BytesIO(content)) as source:
            source.load()
            return _normalize_image_for_vision(source)
    except (OSError, UnidentifiedImageError, ValueError) as exc:
        raise PolicyRecognitionError(
            f"Не удалось подготовить изображение для vision-распознавания: {filename}."
        ) from exc


def _image_mime_type(image_bytes: bytes) -> str:
    """Вернуть MIME-тип нормализованного visual-входа."""

    return "image/png" if image_bytes.startswith(b"\x89PNG") else "image/jpeg"


def _validate_policy_payload(data: dict) -> None:
    if HAVE_JSONSCHEMA:
        validate(instance=data, schema=POLICY_SCHEMA)
    else:
        _basic_policy_validate(data)


def _extract_source_vin_candidates(source_text: str) -> list[str]:
    """Вернуть уникальные VIN из текста, включая значения из ячеек таблицы."""

    if not isinstance(source_text, str):
        return []

    candidates = set(SOURCE_VIN_RE.findall(source_text))
    for segmented in SEGMENTED_SOURCE_VIN_RE.findall(source_text):
        candidate = re.sub(r"[^A-Za-z0-9]", "", segmented)
        if re.fullmatch(VIN_PATTERN, candidate):
            candidates.add(candidate)
    return sorted(candidates)


def _reconcile_policy_vin(data: dict, source_text: str) -> dict:
    """Сверить VIN из ответа AI с детерминированно извлечённым источником."""

    policy = data.get("policy") if isinstance(data, dict) else None
    if not isinstance(policy, dict) or "vehicle_vin" not in policy:
        return data

    source_vins = _extract_source_vin_candidates(source_text)
    ai_vin = policy.get("vehicle_vin")
    normalized_ai_vin = ai_vin.strip() if isinstance(ai_vin, str) else ai_vin
    action = "kept_ai_value"

    if len(source_vins) == 1:
        confirmed_vin = source_vins[0]
        policy["vehicle_vin"] = confirmed_vin
        action = (
            "confirmed_source_vin"
            if normalized_ai_vin == confirmed_vin
            else "replaced_with_source_vin"
        )
    elif source_vins and normalized_ai_vin not in source_vins:
        policy["vehicle_vin"] = ""
        action = "cleared_ambiguous_source_vin"
    elif not isinstance(normalized_ai_vin, str) or not re.fullmatch(
        VIN_PATTERN, normalized_ai_vin
    ):
        policy["vehicle_vin"] = ""
        action = "cleared_invalid_ai_vin"

    log_ai_diagnostic(
        "policy.vin_reconciled",
        source="text" if source_text.strip() else "vision_without_text",
        source_vin_candidates=source_vins,
        source_vin_candidate_count=len(source_vins),
        ai_vin=normalized_ai_vin,
        final_vin=policy.get("vehicle_vin"),
        action=action,
    )
    return data


def _parse_policy_answer(answer: str, *, validate_payload: bool = True) -> dict:
    extracted = _extract_json_from_answer(answer)
    repaired = _repair_json_payload(extracted)
    data = json.loads(repaired, strict=False)
    data = _normalize_policy_payload(data)
    if validate_payload:
        _validate_policy_payload(data)
    return data


def _build_vision_messages(
    files: list[dict[str, object]],
    *,
    extra_companies: List[CatalogEntry] | None = None,
    extra_types: List[CatalogEntry] | None = None,
    extra_banks: List[CatalogEntry] | None = None,
) -> tuple[list[dict], str]:
    max_pages = int(getattr(settings, "POLICY_RECOGNITION_MAX_VISION_PAGES", 6))
    visual_inputs = 0
    user_content: list[dict] = [{"type": "text", "text": VISION_USER_PROMPT}]
    source_hint_parts: list[str] = []
    visual_files = [
        file_data
        for file_data in files
        if policy_file_requires_vision(
            str(file_data.get("name") or ""), str(file_data.get("text") or "")
        )
    ]
    if len(visual_files) > max_pages:
        raise PolicyRecognitionError(
            f"Лимит визуальных входов для одного распознавания: {max_pages}. "
            "Выберите меньше файлов и повторите попытку.",
            code="vision_input_limit",
        )

    visual_file_index = 0
    for file_data in files:
        filename = str(file_data.get("name") or "")
        content = file_data.get("content")
        source_text = str(file_data.get("text") or "")
        if source_text:
            source_hint_parts.append(f"Файл {filename}:\n{source_text}")
            if not is_pdf_filename(filename) or not is_extracted_policy_text_poor(
                source_text
            ):
                user_content.append(
                    {"type": "text", "text": f"Файл {filename}:\n{source_text}"}
                )
        if not policy_file_requires_vision(filename, source_text):
            continue
        if not isinstance(content, bytes):
            raise PolicyRecognitionError(f"Не удалось прочитать файл {filename}.")
        remaining_pages = (
            max_pages - visual_inputs - (len(visual_files) - visual_file_index - 1)
        )
        if is_pdf_filename(filename):
            images = _render_pdf_pages_for_vision(
                content,
                filename,
                remaining_pages=remaining_pages,
            )
        elif is_policy_image_filename(filename):
            images = [_prepare_image_for_vision(content, filename)]
        else:
            raise PolicyRecognitionError(f"Неподдерживаемый файл {filename}.")
        if not images:
            raise PolicyRecognitionError(
                f"Не удалось подготовить визуальное содержимое файла {filename}."
            )
        user_content.append({"type": "text", "text": f"Файл: {filename}"})
        for image_bytes in images:
            user_content.append(
                {
                    "type": "image_url",
                    "image_url": {
                        "url": _to_data_uri(image_bytes, _image_mime_type(image_bytes))
                    },
                }
            )
        visual_inputs += len(images)
        visual_file_index += 1

    if visual_inputs == 0:
        raise PolicyRecognitionError(
            "Нет изображений или PDF-страниц для vision-распознавания полиса."
        )

    messages = [
        {
            "role": "system",
            "content": _build_prompt(
                extra_companies, extra_types, extra_banks, mode="extract"
            ),
        },
        {"role": "user", "content": user_content},
    ]
    return messages, "\n\n".join(source_hint_parts)


def _extract_balanced_json(text: str) -> str:
    """Вытащить первый корректно сбалансированный JSON-объект/массив из строки."""

    if not isinstance(text, str):
        return ""

    cleaned = text.lstrip("\ufeff").strip()
    if not cleaned:
        return ""

    obj_start = cleaned.find("{")
    arr_start = cleaned.find("[")
    starts = [pos for pos in (obj_start, arr_start) if pos != -1]
    if not starts:
        return ""

    start = min(starts)
    stack: list[str] = ["}" if cleaned[start] == "{" else "]"]
    in_string = False
    escaped = False

    for idx in range(start + 1, len(cleaned)):
        ch = cleaned[idx]

        if in_string:
            if escaped:
                escaped = False
                continue
            if ch == "\\":
                escaped = True
                continue
            if ch == '"':
                in_string = False
            continue

        if ch == '"':
            in_string = True
            continue

        if ch == "{":
            stack.append("}")
            continue
        if ch == "[":
            stack.append("]")
            continue

        if ch in ("}", "]"):
            if not stack or ch != stack[-1]:
                return ""
            stack.pop()
            if not stack:
                return cleaned[start : idx + 1].strip()

    return ""


def _sanitize_text(value: object) -> str:
    """Очистить строку от мусора/переносов/управляющих символов по правилам импорта."""

    if value is None:
        return ""
    if not isinstance(value, str):
        value = str(value)
    cleaned = value.replace("\u00a0", " ").lstrip("\ufeff")
    cleaned = CONTROL_CHARS_RE.sub(" ", cleaned)
    cleaned = WHITESPACE_RE.sub(" ", cleaned).strip()
    return cleaned


def _extract_json_from_answer(answer: str) -> str:
    """Достать JSON-объект из ответа модели (часто приходит в ```json ... ```)."""

    if not isinstance(answer, str):
        return ""
    text = answer.lstrip("\ufeff").strip()
    if not text:
        return ""

    fenced = CODE_FENCE_RE.search(text)
    if fenced:
        inner = fenced.group(1).strip()
        extracted = _extract_balanced_json(inner)
        if extracted:
            return extracted
        text = inner

    if text.startswith("```"):
        lines = text.splitlines()
        if lines:
            lines = lines[1:]
        text = "\n".join(lines).strip()
        if text.endswith("```"):
            text = text[: text.rfind("```")].strip()

    extracted = _extract_balanced_json(text)
    if extracted:
        return extracted
    return text


def _repair_json_payload(payload: str) -> str:
    """Попытаться поправить типовые ошибки в JSON (пустые значения, трейлинговые запятые)."""

    if not isinstance(payload, str):
        return ""
    repaired = payload
    repaired = MISSING_QUOTE_VALUE_RE.sub(r'\1""', repaired)
    repaired = MISSING_VALUE_RE.sub(r'\1""', repaired)
    repaired = TRAILING_COMMA_RE.sub(r"\1", repaired)
    return repaired


def _basic_policy_validate(data: dict) -> None:
    """Минимальная валидация структуры, если jsonschema недоступен."""

    if not isinstance(data, dict):
        raise PolicyRecognitionError("Ответ должен быть объектом JSON")

    for key in ("client_name", "policy", "payments"):
        if key not in data:
            raise PolicyRecognitionError(f"Отсутствует ключ {key!r}")

    policy = data.get("policy")
    if not isinstance(policy, dict):
        raise PolicyRecognitionError("policy должен быть объектом JSON")

    required_policy_keys = (
        "policy_number",
        "insurance_type",
        "insurance_company",
        "contractor",
        "sales_channel",
        "start_date",
        "end_date",
        "vehicle_brand",
        "vehicle_model",
        "vehicle_vin",
        "deductible",
        "official_dealer",
        "gap",
        "mortgage_bank",
        "loan_agreement_number",
        "note",
    )
    for key in required_policy_keys:
        if key not in policy:
            raise PolicyRecognitionError(f"В policy отсутствует ключ {key!r}")

    date_re = re.compile(r"^\d{4}-\d{2}-\d{2}$")
    for key in ("start_date", "end_date"):
        value = policy.get(key)
        if not isinstance(value, str) or not date_re.fullmatch(value):
            raise PolicyRecognitionError(f"{key} должен быть строкой YYYY-MM-DD")

    vin = policy.get("vehicle_vin")
    if not isinstance(vin, str):
        raise PolicyRecognitionError("vehicle_vin должен быть строкой")
    if vin and not re.fullmatch(r"^[A-Za-z0-9]{17}$", vin):
        raise PolicyRecognitionError(
            "vehicle_vin должен быть пустым или VIN из 17 символов"
        )
    deductible = policy.get("deductible")
    if not isinstance(deductible, (int, float, str)):
        raise PolicyRecognitionError("deductible должен быть числом или строкой")
    official_dealer = policy.get("official_dealer")
    if not isinstance(official_dealer, bool) and official_dealer != "":
        raise PolicyRecognitionError('official_dealer должен быть true, false или ""')
    if not isinstance(policy.get("gap"), bool):
        raise PolicyRecognitionError("gap должен быть true или false")

    payments = data.get("payments")
    if not isinstance(payments, list):
        raise PolicyRecognitionError("payments должен быть массивом")
    for idx, payment in enumerate(payments):
        if not isinstance(payment, dict):
            raise PolicyRecognitionError(f"payments[{idx}] должен быть объектом")
        for key in ("amount", "payment_date", "actual_payment_date"):
            if key not in payment:
                raise PolicyRecognitionError(
                    f"В payments[{idx}] отсутствует ключ {key!r}"
                )
        amount = payment.get("amount")
        if not isinstance(amount, (int, float, str)):
            raise PolicyRecognitionError(
                f"payments[{idx}].amount должен быть числом или строкой"
            )
        for key in ("payment_date", "actual_payment_date"):
            value = payment.get(key)
            if not isinstance(value, str) or not date_re.fullmatch(value):
                raise PolicyRecognitionError(
                    f"payments[{idx}].{key} должен быть YYYY-MM-DD"
                )


def _normalize_date(value: object) -> str:
    """Привести дату к YYYY-MM-DD, понимая популярные форматы."""

    if not isinstance(value, str):
        return ""
    raw = value.strip()
    if not raw:
        return ""
    if re.fullmatch(r"^\d{4}-\d{2}-\d{2}$", raw):
        return raw

    raw = raw.replace("\\", "/").replace(".", "-").replace("/", "-")
    raw = re.sub(r"\s+", "", raw)
    for fmt in ("%d-%m-%Y", "%d-%m-%y", "%Y-%m-%d", "%Y-%d-%m"):
        try:
            parsed = datetime.strptime(raw, fmt).date()
            return parsed.isoformat()
        except ValueError:
            continue
    return ""


def _normalize_amount(value: object) -> str:
    """Нормализовать сумму в строку без пробелов, с точкой как разделителем."""

    if value is None:
        return "0"
    if isinstance(value, (int, Decimal)):
        return str(value)
    if isinstance(value, float):
        # У float возможны хвосты, поэтому конвертируем через строку
        return str(Decimal(str(value)))
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return "0"
        cleaned = (
            raw.replace("\u00a0", "")
            .replace(" ", "")
            .replace("руб.", "")
            .replace("руб", "")
            .replace("₽", "")
        )
        cleaned = cleaned.replace(",", ".")
        cleaned = re.sub(r"[^0-9.\\-]", "", cleaned)
        if cleaned in ("", "-", ".", "-."):
            return "0"
        try:
            return str(Decimal(cleaned))
        except InvalidOperation:
            return "0"
    return "0"


def _preserve_source_supported_values(
    draft: dict, verified: dict, source_text: str
) -> dict:
    """Не принимать неподтверждённую замену дат и платежей при самопроверке текста."""

    if not source_text.strip():
        return verified

    source_dates = {
        _normalize_date(match.group())
        for match in re.finditer(
            r"(?<!\d)(?:\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{4})(?!\d)",
            source_text,
        )
    }
    source_amounts: set[Decimal] = set()
    for line in source_text.splitlines():
        if not re.search(r"преми|взнос|плат[её]ж|к оплате|оплачено", line, re.I):
            continue
        without_dates = re.sub(
            r"(?<!\d)(?:\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{4})(?!\d)",
            " ",
            line,
        )
        for match in re.finditer(
            r"(?<![\w])(?:\d{1,3}(?:[ \u00a0]\d{3})+|\d+)(?:[,.]\d{1,2})?(?![\w])",
            without_dates,
        ):
            source_amounts.add(Decimal(_normalize_amount(match.group())))

    reconciled: list[str] = []
    draft_policy = draft.get("policy")
    verified_policy = verified.get("policy")
    if isinstance(draft_policy, dict) and isinstance(verified_policy, dict):
        for field in ("start_date", "end_date"):
            old = _normalize_date(draft_policy.get(field))
            new = _normalize_date(verified_policy.get(field))
            if old and old != new and old in source_dates and new not in source_dates:
                verified_policy[field] = draft_policy[field]
                reconciled.append(f"policy.{field}")

    draft_payments = draft.get("payments")
    verified_payments = verified.get("payments")
    if (
        isinstance(draft_payments, list)
        and isinstance(verified_payments, list)
        and len(draft_payments) == len(verified_payments)
    ):
        for index, (old_payment, new_payment) in enumerate(
            zip(draft_payments, verified_payments)
        ):
            if not isinstance(old_payment, dict) or not isinstance(new_payment, dict):
                continue
            old = Decimal(_normalize_amount(old_payment.get("amount")))
            new = Decimal(_normalize_amount(new_payment.get("amount")))
            if (
                old > 0
                and old != new
                and old in source_amounts
                and new not in source_amounts
            ):
                new_payment["amount"] = old_payment["amount"]
                reconciled.append(f"payments.{index}.amount")

    if reconciled:
        log_ai_diagnostic("policy.source_values_preserved", fields=reconciled)
    return verified


def _normalize_boolean(value: object, *, default: bool) -> bool:
    """Нормализовать булево значение из ответа ИИ."""

    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float, Decimal)):
        return value != 0
    if isinstance(value, str):
        normalized = _sanitize_text(value).lower()
        if not normalized:
            return default
        negative_values = {
            "0",
            "false",
            "no",
            "нет",
            "не",
            "отсутствует",
            "без gap",
            "не указан",
            "не указано",
            "неофициальный",
            "неофициальный дилер",
            "не у официального дилера",
            "не у дилера",
        }
        positive_values = {
            "1",
            "true",
            "yes",
            "да",
            "есть",
            "указан",
            "указано",
            "gap",
            "официальный",
            "официальный дилер",
        }
        if normalized in negative_values:
            return False
        if normalized in positive_values:
            return True
    return default


def _normalize_tristate_boolean(value: object) -> bool | str:
    """Вернуть true/false или пустую строку для неизвестного значения."""

    if value == "":
        return ""
    if value is None:
        return ""
    if isinstance(value, str):
        normalized = _sanitize_text(value).lower()
        if not normalized or normalized in {"не указано", "не указан", "не найдено"}:
            return ""
    return _normalize_boolean(value, default=False)


def _is_casco_type(value: object) -> bool:
    normalized = _sanitize_text(value).lower()
    return "каско" in normalized or "casco" in normalized


def _is_mortgage_type(value: object) -> bool:
    normalized = _sanitize_text(value).lower()
    return "ипотек" in normalized or "ипотеч" in normalized or "mortgage" in normalized


def _normalize_policy_payload(data: dict) -> dict:
    """Подчистить типовые ошибки распознавания перед валидацией."""

    if not isinstance(data, dict):
        return data

    if "client_name" in data:
        data["client_name"] = _sanitize_text(data.get("client_name"))
    policy = data.get("policy")
    if isinstance(policy, dict):
        for key in (
            "policy_number",
            "insurance_type",
            "insurance_company",
            "contractor",
            "sales_channel",
            "vehicle_brand",
            "vehicle_model",
            "vehicle_vin",
            "mortgage_bank",
            "loan_agreement_number",
        ):
            if key in policy:
                policy[key] = _sanitize_text(policy.get(key))
        is_casco = _is_casco_type(policy.get("insurance_type"))
        if is_casco:
            policy["deductible"] = _normalize_amount(policy.get("deductible"))
            policy["official_dealer"] = _normalize_tristate_boolean(
                policy.get("official_dealer")
            )
            policy["gap"] = _normalize_boolean(policy.get("gap"), default=False)
        else:
            policy["deductible"] = "0"
            policy["official_dealer"] = ""
            policy["gap"] = False
        if not _is_mortgage_type(policy.get("insurance_type")):
            policy["mortgage_bank"] = ""
            policy["loan_agreement_number"] = ""
        policy["note"] = _sanitize_text(policy.get("note"))
        for key in ("start_date", "end_date"):
            normalized = _normalize_date(policy.get(key))
            if normalized:
                policy[key] = normalized
        vin = policy.get("vehicle_vin")
        if isinstance(vin, str):
            policy["vehicle_vin"] = vin.strip()

    payments = data.get("payments")
    if isinstance(payments, list):
        for payment in payments:
            if not isinstance(payment, dict):
                continue
            payment["amount"] = _normalize_amount(payment.get("amount"))
            if "payment_date" in payment:
                payment["payment_date"] = _sanitize_text(payment.get("payment_date"))
            if "actual_payment_date" in payment:
                payment["actual_payment_date"] = _sanitize_text(
                    payment.get("actual_payment_date")
                )
            payment_date = _normalize_date(payment.get("payment_date"))
            if payment_date:
                payment["payment_date"] = payment_date
            actual_payment_date = _normalize_date(payment.get("actual_payment_date"))
            if actual_payment_date:
                payment["actual_payment_date"] = actual_payment_date
            if payment_date and not payment.get("actual_payment_date"):
                payment["actual_payment_date"] = payment_date
    return data


def _build_retry_message_for_validation(exc: ValidationError) -> str:
    """Сформировать уточняющее сообщение для повторного запроса после ошибки валидации."""

    error_text = str(exc)
    if "vehicle_vin" in error_text or (
        "pattern" in error_text and "A-Za-z0-9" in error_text
    ):
        return (
            f"{REMINDER} VIN должен состоять из 17 латинских букв и цифр; "
            'если VIN не указан или есть сомнения — верни "vehicle_vin": "".'
        )
    return REMINDER


def _collect_formal_issues(data: dict) -> list[str]:
    """Собрать формальные замечания без извлечения значений из исходного текста."""

    issues: list[str] = []
    if not isinstance(data, dict):
        return ["Ответ должен быть объектом JSON."]
    policy = data.get("policy")
    if not isinstance(policy, dict):
        issues.append("policy должен быть объектом JSON.")
        return issues

    required_policy_keys = (
        "policy_number",
        "insurance_type",
        "insurance_company",
        "contractor",
        "sales_channel",
        "start_date",
        "end_date",
        "vehicle_brand",
        "vehicle_model",
        "vehicle_vin",
        "deductible",
        "official_dealer",
        "gap",
        "mortgage_bank",
        "loan_agreement_number",
        "note",
    )
    for key in required_policy_keys:
        if key not in policy:
            issues.append(f"В policy отсутствует ключ {key!r}.")

    if str(policy.get("contractor") or "").strip():
        issues.append("policy.contractor должен оставаться пустой строкой.")
    for key in ("start_date", "end_date"):
        value = policy.get(key)
        if not isinstance(value, str) or not re.fullmatch(DATE_PATTERN, value):
            issues.append(f"policy.{key} должен быть датой YYYY-MM-DD.")
    vin = policy.get("vehicle_vin")
    if vin and (
        not isinstance(vin, str) or not re.fullmatch(VIN_PATTERN, str(vin).strip())
    ):
        issues.append(
            "policy.vehicle_vin должен быть пустым или VIN из 17 латинских букв и цифр."
        )
    deductible = policy.get("deductible")
    if deductible in ("", None):
        issues.append(
            "policy.deductible должен быть числом; если франшиза не указана — 0."
        )
    elif not isinstance(deductible, (int, float, str)):
        issues.append("policy.deductible должен быть числом или строкой с числом.")
    official_dealer = policy.get("official_dealer")
    if not isinstance(official_dealer, bool) and official_dealer != "":
        issues.append('policy.official_dealer должен быть true, false или "".')
    if not isinstance(policy.get("gap"), bool):
        issues.append("policy.gap должен быть true или false.")

    payments = data.get("payments")
    if not isinstance(payments, list):
        issues.append("payments должен быть массивом.")
        return issues
    for idx, payment in enumerate(payments):
        if not isinstance(payment, dict):
            issues.append(f"payments[{idx}] должен быть объектом.")
            continue
        amount = payment.get("amount")
        if amount in ("", None):
            issues.append(f"payments[{idx}].amount не должен быть пустым.")
        elif not isinstance(amount, (int, float, str)):
            issues.append(f"payments[{idx}].amount должен быть числом или строкой.")
        for key in ("payment_date", "actual_payment_date"):
            value = payment.get(key)
            if not isinstance(value, str) or not re.fullmatch(DATE_PATTERN, value):
                issues.append(f"payments[{idx}].{key} должен быть датой YYYY-MM-DD.")
    return issues


def _build_verification_message(
    source_text: str,
    draft_data: dict,
    formal_issues: list[str],
) -> str:
    issues_text = "\n".join(f"- {issue}" for issue in formal_issues) or "- нет"
    draft_json = json.dumps(draft_data, ensure_ascii=False, indent=2)
    source = (
        source_text.strip() or "Текстовый слой отсутствует; сверяй по изображениям."
    )
    return (
        "Проверь черновой JSON распознавания полиса по исходному документу.\n\n"
        "Формальные замечания CRM:\n"
        f"{issues_text}\n\n"
        "Черновой JSON:\n"
        f"{draft_json}\n\n"
        "Исходный текст документа:\n"
        f"{source}\n\n"
        "Сначала сверь даты начала и окончания действия и каждую сумму платежа "
        "с исходным документом. Страховая сумма и лимиты покрытия не являются "
        "страховой премией. Сохрани подтверждённые значения черновика.\n\n"
        "Верни только финальный JSON по схеме. Не объясняй изменения вне JSON."
    )


def _verification_visual_content(messages: List[dict]) -> list[dict]:
    """Вернуть visual-вложения исходного запроса для самопроверки."""

    for message in messages:
        content = message.get("content")
        if message.get("role") != "user" or not isinstance(content, list):
            continue
        return [
            item
            for item in content
            if isinstance(item, dict) and item.get("type") in {"image_url"}
        ]
    return []


def _progress_content(content: object) -> str:
    """Не передавать base64-вложения в прогресс и логи."""

    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(
            str(item.get("text") or "")
            for item in content
            if isinstance(item, dict) and item.get("type") == "text"
        )
    return ""


def _vision_input_dimensions(messages: List[dict]) -> list[str]:
    """Вернуть размеры visual-вложений, не раскрывая их содержимое в логах."""

    dimensions: list[str] = []
    for message in messages:
        content = message.get("content")
        if not isinstance(content, list):
            continue
        for item in content:
            url = (
                item.get("image_url", {}).get("url")
                if isinstance(item, dict) and item.get("type") == "image_url"
                else ""
            )
            if not isinstance(url, str) or "," not in url:
                continue
            try:
                image_data = base64.b64decode(url.split(",", 1)[1])
                with Image.open(BytesIO(image_data)) as image:
                    dimensions.append(f"{image.width}x{image.height}")
            except (OSError, ValueError):
                dimensions.append("unknown")
    return dimensions


def _chat_request(
    messages: List[dict],
    *,
    progress_cb: Callable[[str, str], None] | None = None,
    cancel_cb: Callable[[], bool] | None = None,
    policy_model: bool = True,
    use_tools: bool = True,
    run: PolicyRecognitionRun | None = None,
) -> str:
    api_key, base_url, model = _resolve_ai_client_config(policy_model=policy_model)
    started_at = time.monotonic()
    if run is None:
        client = openai.OpenAI(api_key=api_key, base_url=base_url)
    else:
        client = openai.OpenAI(
            api_key=api_key,
            base_url=base_url,
            timeout=min(run.remaining(), IDLE_SECONDS),
            max_retries=0,
        )
    logger.debug(
        "Используем AI-провайдера (model=%s, base_url=%s)",
        model,
        base_url,
    )

    tools = [{"type": "function", "function": POLICY_FUNCTION}]
    tool_choice = {"type": "function", "function": {"name": POLICY_FUNCTION["name"]}}
    request_kwargs = {"model": model, "messages": messages, "temperature": 0}
    if use_tools:
        request_kwargs.update({"tools": tools, "tool_choice": tool_choice})
    if run:
        journal_messages = []
        for message in messages:
            content = _progress_content(message["content"])
            for index, size in enumerate(_vision_input_dimensions([message]), 1):
                content += f"\n[Изображение {index}, {size}]"
            journal_messages.append({"role": message["role"], "content": content})
        stage = "extracting" if run.on_candidate is not None else "verifying"
        history = run.recovery if base_url.rstrip("/") == AI_DEFAULT_BASE_URL else None
        metadata = {}
        if history is not None:
            # Never look up the verification response by the first pass ID.
            history.generation_id = None
            fingerprint = request_fingerprint(messages)
            sent_at = datetime.now(timezone.utc)
            metadata = {
                "stage": stage,
                "fingerprint": fingerprint,
                "sent_at": sent_at.isoformat(),
            }
        run.emit(
            "request",
            **metadata,
            model=model,
            messages=journal_messages,
            temperature=0,
            stream=True,
        )
        try:
            return stream_answer(client, request_kwargs, run)
        except Exception as exc:
            error = classify_ai_error(exc)
            if history is None or not (
                error.code in {"ai_timeout", "ai_provider_unavailable"}
                or error.status_code == 504
                or isinstance(exc, (TimeoutError, ConnectionError))
            ):
                raise
            run.remaining()
            if run.on_stage:
                run.on_stage("recovering")
            run.emit(
                "processing",
                message="Ищем ответ в истории Polza.ai без повторного запроса к модели.",
                stage=stage,
            )
            recovered = recover_answer(
                api_key=api_key,
                model=model,
                fingerprint=fingerprint,
                sent_at=sent_at,
                generation_id=history.generation_id,
                run=run,
            )
            if recovered is None:
                raise
            history.recovered_stage = stage
            return recovered
    log_ai_diagnostic(
        "policy.request",
        model=model,
        base_url=base_url,
        streaming=bool(progress_cb),
        messages=messages,
        tools=tools if use_tools else [],
        tool_choice=tool_choice if use_tools else None,
    )

    def _check_cancel() -> None:
        if cancel_cb and cancel_cb():
            logger.info("Запрос к AI-провайдеру отменён пользователем")
            raise InterruptedError("Запрос к AI-провайдеру отменён")

    if progress_cb:
        stream = client.chat.completions.create(
            **request_kwargs,
            stream=True,
        )
        parts: List[str] = []
        content_parts: List[str] = []
        try:
            for chunk in stream:
                _check_cancel()
                delta = chunk.choices[0].delta if chunk.choices else None
                tool_calls = delta.tool_calls if delta else None
                if tool_calls:
                    func = tool_calls[0].function if tool_calls else None
                    if func:
                        part = func.arguments or ""
                        if part:
                            parts.append(part)
                            progress_cb("assistant", part)
                        continue
                content = getattr(delta, "content", None) if delta else None
                if content:
                    content_parts.append(content)
                    progress_cb("assistant", content)
        finally:
            close_method = getattr(stream, "close", None)
            if callable(close_method):
                close_method()
        result = "".join(parts) or "".join(content_parts)
        logger.info(
            "AI policy request completed: model=%s visual_inputs=%s dimensions=%s duration_ms=%s status=success",
            model,
            sum(
                1
                for message in messages
                if isinstance(message.get("content"), list)
                for item in message["content"]
                if isinstance(item, dict) and item.get("type") == "image_url"
            ),
            _vision_input_dimensions(messages),
            round((time.monotonic() - started_at) * 1000),
        )
        log_ai_diagnostic(
            "policy.response",
            model=model,
            streaming=True,
            response=result,
            duration_ms=round((time.monotonic() - started_at) * 1000),
        )
        return result

    resp = client.chat.completions.create(
        **request_kwargs,
    )
    message = resp.choices[0].message
    tool_calls = getattr(message, "tool_calls", None)
    if tool_calls and tool_calls[0].function and tool_calls[0].function.arguments:
        result = tool_calls[0].function.arguments
    else:
        result = getattr(message, "content", None) or ""
    if result:
        logger.info(
            "AI policy request completed: model=%s visual_inputs=%s dimensions=%s duration_ms=%s status=success",
            model,
            sum(
                1
                for message in messages
                if isinstance(message.get("content"), list)
                for item in message["content"]
                if isinstance(item, dict) and item.get("type") == "image_url"
            ),
            _vision_input_dimensions(messages),
            round((time.monotonic() - started_at) * 1000),
        )
        log_ai_diagnostic(
            "policy.response",
            model=model,
            streaming=False,
            response=result,
            provider_response=resp,
            duration_ms=round((time.monotonic() - started_at) * 1000),
        )
        return result
    raise RuntimeError("AI-провайдер вернул пустой ответ")


def _chat(
    messages: List[dict],
    *,
    progress_cb: Callable[[str, str], None] | None = None,
    cancel_cb: Callable[[], bool] | None = None,
    policy_model: bool = True,
    use_tools: bool = True,
    run: PolicyRecognitionRun | None = None,
) -> str:
    """Выполнить запрос к AI и записать безопасный результат ошибки."""

    started_at = time.monotonic()
    try:
        result = _chat_request(
            messages,
            progress_cb=progress_cb,
            cancel_cb=cancel_cb,
            policy_model=policy_model,
            use_tools=use_tools,
            run=run,
        )
        if run is not None:
            run.remaining()
        return result
    except Exception as exc:
        model = getattr(settings, "AI_MODEL", "") or "google/gemini-2.5-flash-lite"
        if policy_model:
            model = getattr(settings, "POLICY_RECOGNITION_MODEL", "") or model
        visual_inputs = sum(
            1
            for message in messages
            if isinstance(message.get("content"), list)
            for item in message["content"]
            if isinstance(item, dict) and item.get("type") == "image_url"
        )
        logger.warning(
            "AI policy request completed: model=%s visual_inputs=%s dimensions=%s duration_ms=%s status=error reason=%s",
            model,
            visual_inputs,
            _vision_input_dimensions(messages),
            round((time.monotonic() - started_at) * 1000),
            type(exc).__name__,
        )
        if not run:
            log_ai_diagnostic(
                "policy.error",
                model=model,
                messages=messages,
                exception=exc,
                duration_ms=round((time.monotonic() - started_at) * 1000),
            )
        classified = classify_ai_error(exc)
        message = classified.message
        if run and classified.provider_text:
            # Не записывать в результат задания фрагменты запроса из ответа сервиса.
            message = message.removesuffix(
                f" Ответ Polza.ai: {classified.provider_text}"
            )
        raise PolicyRecognitionError(
            message,
            code=classified.code,
            retryable=classified.retryable,
            status_code=classified.status_code,
            cause=classified.cause,
            provider_text="" if run else classified.provider_text,
        ) from exc


def _validated_policy_draft(data: dict, source_text: str) -> dict | None:
    """Допускать к ручной сверке только пригодные для формы данные."""
    try:
        _validate_policy_payload(data)
        policy = data["policy"]
        start = datetime.fromisoformat(policy["start_date"])
        end = datetime.fromisoformat(policy["end_date"])
        if end < start or not policy["policy_number"].strip():
            return None
        for payment in data["payments"]:
            datetime.fromisoformat(payment["payment_date"])
            datetime.fromisoformat(payment["actual_payment_date"])
            # Нормализация некорректной или пропущенной суммы возвращает "0".
            if not 0 < Decimal(payment["amount"]) < 10**10:
                return None
    except (ValidationError, PolicyRecognitionError, ValueError, InvalidOperation):
        return None
    return _reconcile_policy_vin(deepcopy(data), source_text)


def _restore_policy(
    answer: str,
    source_text: str,
    run: PolicyRecognitionRun,
    *,
    original: dict | None = None,
) -> dict:
    """Accept only a complete response. Never concatenate it with partial deltas."""
    try:
        content = answer.strip().lstrip("\ufeff")
        fenced = CODE_FENCE_RE.fullmatch(content)
        raw = json.loads(fenced.group(1) if fenced else content)
        if not isinstance(raw, dict):
            raise ValueError
        data = _normalize_policy_payload(raw)
        if original is not None:
            data = _preserve_source_supported_values(original, data, source_text)
        if _collect_formal_issues(data):
            raise ValueError
        checked = _validated_policy_draft(data, source_text)
        if checked is None:
            raise ValueError
    except (
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
        ValidationError,
        ArithmeticError,
        RecursionError,
    ) as exc:
        raise PolicyRecognitionError(
            "Ответ из журнала Polza.ai не прошёл проверку данных полиса.",
            code="ai_invalid_response",
        ) from exc
    run.emit("recovered", text=answer, stage=run.recovery.recovered_stage)
    run.emit(
        "processing",
        message="Ответ восстановлен из журнала Polza.ai. Данные полиса проверены.",
    )
    return checked


def recognize_policy_interactive(
    text: str,
    *,
    messages: List[dict] | None = None,
    extra_companies: List[CatalogEntry] | None = None,
    extra_types: List[CatalogEntry] | None = None,
    extra_banks: List[CatalogEntry] | None = None,
    progress_cb: Callable[[str, str], None] | None = None,
    cancel_cb: Callable[[], bool] | None = None,
    use_policy_model: bool = True,
    run: PolicyRecognitionRun | None = None,
) -> Tuple[dict, str, List[dict]]:
    """Распознать полис и вернуть JSON, транскрипт и сообщения."""

    def _check_cancel() -> None:
        if cancel_cb and cancel_cb():
            logger.info("Cancelling policy recognition")
            raise InterruptedError("Распознавание полиса отменено")

    if not messages:
        messages = [
            {
                "role": "system",
                "content": _build_prompt(
                    extra_companies,
                    extra_types,
                    extra_banks,
                    mode="extract",
                ),
            },
            {"role": "user", "content": text},
        ]
    _check_cancel()
    if progress_cb:
        for message in messages:
            _check_cancel()
            content = _progress_content(message["content"])
            if content:
                progress_cb(message["role"], content)

    snapshot_saved = False

    def snapshot(candidate: str) -> None:
        nonlocal snapshot_saved
        if not run or snapshot_saved:
            return
        # Never repair partial JSON. The closing brace may arrive before the
        # provider sends the final event or closes the HTTP connection.
        try:
            raw = json.loads(_extract_json_from_answer(candidate))
            if not isinstance(raw, dict):
                return
            data = _normalize_policy_payload(raw)
            if _collect_formal_issues(data):
                return
            draft = _validated_policy_draft(data, text)
        except (ValueError, TypeError, KeyError, AttributeError):
            return
        if draft is not None:
            run.on_draft(draft)
            snapshot_saved = True
            run.emit(
                "processing",
                message="Черновик прошёл проверку структуры, дат, сумм и VIN и сохранён.",
            )

    attempts = 1 if run else MAX_ATTEMPTS
    for attempt in range(attempts):
        _check_cancel()
        if run and run.on_stage:
            run.on_stage("extracting")
        answer = _chat(
            messages,
            progress_cb=progress_cb,
            cancel_cb=cancel_cb,
            policy_model=use_policy_model,
            use_tools=False,
            run=replace(run, on_candidate=snapshot) if run else None,
        )
        messages.append({"role": "assistant", "content": answer})
        if run and run.recovery and run.recovery.recovered_stage == "extracting":
            data = _restore_policy(answer, text, run)
            # A recovered extraction must never trigger another paid call.
            run.on_draft(data)
            run.emit(
                "processing",
                message="Самопроверка пропущена. Сверьте черновик с оригиналом вручную.",
            )
            return data, _log_conversation("text", messages), messages
        if run:
            run.emit("processing", message="Разбор JSON и нормализация данных полиса.")
        try:
            draft_data = _parse_policy_answer(answer, validate_payload=False)
        except json.JSONDecodeError as exc:
            if attempt == attempts - 1:
                transcript = _log_conversation("text", messages)
                raise PolicyRecognitionError(
                    f"Не удалось разобрать JSON: {exc}", transcript
                )
            if progress_cb:
                progress_cb("user", REMINDER)
            messages.append({"role": "user", "content": REMINDER})
            continue

        formal_issues = _collect_formal_issues(draft_data)
        if run:
            if formal_issues:
                run.emit(
                    "warning",
                    message="Замечания перед самопроверкой.",
                    issues=formal_issues,
                )
            else:
                snapshot(answer)
        verify_message = _build_verification_message(text, draft_data, formal_issues)
        verification_images = _verification_visual_content(messages)
        verify_messages = [
            {
                "role": "system",
                "content": _build_prompt(
                    extra_companies,
                    extra_types,
                    extra_banks,
                    mode="verify",
                ),
            },
            {
                "role": "user",
                "content": (
                    [
                        {"type": "text", "text": verify_message},
                        *verification_images,
                    ]
                    if verification_images
                    else verify_message
                ),
            },
        ]
        if progress_cb:
            progress_cb("user", verify_message)
        _check_cancel()
        if run and run.on_stage:
            run.on_stage("verifying")
        verify_answer = _chat(
            verify_messages,
            progress_cb=progress_cb,
            cancel_cb=cancel_cb,
            policy_model=use_policy_model,
            use_tools=False,
            run=run,
        )
        if run:
            run.emit(
                "processing",
                message="Проверка JSON, сверка данных полиса и VIN с исходным документом.",
            )
        messages.extend(verify_messages)
        messages.append({"role": "assistant", "content": verify_answer})
        if run and run.recovery and run.recovery.recovered_stage == "verifying":
            data = _restore_policy(
                verify_answer,
                text,
                run,
                original=draft_data if not verification_images else None,
            )
            return data, _log_conversation("text", messages), messages

        try:
            data = _parse_policy_answer(verify_answer, validate_payload=False)
            if (
                not verification_images
                and isinstance(draft_data, dict)
                and isinstance(data, dict)
            ):
                data = _preserve_source_supported_values(draft_data, data, text)
            data = _reconcile_policy_vin(data, text)
            _validate_policy_payload(data)
        except json.JSONDecodeError as exc:
            if attempt == attempts - 1:
                transcript = _log_conversation("text", messages)
                raise PolicyRecognitionError(
                    f"Не удалось разобрать JSON самопроверки: {exc}",
                    transcript,
                    code="ai_invalid_response",
                )
            if progress_cb:
                progress_cb("user", REMINDER)
            messages.append({"role": "user", "content": REMINDER})
            continue
        except ValidationError as exc:
            if attempt == attempts - 1:
                transcript = _log_conversation("text", messages)
                if run:
                    raise PolicyRecognitionError(
                        "Ответ после самопроверки не соответствует схеме полиса.",
                        code="ai_invalid_response",
                    ) from exc
                raise PolicyRecognitionError(
                    f"Ошибка валидации схемы после самопроверки: {exc}", transcript
                )
            reminder_message = _build_retry_message_for_validation(exc)
            if progress_cb:
                progress_cb("user", reminder_message)
            messages.append({"role": "user", "content": reminder_message})
            continue
        _check_cancel()
        transcript = _log_conversation("text", messages)
        return data, transcript, messages

    raise PolicyRecognitionError("Не удалось получить валидный JSON", "")


def recognize_policy_from_text(
    text: str,
    *,
    extra_companies: List[CatalogEntry] | None = None,
    extra_types: List[CatalogEntry] | None = None,
    extra_banks: List[CatalogEntry] | None = None,
    use_policy_model: bool = True,
    run: PolicyRecognitionRun | None = None,
) -> Tuple[dict, str]:
    """Распознать полис по тексту."""

    data, transcript, _ = recognize_policy_interactive(
        text,
        extra_companies=extra_companies,
        extra_types=extra_types,
        extra_banks=extra_banks,
        use_policy_model=use_policy_model,
        run=run,
    )
    return data, transcript


def recognize_policy_from_pdf_images(
    files: list[dict[str, object]],
    *,
    extra_companies: List[CatalogEntry] | None = None,
    extra_types: List[CatalogEntry] | None = None,
    extra_banks: List[CatalogEntry] | None = None,
    run: PolicyRecognitionRun | None = None,
) -> Tuple[dict, str]:
    """Распознать полис по тексту и визуальным входам в одном запросе."""

    if run is None:
        log_ai_diagnostic("policy.vision_input", files=files)

    messages, source_text = _build_vision_messages(
        files,
        extra_companies=extra_companies,
        extra_types=extra_types,
        extra_banks=extra_banks,
    )
    data, transcript, _ = recognize_policy_interactive(
        source_text,
        messages=messages,
        extra_companies=extra_companies,
        extra_types=extra_types,
        extra_banks=extra_banks,
        run=run,
    )
    return data, f"[vision fallback]\n{transcript}"


def recognize_policy_from_bytes(
    content: bytes,
    *,
    filename: str,
    extra_companies: List[CatalogEntry] | None = None,
    extra_types: List[CatalogEntry] | None = None,
    extra_banks: List[CatalogEntry] | None = None,
) -> Tuple[dict, str]:
    """Распознать полис по содержимому файла."""

    log_ai_diagnostic("policy.source_file", filename=filename, content=content)

    if is_image_filename(filename) and not is_policy_image_filename(filename):
        raise PolicyRecognitionError(
            "Неподдерживаемый формат изображения для распознавания полиса: "
            f"{filename}. Поддерживаются JPG, JPEG и PNG."
        )

    if is_policy_image_filename(filename):
        if not policy_vision_fallback_enabled():
            raise PolicyRecognitionError(
                "Vision-распознавание полисов отключено в настройках."
            )
        return recognize_policy_from_pdf_images(
            [{"name": filename, "content": content, "text": ""}],
            extra_companies=extra_companies,
            extra_types=extra_types,
            extra_banks=extra_banks,
        )

    text = ""
    text_error: PolicyRecognitionError | None = None

    try:
        text = extract_text_from_bytes(content, filename)
    except PolicyRecognitionError as exc:
        text_error = exc
    log_ai_diagnostic(
        "policy.text_extraction",
        filename=filename,
        text=text,
        error=text_error,
        text_is_poor=is_extracted_policy_text_poor(text),
    )

    can_use_vision = (
        policy_vision_fallback_enabled()
        and is_pdf_filename(filename)
        and isinstance(content, bytes)
    )

    if text_error is None and not is_extracted_policy_text_poor(text):
        data, transcript = recognize_policy_from_text(
            text,
            extra_companies=extra_companies,
            extra_types=extra_types,
            extra_banks=extra_banks,
        )
        if is_pdf_filename(filename) and is_policy_recognition_result_poor(data):
            raise PolicyRecognitionError(
                "Недостаточно данных для распознавания полиса в текстовом PDF."
            )
        return data, transcript

    if can_use_vision:
        try:
            return recognize_policy_from_pdf_images(
                [{"name": filename, "content": content, "text": text}],
                extra_companies=extra_companies,
                extra_types=extra_types,
                extra_banks=extra_banks,
            )
        except PolicyRecognitionError as vision_exc:
            if text_error is not None:
                raise PolicyRecognitionError(
                    f"{text_error}; vision fallback: {vision_exc}",
                    f"{text_error.transcript}\n\n{vision_exc.transcript}".strip(),
                ) from vision_exc
            raise

    if text_error is not None:
        raise text_error

    return recognize_policy_from_text(
        text,
        extra_companies=extra_companies,
        extra_types=extra_types,
        extra_banks=extra_banks,
    )
