from uuid import uuid4

from apps.common.models import SoftDeleteModel
from django.conf import settings
from django.db import models


def document_upload_path(instance, filename):
    return f"documents/{instance.deal_id}/{filename}"


def knowledge_document_upload_path(instance, filename):
    return f"knowledge_documents/{uuid4()}_{filename}"


class DocumentStatus(models.TextChoices):
    DRAFT = "draft", "Черновик"
    PENDING = "pending", "Ожидание"
    COMPLETED = "completed", "Завершено"
    ERROR = "error", "Ошибка"


class Document(SoftDeleteModel):
    """Документ, связанный со сделкой"""

    title = models.CharField(max_length=255, help_text="Название документа")
    file = models.FileField(upload_to=document_upload_path, help_text="Файл")
    file_size = models.PositiveIntegerField(
        default=0, help_text="Размер файла в байтах"
    )
    mime_type = models.CharField(max_length=120, blank=True, help_text="MIME тип")

    # Связь на сделку
    deal = models.ForeignKey(
        "deals.Deal",
        related_name="documents",
        on_delete=models.CASCADE,
        help_text="Сделка",
        null=True,
        blank=True,
    )

    # Владелец
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        related_name="documents",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        help_text="Владелец документа",
    )

    # Классификация
    doc_type = models.CharField(max_length=120, blank=True, help_text="Тип документа")
    status = models.CharField(
        max_length=50,
        choices=DocumentStatus.choices,
        default=DocumentStatus.DRAFT,
        help_text="Статус",
    )
    checksum = models.CharField(
        max_length=128, blank=True, help_text="Контрольная сумма"
    )

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Документ"
        verbose_name_plural = "Документы"

    def save(self, *args, **kwargs):
        if self.file and not self.file_size:
            self.file_size = self.file.size
        super().save(*args, **kwargs)

    def __str__(self) -> str:
        return self.title


class OpenNotebookSession(SoftDeleteModel):
    """Сохраненная сессия чата Open Notebook по блокноту."""

    notebook_id = models.CharField(
        max_length=128,
        unique=True,
        help_text="ID блокнота в Open Notebook",
    )
    chat_session_id = models.CharField(
        max_length=128,
        help_text="ID сессии чата в Open Notebook",
    )

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Сессия чата Open Notebook"
        verbose_name_plural = "Сессии чата Open Notebook"

    def __str__(self) -> str:
        return self.notebook_id


class ExternalJob(SoftDeleteModel):
    """DB-backed задание для долгих обращений к внешним сервисам."""

    class Kind(models.TextChoices):
        OPEN_NOTEBOOK_ASK = "open_notebook_ask", "Вопрос Open Notebook"
        DEAL_DRIVE_LIST = "deal_drive_list", "Список файлов сделки в Drive"
        POLICY_RECOGNITION = "policy_recognition", "Распознавание полиса"
        FINANCE_STATEMENT_EXPORT = "finance_statement_export", "Экспорт ведомости"
        FINANCIAL_RECORDS_EXPORT = (
            "financial_records_export",
            "Экспорт финансовых записей",
        )

    class Status(models.TextChoices):
        QUEUED = "queued", "В очереди"
        RUNNING = "running", "Выполняется"
        SUCCEEDED = "succeeded", "Завершено"
        FAILED = "failed", "Ошибка"

    kind = models.CharField(max_length=64, choices=Kind.choices)
    status = models.CharField(
        max_length=16,
        choices=Status.choices,
        default=Status.QUEUED,
        db_index=True,
    )
    payload = models.JSONField(default=dict)
    result = models.JSONField(null=True, blank=True)
    error = models.TextField(blank=True)
    attempts = models.PositiveSmallIntegerField(default=0)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="external_jobs",
    )
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["status", "created_at"])]

    def __str__(self) -> str:
        return f"{self.kind}:{self.id} ({self.status})"


class PolicyRecognitionEvent(models.Model):
    """Временная запись журнала. После истечения срока хранения удаляется физически."""

    job = models.ForeignKey(
        ExternalJob,
        on_delete=models.CASCADE,
        related_name="recognition_events",
        db_index=False,
    )
    created_at = models.DateTimeField(auto_now_add=True)
    kind = models.CharField(max_length=64)
    data = models.JSONField()

    class Meta:
        indexes = [models.Index(fields=["job", "id"])]
