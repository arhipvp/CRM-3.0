# Backend (Django + DRF)

## Обзор
Backend — это одиночный Django-проект, распределённый по приложениям: каждый домен (`clients`, `deals`, `tasks`, `notes`, `finances`, `documents`, `chat`, `policies`, `notifications`, `users`) реализует модели, сериализаторы, permissions, ViewSet и роутер. Общие компоненты собираются в `apps/common`, а `config/` управляет настройками и маршрутизацией.

### Важные контракты API
- `GET /api/v1/deals/` и `GET /api/v1/deals/{id}/` по умолчанию возвращают только поля сделки. Вложенные `quotes`, `documents` и `policies` запрашиваются явно: `?embed=quotes,documents,policies`.
- `GET /api/v1/users/` и `GET /api/v1/audit_logs/` всегда используют ответ пагинации DRF: `{ count, next, previous, results }`; поддерживаются `page` и ограниченный `page_size` (не более 200).
- `GET /api/v1/codex/deals/{id}/passport/` принимает только действующий ключ чтения `crm3_...` и возвращает несохранённый снимок сделки для страхового расчёта: сделку, клиента, все связанные полисы, расчёты, заметки и каталог документов. При сбое Drive остальные данные остаются доступны с предупреждением; ответ больше 5 МиБ получает `413`.
- `POST /api/v1/codex/write/deals/{id}/notes/` создаёт заметку из `{ "body": "..." }`, а `POST /api/v1/codex/write/deals/{id}/offers/` атомарно сохраняет предложения и итоговую заметку. Оба метода принимают только отдельный ключ записи `crm3w_...` в `Authorization: Bearer` и заголовок `Idempotency-Key` с UUID; повтор того же запроса возвращает прежние ID, а повтор с другим содержимым — `409`. Ключ чтения `crm3_...` не принимает эти методы. Ответ содержит `note_id`, `quote_ids`, `replayed`.
- Для предложений передаются `platform`, `calculation_url` (HTTPS), `period_start`, `period_end`, `note` и массив `offers` (1–30): `insurance_company`, `insurance_type`, `premium`, `sum_insured`, `status` (`preliminary` или `refined`). Для ОСАГО необязательный `kbm_117: true` добавляет в комментарий расчёта строку «ВНИМАНИЕ: У ОДНОГО ИЗ ВОДИТЕЛЕЙ КБМ 1,17»; для других видов `true` отклоняется. Для КАСКО в каждом предложении обязательны `official_dealer` (логическое значение) и `deductible` (неотрицательная сумма, включая `0.00`); для других видов они необязательны. Сумма премии положительная; страховая сумма положительная либо `null` только для ОСАГО. Несуществующие наименования страховой компании и вида страхования добавляются в справочники. Заметка получает имя автора `Codex`; у расчёта `seller` остаётся пустым, а комментарий содержит «Создано: Codex» вместе с источником и статусом. Повтор старого запроса КАСКО без новых полей по прежнему ключу идемпотентности возвращает сохранённые ID.

### Приложения и их назначение
- `clients`: `Client` содержит имя, телефон, email, дату рождения, заметки и связку с менеджером; служит источником для сделок и полисов.
- `deals`: `Deal`, `Quote`, `InsuranceCompany`, `InsuranceType`, `SalesChannel` и связанные сущности описывают весь цикл сделки — статусы, стадии, менеджеры, ожидаемые даты и Google Drive-метки.
- `policies`: `Policy` хранит номер, страхователя (`client`), тип, компанию, канал продаж, даты и автомобильные данные; гарантирует уникальность номера. Полис можно удалить только если у него нет оплаченных платежей (`actual_date`) и оплаченных финансовых записей; неоплаченные связанные сущности удаляются вместе с полисом. Поле `insured_client` сохранено только для обратной совместимости и считается legacy.
- `finances`: `Payment` ссылается на `Policy` и `Deal`, содержит сумму и даты, а `FinancialRecord` логирует доход/расход; удаление запрещено после оплаты. Ведомость (Statement) считается выплаченной по факту наличия `paid_at` (поле `status` не используется в бизнес-логике, оставлено для совместимости).
  Названия активных ведомостей уникальны глобально без учёта регистра и лишних пробелов; новая Drive-папка ведомости создаётся отдельно и не переиспользуется по совпадению названия.
  Для массового изменения сумм записей черновика ведомости используется `POST /api/v1/finance_statements/{id}/apply-amount/`. Режим `rub` задаёт одинаковую абсолютную сумму для каждой записи. Режим `percent` в доходной ведомости рассчитывает процент от текущей суммы каждой записи, а в расходной использует абсолютное сальдо платежа и пропускает записи с нулевым сальдо. Результат округляется до копеек.
  Для списка `GET /api/v1/financial_records/?statement={id}` параметр `page_size` позволяет запросить до 200 записей за страницу.
  Для быстрого редактирования состава используются `POST /api/v1/finance_statements/{id}/attach-records/` и `remove-records/` с непустым массивом `record_ids`. Операции атомарно блокируют ведомость и записи, возвращают обновлённую сводку ведомости (`records_count`, `total_amount`) и фактически добавленные или удалённые идентификаторы. Список `GET /api/v1/financial_records/?statement={id}` постраничный: в строках сохраняет сальдо, а в `payment_summaries` возвращает проведённые операции каждого платежа, из которых оно складывается.
  `GET /api/v1/financial_records/` поддерживает фильтры `sales_channel`, `payment_scheduled_date_from`, `payment_scheduled_date_to`, сортировку по `payment_scheduled_date` и поиск. Параметр `search_exclude=true` исключает записи, содержащие строку из `search` (например, `search=черновик&search_exclude=true`). `GET /api/v1/financial_records/export-xlsx/` выгружает XLSX с теми же фильтрами списка.
- `tasks`: `Task` отслеживает статусы (todo, in_progress, done и др.), приоритеты, ответственных и чек-листы, связанные со сделками. `GET /api/v1/tasks/` поддерживает `active_only=true`, размер страницы до 500 записей и компактный list-ответ с `checklist_count`; полный чек-лист включается параметром `include_checklist=true`.
- `documents`: `Document` хранит файлы и метаданные, а Open Notebook используется как отдельный источник для библиотечных блокнотов и ответов.
- `ai_assistant`: общая страховая библиотека, личные чаты и постоянные задания ответов. Файлы сохраняются в CRM `media`, фрагменты и состояния — в PostgreSQL, векторы — в закрытом Qdrant. Ответы генерирует Polza в отдельном worker; локальный Codex для production не используется.
- `notes`, `chat`, `notifications`: коммуникация и логирование событий в контексте сделки (заметки, чаты, уведомления и отметки прочтения).
- `users`: роли (`Role`), права (`Permission`), связи (`UserRole`, `RolePermission`) и `AuditLog` фиксируют управление доступом.

### Модель данных
- `Client ⇄ Deal`: сделки привязаны к клиентам, а в `Policy`/`Note`/`Payment`/`ChatMessage` денормализуются данные клиента.
- `Deal` агрегирует `Quote`, `Task`, `Document`, `Policy`, `Payment`, `Note`, `ChatMessage`; статусы и задачи управляют жизненным циклом.
- `Policy` имеет индексы по номеру, сделке, страховой и клиентам, автоматически заполняет `client` по `deal`.
- Семантика клиентов: клиент в сделке (`Deal.client`) — контактное лицо сделки; клиент в полисе (`Policy.client`) — страхователь. Они могут не совпадать. Поле `Policy.insured_client` не используется в новой логике и оставлено как legacy для совместимости.
- `Payment` иногда включает `deal` как денормализованное поле, перед связью `financial_records` контролирует удаление.
- `Document` хранит файл, тип, чек-сумму и статус (draft/pending/completed/error); библиотечные материалы и ответы ведутся в Open Notebook.
- `Task`, `Notification`, `Note` обеспечивают поддержку напоминаний и коммуникаций; `AuditLog` хранит историю ролей и объектов.

### Автор действий в журнале

При создании `AuditLog` сохраняются исполнитель (`actor`), его полное имя (`actor_name`) и логин (`actor_username`) на момент действия. Приоритет: явно заданный исполнитель, пользователь внутреннего контекста MCP, затем аутентифицированный пользователь HTTP-запроса. Владелец сделки и автор заметки не подставляются вместо исполнителя изменения. Контекст запроса очищается после ответа и при ошибках; фоновым операциям инициатора нужно передавать явно через `apps.common.audit.audit_context(user)` или `actor`. MCP сохраняет отметку `[ChatGPT]`.

Снимки имени и логина не обновляются при последующих изменениях пользователя и сохраняются после его удаления. `GET /api/v1/audit_logs/` возвращает доступные только для чтения `actor_name` и `actor_username`; история сделки `GET /api/v1/deals/{id}/history/` — `user_display_name`, `user_username` и прежнее поле `user`. Журнал показывает имя и логин, а при отсутствии обоих — «Автор не указан»; такая запись не обязательно означает системное действие.

Перед запуском новой версии выполните `python manage.py migrate`: миграции добавляют снимки и заполняют старые записи текущими именами связанных пользователей. Их имена на момент старого действия восстановить нельзя. Записи без исполнителя остаются без него. Для незаполненных старых снимков API использует текущие данные связанного пользователя. Новые виды событий не добавляются; операции `bulk_create`/`QuerySet.update`, обходящие обычное сохранение и сигналы, автоматически не журналируются.

## Основные блоки
### config/
- `settings.py` содержит базовую конфигурацию + разделение через `django-environ`/переменные окружения.
- `api_router.py` собирает роутеры из доменных приложений и регистрирует версии API.
- `urls.py` подключает `api_router`, админку, health-check и механизмы статики/медиа.
- `asgi.py`/`wsgi.py` используются для запуска uvicorn/gunicorn в контейнерах.
- `admin.py` подключает административные модели.

### apps/
- Каждое доменное приложение контролирует свою модельную часть, сериализаторы, permissions и ViewSet (например, `clients/views.py`, `deals/serializers.py`).
- `apps/common/` собирает перегруппированные миксины, фильтры, custom permissions и подписчики сигналов (включая менеджеры для уведомлений или связей с Google Drive).
- Маршруты (`routers.py`/`urls.py` внутри приложения) импортируются через `api_router`.

### tests/
- Используются DRF APIClient, фикстуры `tests/conftest.py` и примеры: `test_admin.py`, `test_permissions.py`, `test_signals.py`, `test_deal_history.py`, `test_encoding.py`.
- Цель — проверка API, сериализации, permissions и side effects (например, сигналы и интеграция с `clients`).

### Скрипты и утилиты
- `manage.py` управляет миграциями (`makemigrations`, `migrate`), shell, `loaddata`, `test`, `check --deploy`.
- Google Drive/OpenAI-интеграции подключаются через env. Для Google Drive поддерживается только OAuth-конфигурация через `GOOGLE_DRIVE_OAUTH_*` и folder id-переменные.
- `entrypoint.sh` (в Docker) применяет миграции и запускает сервер (gunicorn/uvicorn).

### Страховой ИИ: задания и workers

`POST /api/v1/ai/conversations/{id}/messages/` с `content` и уникальным для попытки `client_request_id` атомарно сохраняет вопрос, пустой ответ и задание; возвращает `202` и ID задания. Повтор той же отправки возвращает прежнее задание без нового платного обращения. `GET .../messages/` показывает сохранённый текст, цитаты, стоимость и этап (`queued`, `searching`, `generating`, `completed`, `failed`, `stopped`, `interrupted`). Интерфейс опрашивает его примерно раз в две секунды и восстанавливает после закрытия вкладки. В одной беседе разрешено только одно активное задание, но другие беседы могут обрабатываться параллельно. Остановить ответ может только владелец. Если worker аварийно завершился после начала работы, ответ и накопленный текст остаются, задание помечается как прерванное, автоматического повторного платного вызова нет. Очередные задания продолжаются после перезапуска.

Production Compose запускает отдельные `python manage.py run_ai_answer_worker` и `python manage.py run_ai_index_worker`; второй не блокирует ответы при обработке больших файлов. Ответный worker по умолчанию обрабатывает до двух разных чатов параллельно (`AI_ANSWER_CONCURRENCY=2`). Для обоих нужны PostgreSQL, `AI_API_KEY`, `AI_BASE_URL`, `AI_ASSISTANT_QDRANT_URL` и одна новая коллекция `AI_ASSISTANT_QDRANT_COLLECTION=crm_insurance_documents_v2`. Модель чата по умолчанию — `AI_ASSISTANT_CHAT_MODEL` (или `AI_MODEL`), эмбеддинги — `AI_ASSISTANT_EMBEDDING_MODEL`. Векторы индексируются через Polza, точные формулировки и номера пунктов ищутся в PostgreSQL. Миграции Django создаются и применяются обычным `manage.py migrate` до старта workers. Прежние локальные документы и чаты не мигрируют; старые volumes сохраняются для отката.

## Запуск и окружение
```bash
cd backend
python -m venv .venv && .venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env    # заполнить секреты и базу
python manage.py migrate
python manage.py runserver
```
- Для env: `DJANGO_SECRET_KEY`, `DEBUG`, `DJANGO_DB_*`, JWT-параметры, CORS, `GOOGLE_DRIVE_*` (OAuth client id/secret, refresh token или token file, folder ids), `AI_*`.
- Для локального prod-like docker-контура используйте шаблон `backend/.env.example` и общий runbook: [../docs/local-prod-like-stack.md](../docs/local-prod-like-stack.md).
- Для распознавания полисов из Word: `.docx` поддерживается через Python-библиотеку, а для `.doc` нужен установленный LibreOffice/headless converter (`soffice`). В Docker-образ backend он устанавливается автоматически.
- Распознавание полисов через Polza.ai (OpenAI-совместимый API) выполняется в два AI-прохода: первичное извлечение JSON и самопроверка результата по исходному тексту/визуальным входам с формальными замечаниями CRM. Оба прохода запрашивают обычный JSON без принудительного вызова инструмента; схема результата передаётся в промпте первичного извлечения и проверяется CRM. Подключение задают `AI_API_KEY`, `AI_BASE_URL=https://polza.ai/api/v1` и `AI_MODEL=google/gemini-2.5-flash-lite`; для полисов по умолчанию используется более дорогая `POLICY_RECOGNITION_MODEL=google/gemini-2.5-pro`. Явное значение этой переменной в production env имеет приоритет над Compose и должно быть обновлено при переходе на новую модель. Промпт не содержит примерных дат и сумм; при текстовом распознавании самопроверка не заменяет дату действия или сумму платежа, подтверждённую исходным текстом, на неподтверждённое значение. PDF с пригодным текстовым слоем, включая таблицы, передаётся ИИ как текст даже вместе с изображениями; PDF без пригодного текста и изображения JPG/JPEG/PNG передаются через Vision ИИ. Управление Vision: `POLICY_RECOGNITION_VISION_FALLBACK_ENABLED`, `POLICY_RECOGNITION_PDF_RENDER_DPI`, `POLICY_RECOGNITION_MAX_VISION_PAGES`, `POLICY_RECOGNITION_MAX_IMAGE_DIMENSION`; лимит визуальных входов резервирует место для каждого изображения и сканированного PDF, при превышении возвращает ошибку; размер фото по умолчанию — 2048 px по большей стороне. Перед финальной валидацией CRM собирает VIN из текста и из табличных ячеек; единственный подтверждённый VIN заменяет значение AI, а некорректный VIN очищается без повторных AI-запросов. Для Vision без текстового слоя корректный 17-символьный VIN AI сохраняется. <!-- pragma: allowlist secret -->
- Полный диагностический журнал AI включается только через `AI_DIAGNOSTICS_ENABLED=true`. Он хранит PDF/изображения, prompt, ответы и персональные данные в `/var/lib/crm3/ai-diagnostics` с правами `0700/0600` и ежедневной ротацией `AI_DIAGNOSTICS_RETENTION_DAYS` (в production — 7 дней). Этот каталог не должен попадать в бэкапы; ключи API, Authorization и токены в журнал не записываются.
- Ошибки AI-распознавания возвращают код, понятное сообщение и признак возможности повтора. При `ai_insufficient_funds` пополните баланс Polza.ai; при `ai_timeout`, `ai_rate_limited` или `ai_provider_unavailable` повторите операцию позже; при `ai_authentication_failed` проверьте production-настройку `AI_API_KEY`. Сообщение Polza.ai показывается пользователю в очищенном и ограниченном виде, а техническая причина записывается в логи без ключа, prompt и содержимого документа.
- В промпт передаются названия и описания `InsuranceCompany`/`InsuranceType`; для точного выбора типов страхования поддерживайте заполненным `InsuranceType.description`. В Django admin для видов страхования есть фильтр пустых описаний и action `Заполнить стандартные AI-описания` для базовых категорий ОСАГО, КАСКО, ДГО/ДСАГО, GAP и авто-прочее.
- Для `InsuranceCompany` в Django admin можно загрузить необязательный логотип PNG, WebP или SVG до 2 МБ. API каталога возвращает его как `logo_url`, а API полисов и расчётов — как `insurance_company_logo_url`; dashboard передаёт URL в строках финансовой матрицы. Отсутствие файла не влияет на работу полисов или расчётов.
- Когда Музыченко указан как агент или представитель страховщика, стандартный промпт выбирает `Гриша. Ресо` для РЕСО-Гарантии, `Гриша. Сбер` для СберСтрахования и `Гриша. Ренессанс` для Ренессанс страхования, в том числе при названии страховщика ПАО «Группа Ренессанс Страхование». Регистр фамилии и инициалы не влияют на выбор. Если Музыченко указан только как клиент или полис выдан другим страховщиком, действуют остальные правила выбора канала, включая правила для Перебоевой и Лежнева. Упоминание Сбера в роли банка не подтверждает страховщика СберСтрахование. Эти правила действуют при извлечении и самопроверке текста и сканов. Активные каналы с точными названиями должны существовать в справочнике CRM. Если в рабочей среде задан непустой `AI_POLICY_PROMPT`, обновите правила и в нём при выпуске, поскольку он заменяет стандартный промпт.
- Перед релизом обязательно `python manage.py check --deploy`.
- `manage.py test` автоматически переключает backend на `config.test_settings`, чтобы локальные тесты не зависели от случайной Postgres-конфигурации.

## Авторизация (важно)
- Endpoints Open Notebook (knowledge) и `POST /api/v1/documents/recognize/` требуют JWT.
- `GET /api/v1/finances/summary/` требует JWT.

## Проверки и форматирование
- `isort .` (конфиг в `.isort.cfg`) и `black .` (через `pyproject.toml`) применяются к Python-коду; миграции исключены в black.
- `python manage.py test` или `pytest` (есть `pytest.ini`) запускает тесты через `config.test_settings`.
- По умолчанию test profile использует SQLite. Если нужен PostgreSQL-контур, задайте `CRM_TEST_USE_POSTGRES=true` и передайте `DJANGO_DB_*`.

## Runbook: миграция `policies.0015`
Цель миграции `0015_sync_client_from_insured_legacy`: выровнять исторические данные и перенести страхователя из legacy-поля `insured_client` в `client` там, где значения различаются.

Миграция запускается автоматически в deploy-пайплайне, так как backend стартует с `RUN_MIGRATIONS=true`.

### Pre-check (до deploy)
```sql
SELECT
  COUNT(*) AS total_policies,
  COUNT(*) FILTER (WHERE client_id IS NULL) AS client_null,
  COUNT(*) FILTER (WHERE insured_client_id IS NULL) AS insured_null,
  COUNT(*) FILTER (
    WHERE client_id IS NOT NULL
      AND insured_client_id IS NOT NULL
      AND client_id != insured_client_id
  ) AS conflicts
FROM policies_policy;
```

### Post-check (после deploy)
```sql
SELECT
  COUNT(*) FILTER (
    WHERE client_id IS NOT NULL
      AND insured_client_id IS NOT NULL
      AND client_id != insured_client_id
  ) AS conflicts_after
FROM policies_policy;
```

Ожидаемое значение: `conflicts_after = 0`.

### Дополнительно
- Убедиться, что backend-контейнер применил миграции (`python manage.py showmigrations policies`).
- Проверить выборочно 5-10 полисов в UI/API: страхователь отображается через `client`.
- Поле `insured_client` остаётся в схеме как legacy для обратной совместимости до отдельного этапа удаления.

## Docker и интеграция
- `backend/Dockerfile` создаёт образ на Python 3.12, копирует зависимости и код.
- В `docker-compose.yml` сервис монтирует `backend/.env`, `backend_static`, bind-монт локального `Media` и `runtime-secrets` для shared secret files вроде OAuth refresh token file.
- `entrypoint.sh` запускается в контейнере, применяя миграции и стартуя gunicorn с настройками `WORKERS` и `TIMEOUT`.
- Для синхронного распознавания документов production timeout Gunicorn задаётся переменной `GUNICORN_TIMEOUT` (по умолчанию 300 секунд). Общий бюджет распознавания сделки задаётся `CALCULATION_RECOGNITION_BUDGET_SECONDS` (по умолчанию 240 секунд).
- Для сканированных PDF-страниц Vision использует Tesseract OSD для коррекции уверенно определённого поворота, затем ограничивает размер по `POLICY_RECOGNITION_MAX_IMAGE_DIMENSION` (по умолчанию 2048 px). Nginx ожидает API-ответ до 300 секунд, что согласовано с Gunicorn.

### Фоновые обращения к внешним сервисам

- `POST /api/v1/knowledge/ask/` создаёт DB-backed задание и отвечает `202`; прежний синхронный контракт доступен через `?sync=1`.
- `GET /api/v1/deals/{id}/drive-files/?async=1` ставит чтение списка Drive в очередь. Без `async=1` сохранён прежний синхронный ответ.
- Результат опрашивается через `GET /api/v1/external-jobs/{job_id}/`. Для обычных заданий доступ есть у автора и администратора. Задание распознавания полиса доступно только создавшему его пользователю с действующим правом изменения сделки.
- Worker запускается командой `python manage.py run_external_job_worker` (или сервисом `external_job_worker` в compose). Для диагностического одиночного запуска используйте `--once`.
- `EXTERNAL_JOB_MAX_ATTEMPTS`, `EXTERNAL_JOB_STALE_SECONDS` и `EXTERNAL_JOB_POLL_SECONDS` управляют повторными попытками, возвратом зависшего задания в очередь и интервалом опроса БД.

#### Полисы

После `python manage.py migrate` запустите отдельный сервис `policy_recognition_worker`. Вне Compose используйте команду из таблицы ниже, с теми же настройками БД, Drive и ИИ, что у backend. Для обработки не более одного задания добавьте `--once`. После обновления проверьте `docker compose -f docker-compose.prod.yml --env-file .env.production ps policy_recognition_worker`. Полная запись документов в журнал ИИ у этого сервиса в Compose отключена.

- `POST /api/v1/policies/recognize/?async=1` принимает `deal_id` и массив `file_ids`, возвращает `202` и задание `policy_recognition`. Повтор с тем же набором файлов вернёт активное задание пользователя в сделке, с другим набором вернётся `409`. Без параметра сохраняется синхронный ответ для прежних клиентов и MCP.
- `GET /api/v1/policies/recognize/latest/?deal_id=<uuid>` возвращает последнее доступное задание пользователя в сделке или пустой ответ `200`. Для опроса по ID используйте общий endpoint заданий. Этапы `stage` идут от `queued` через `preparing`, `extracting` и `verifying` до `completed` или `failed`. Пока обработка идёт, `result` скрыт.
- В `result.results` сохраняются статусы отдельных файлов. Даже при завершённом задании проверьте наличие `parsed` с данными. Для успешного распознавания `result.verification.status` равен `verified` или `unverified`. Последний требует ручной сверки. Поле `reason` различает `timeout` и `unavailable`. Спустя 24 часа после завершения доступ закрывается, обработчик очищает данные задания при ближайшей уборке.
- `POLICY_RECOGNITION_BUDGET_SECONDS` по умолчанию равен 600. Лимит выполнения отсчитывается с начала обработки, охватывает подготовку и оба обращения к модели. Ожидание в очереди ограничено отдельно таким же сроком. Платные этапы автоматически не повторяются, в том числе после перезапуска. У синхронных клиентов сохраняются прежние ограничения HTTP.

## Полезные команды
| Команда | Назначение |
| --- | --- |
| `python manage.py makemigrations && python manage.py migrate` | Обновление схемы БД |
| `python manage.py shell` | Доступ к ORM/утилитам |
| `python manage.py loaddata fixtures/<file>.json` | Импорт фикстур |
| `python manage.py drf_create_token` | Создание токена DRF, если команда доступна |
| `python manage.py check_external_services` | Smoke-проверка AI / Drive / Telegram / Open Notebook / mailcow |
| `python manage.py run_external_job_worker` | Worker долгих OpenNotebook/Drive заданий |
| `python manage.py run_policy_recognition_worker` | Фоновое распознавание полисов и очистка временных результатов |
| `python ../scripts/restore_local_backup.py` | Полный reset локальной Postgres и restore из свежего backup через локальный staging в `tmp/` |
| `python manage.py seed_demo_data --replace --count 30` | Пересоздать локальный demo-набор данных |

## Ресурсы
- `backend/tests/` — примеры API-тестов, проверок прав и регрессий по доменным приложениям.
- `AGENTS.md` указывает на кодировку, SSH, безопасность.
- `docker-compose.yml` связывает backend с Postgres (порт 5435) и nginx.
# Benchmark AI

Инструмент `apps/policies/benchmark_run.py` предназначен для отдельного
сравнения моделей Polza на закрытой production-выборке. Он не изменяет CRM.
Используйте сначала `--dry-run`; платный режим принимает ключ только через
stdin. Рабочий лимит — 270 ₽, абсолютный — 300 ₽. Ответ без точного
`usage.cost_rub` останавливает запуск до сверки списания. Эталоны PDF
размечаются вручную, а даты/деньги/прочие поля имеют веса 50/25/25.
