# CRM 3.0

## Общий обзор
CRM 3.0 — связка Django 5 + DRF и React 19 + Vite с готовым Docker-окружением. Основной стек разделён на backend (доменные API, интеграции, бизнес-правила), frontend (SPA с контекстами и хуками), экспериментальный `frontend_example`, и инфраструктуру (Postgres, nginx, Docker). README-ы в каждом каталоге подробнее описывают соответствующую часть.

## Структура репозитория
| Каталог | Содержание |
| --- | --- |
| `backend/` | Django-проект: `config/` с настройками и роутингом, `apps/` с доменами (`clients`, `deals`, `tasks`, `notes`, `finances`, `documents`, `chat`, `policies`, `notifications`, `users`, `common`), вспомогательные скрипты и `tests/`. |
| `frontend/` | Vite + React + TypeScript: `src/` (api, components, hooks, contexts, utils, types), конфиги ESLint/TS, тесты (Vitest + Testing Library) и статические файлы в `public/`. |
| `backend/apps/ai_assistant/` | Страховой RAG-помощник в Django: общая библиотека, личные чаты и фоновые задания; семантический индекс хранится в закрытом Qdrant. |
| `frontend_example/` | Песочница для UI-идей и прототипов без влияния на основную сборку. |
| `docker-compose.yml`, `nginx.conf`, `.env*` | Сборка Postgres (порт 5435), backend, frontend и nginx; обмен переменными окружения и тома статики/медиа. |

## Основные блоки
### Backend
- **`config/`** содержит `settings.py` (разделённые конфиги по env), `api_router.py` (весь набор DRF-роутов), `urls.py`, `asgi.py`, `wsgi.py` и `admin.py`. Точка старта — `manage.py`.
- **`apps/common/`** держит повторно используемые сериализаторы, permissions, миксины, фильтры, подписчики сигналов и менеджеры. Именно сюда выносятся shared-бизнес-правила.
- **Доменные приложения (`clients`, `deals`, `tasks`, `notes`, `finances`, `documents`, `chat`, `policies`, `notifications`, `users`)** — модели, сериализаторы, ViewSet, filters, permissions и routers для каждой бизнес-функции. Новые эндпоинты добавляются через `api_router`.
- **`tests/`** проверяют поведение CRUD, permissions, сигналы и кодировку; они используют DRF APIClient и фикстуры в `conftest.py`.
- **Скрипты, миграции, миграции и интеграции**: `manage.py` управляет миграциями, сборкой статики, shell, loaddata; Google Drive и OpenAI-интеграции подключаются через env. Для Google Drive поддерживается только OAuth-конфигурация через `GOOGLE_DRIVE_OAUTH_*` и folder id-переменные.

### Frontend
- **`src/main.tsx`, `App.tsx`, `AppContent.tsx`** — точка входа, маршруты и главный UI-контейнер. `AppContent` аккумулирует layout, контролирует загрузку начальных данных и обёртки контекстов.
- **`api/` и `src/api.ts`** обеспечивают HTTP-клиент, обработку ошибок и токенов (включая обновление JWT). Через них идут все запросы к `/api/v1`.
- **`components/`** содержит переиспользуемые визуальные блоки (карточки клиентов, таблицы сделок, формы фильтрации).
- **`hooks/` и `contexts/`** поддерживают состояние (например, `useAuth`, `useDealsFilter`, контексты auth/session) и управляют подписками на WebSocket/интервалами.
- **`utils/`, `types/` и `src/__tests__/`** — утилиты, типы и Vitest/Testing Library сценарии для компонентов и helpers.
- **Унификация переиспользования**: базовые примитивы форм/таблиц/alerts/modals лежат в `frontend/src/components/common/*`, confirm/prompt-потоки — в `frontend/src/hooks/useConfirm.ts` и `frontend/src/components/common/modal/PromptDialog.tsx`; подробности в `frontend/docs/component-reuse-audit.md`.
- **Инженерный стиль frontend**: обязательные правила по компонентам, props, export и shared style primitives описаны в `docs/frontend-style-guide.md`; `npm run lint` проверяет их автоматически.
- **`public/`** хватка favicon, manifest, Robots, а `vite.config.ts` описывает прокси к backend и сборку.

### Инфраструктура
- **Docker**: `docker-compose.yml` запускает Postgres, backend, frontend и nginx; монтирует env-файлы, volume для `static/` и bind-монты для локального backup-root / `Media`, если стенд поднимается из реального бэкапа.
- **Автозапуск production БД**: сервис `db` в `docker-compose.prod.yml` использует `restart: unless-stopped`, чтобы PostgreSQL возвращался после перезагрузки хоста. Для уже существующего контейнера правило можно применить без пересоздания: `docker update --restart unless-stopped crm3-db`; если он остановлен, затем выполните `docker start crm3-db`. Проверьте состояние БД и backend через `docker compose -f docker-compose.prod.yml --env-file .env.production ps -a` и ответ `https://zoom78.com/health/`. Явно остановленный через Docker контейнер эта политика автоматически не запускает.
- **Доступ к production БД**: порт PostgreSQL опубликован только на `127.0.0.1:5432`; контейнеры CRM подключаются по внутренней Docker-сети. Для удалённого администрирования используйте SSH-туннель, например `ssh -N -L 15432:127.0.0.1:5432 <user>@<server>`, затем подключайтесь к `127.0.0.1:15432`. Изменение привязки порта существующего контейнера требует его пересоздания с сохранением тома `postgres_data`. CI проверяет автозапуск и запрещает публикацию БД на внешних адресах: `docker compose -f docker-compose.prod.yml --env-file .env.production.example config --format json | python scripts/check_production_compose.py`.
- **nginx** используется для отдачи статических файлов, кэширования и проксирования API к backend.
- **Автобэкап**: скрипт `scripts/backup_project_to_drive.py` и systemd-юниты `systemd/crm3-drive-backup.service`, `systemd/crm3-drive-backup.timer` требуют настроенные OAuth env-переменные для Google Drive и доступ к БД. Поддерживаются `GOOGLE_DRIVE_OAUTH_CLIENT_ID`, `GOOGLE_DRIVE_OAUTH_CLIENT_SECRET`, `GOOGLE_DRIVE_OAUTH_REFRESH_TOKEN`, `GOOGLE_DRIVE_OAUTH_REFRESH_TOKEN_FILE`; для production refresh token лучше читать из общего token file. Лог по умолчанию пишется в `/root/crm3/cron-backup.log` согласно юниту.
- **Переменные окружения**: общий `.env`, `backend/.env` и `frontend/.env` (можно подключить `.env.production`, `.env.vps.secure`). Не коммитить реальные секреты.
- **Production `IMAGE_TAG`**: после успешной проверки контейнеров CI/CD записывает тег развёрнутого коммита в `.env.production`. Перед ручным `docker compose up` сравните `env -u IMAGE_TAG docker compose -f docker-compose.prod.yml --env-file .env.production config --images` с `docker inspect crm3-backend --format '{{.Config.Image}}'`: тег backend должен совпадать с работающим релизом. При неуспешном деплое CI/CD не меняет `IMAGE_TAG`; выясните состояние контейнеров до повторного запуска.
- **Telegram-бот**: запускается отдельным процессом (`python manage.py run_telegram_bot`) и в `docker-compose.prod.yml` выделен сервис `telegram_bot`. Требует `TELEGRAM_BOT_TOKEN`, опционально `TELEGRAM_BOT_USERNAME` для deep-link и `CRM_PUBLIC_URL` для кликабельных ссылок на сделки; для фронтенда добавьте `VITE_TELEGRAM_BOT_USERNAME`, чтобы в настройках показывалась кликабельная ссылка на бота. Активный бот поддерживает привязку через `/start <код>`, справку `/help` и исходящие уведомления CRM о задачах, сделках, оплатах и полисах. Работа со сделками и документами через Telegram-бота отключена; исторические intake-таблицы оставлены только для просмотра старых данных. На старте бот автоматически синхронизирует Telegram-меню команд с единственной командой `/help`. Deep-link вида `/deals?dealId=<uuid>` на фронтенде догружает сделку по ID даже если её нет на текущей странице пагинации.
  Мини-чеклист после деплоя: 1) `docker compose ps` показывает `crm3-telegram-bot` в `healthy`; 2) `/start <код>` привязывает Telegram к пользователю; 3) `/help` показывает, что бот работает только с уведомлениями; 4) тестовое CRM-уведомление приходит в Telegram с эмодзи и ссылкой на сделку, если она доступна.
- **Внешние задания и XLSX-выгрузки**: сервис `external_job_worker` должен постоянно работать в production. Он обрабатывает задания `ExternalJob`, включая формирование XLSX финансовых ведомостей и общих финансовых выгрузок с загрузкой в Google Drive. После каждого деплоя проверьте `docker compose -f docker-compose.prod.yml --env-file .env.production ps external_job_worker`; если worker не запущен, просмотрите `docker compose -f docker-compose.prod.yml --env-file .env.production logs --tail 200 external_job_worker` по SSH. Не публикуйте эти логи в CI: они могут содержать чувствительные данные внешних сервисов.

### Почта (mailcow)
- Почтовый стек хранится прямо в подпапке `mailcow/` основного репозитория и управляется через CI/CD.
- UI и API mailcow проксируются через наш `nginx` на поддомен `mail.zoom78.com`.
- Входящие письма читаются из CRM через IMAP (master user), отправка писем не используется.
- `docker-compose.prod.yml` использует внешнюю сеть `mailcow_mailcow-network` (её создаёт mailcow при первом запуске).
- Антиспам `rspamd` использует кастомный порог `reject = 18` в `mailcow/data/conf/rspamd/local.d/actions.conf`; это снижает число ложных отклонений, но немного повышает риск пропуска спама.

**DNS записи (делаются у регистратора домена):**
- `A` `mail.zoom78.com` → `173.249.7.183`
- `MX` `zoom78.com` → `mail.zoom78.com`
- `CNAME` `autodiscover.zoom78.com` → `mail.zoom78.com`
- `CNAME` `autoconfig.zoom78.com` → `mail.zoom78.com`

**PTR (reverse DNS):**
- Настраивается у провайдера VPS (Contabo), значение: `mail.zoom78.com`.

**Порты:**
- Должны быть открыты: `25, 465, 587, 143, 993, 110, 995, 4190` (SMTP/IMAP/POP/Sieve).

**GitHub Secrets для deploy.yml:**
- `MAILCOW_HOSTNAME` (пример: `mail.zoom78.com`)
- `MAILCOW_TZ` (пример: `Europe/Berlin`)
- `MAILCOW_ADMIN_EMAIL`
- `MAILCOW_ADMIN_PASS`
- `MAILCOW_API_KEY`
- `MAILCOW_API_ALLOW_FROM` (например: `127.0.0.1,173.249.7.183,172.22.1.0/24` для доступа backend-контейнера в mailcow-сети; workflow дополнительно гарантирует `127.0.0.1` и `172.22.1.0/24`)
- `MAILCOW_DOMAIN` (например: `zoom78.com`)
- `MAILCOW_IMAP_MASTER_USER`
- `MAILCOW_IMAP_MASTER_PASS`
- `MAILCOW_PROJECT_NAME` (по умолчанию `mailcow`)
- `MAILCOW_ADDITIONAL_SERVER_NAMES` (например: `autodiscover.zoom78.com,autoconfig.zoom78.com`)

**Сертификаты:**
- После добавления DNS нужно расширить сертификат для `mail.zoom78.com`, `autodiscover.zoom78.com`, `autoconfig.zoom78.com`.
- Сертификат хранится в `/etc/letsencrypt`, `nginx` подхватывает его через volume.

### Приложения Django
- `clients`: догоняет данные о клиентах (контакты, email, документы), хранит `Client` и связи с менеджерами.
- `deals`: сделки, расчёты (модели `Deal`, `Quote`, `InsuranceCompany`, `InsuranceType`, `SalesChannel`; в `Quote` есть флаги «Официальный дилер» и `GAP`), управление стадиями/статусами и Google Drive-метаданными (файлы можно перемещать между существующими подпапками сделки; удаление файлов и пустых папок из таба «Файлы» — мягкое, через перемещение в подпапку `Корзина` внутри папки сделки).
- `deals/similar`: endpoint `POST /api/v1/deals/similar/` для подбора похожих сделок по score (`deal-sim-v1`) с ручным подтверждением объединения через существующий поток `merge/preview -> merge`.
- `policies`: страховые полисы, номера, статусы, VIN/бренд, связи с клиентами и каналами продаж, индексы по номеру и сделке. Полис можно перенести в другую сделку через API/UI; backend переносит папку полиса в Google Drive до изменения БД.
- `finances`: платежи (`Payment`) и финансовые записи (`FinancialRecord`); платежи создаются только по полису, а сделка платежа берется из `Payment.policy.deal` (`Payment.deal` оставлен как legacy-денормализация). Платежи блокируются от удаления после реальной даты оплаты. Ведомости (Statement) считаются выплаченными по наличию даты выплаты `paid_at` (поле `status` не используется в бизнес-логике, оставлено для совместимости). Ведомости получают папки в Google Drive внутри `Ведомости/<Название>` и попадают в общий бэкап Drive.
- `tasks`: задачи и напоминания со статусами/приоритетами и чек-листами, привязанные к сделкам и пользователям.
- `documents`: хранит реальные файлы (`Document`); библиотечные блокноты и ответы обслуживаются через Open Notebook.
- `notes`: заметки по сделкам; `chat` — чаты/сообщения, `notifications` — уведомления для пользователей.
- `users`: роли (`Role`), права (`Permission`), связи с пользователями и журнал аудита (`AuditLog`).

### Авторизация (важно)
- Endpoints Open Notebook (knowledge) и `POST /api/v1/documents/recognize/` требуют JWT.
- `GET /api/v1/finances/summary/` требует JWT.

### Модель данных (основные связи)
- `Client` (из `clients`) связан с `Deal` и `Policy`; на основе клиента строятся документы, заметки и платежи.
- `Deal` играет центральную роль: связывается с `Client`, `Quote`, `Task`, `Document`, `Policy`, `Payment`, `Note` и `ChatMessage`; управляет стадиями, кандидатурой продавцов/исполнителей и датами контактов.
- `Policy` содержит номер, страховую компанию/тип, `SalesChannel`, даты начала/окончания и ссылку на страхователя в `client`; поле `insured_client` сохранено только как legacy для обратной совместимости. Удаление полиса очищает платежи.
- `InsuranceCompany` может хранить необязательный логотип PNG, WebP или SVG до 2 МБ. Его загружают через Django admin; каталоговый API возвращает публичный `logo_url`, а ответы полисов и расчётов — `insurance_company_logo_url`. В дашборде URL приходит в строках финансовой матрицы; интерфейс безопасно показывает текстовое название, если файл не задан или недоступен.
- `Payment` объединён с `FinancialRecord` (доход/расход) и запрещает удаление после оплаты; хранит обязательную ссылку на полис, а сделка является производной от `Policy.deal`.
- `Document` управляет файлами и метаданными (mime, checksum, owner), с загрузкой через `document_upload_path`.
- `Task`, `Notification`, `Note` и `ChatMessage` обеспечивают коммуникацию, напоминания и логирование событий внутри `Deal`.
- `users` и `notifications` контролируют доступ: роли -> permissions -> AuditLog, уведомления отображаются через `Notification`.

## Быстрый старт
```bash
# Backend
cd backend
python -m venv .venv && .venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env    # заполнить секреты и подключение к Postgres
python manage.py migrate
python manage.py runserver

# Frontend
cd frontend
npm install
npm run dev                # локальный Vite на localhost:5173 с прокси к backend
npm run build              # production-бандл
npm run preview            # превью собранного приложения
```

### Docker
```bash
docker compose up --build
```
Локальный prod-like стек поднимает Postgres (порт 5435), Django, отдельный `telegram_bot`, собранный frontend и `nginx`; API и UI идут через локальный reverse proxy. Основная инструкция по этому режиму: [docs/local-prod-like-stack.md](docs/local-prod-like-stack.md).

### Страховой помощник

Для обычного ChatGPT предусмотрен [приватный MCP-коннектор CRM](docs/architecture/chatgpt-mcp.md)
с OAuth-входом и доступом к рабочим операциям от имени пользователя. Сервис `mcp` работает
отдельно от Gunicorn; разрешение подключения `Vova` и OAuth-клиент настраиваются явно.

Для локального навыка Codex «Данные CRM 3.0» предусмотрен [отдельный API только для чтения](docs/architecture/codex-read-api.md) с отзывным ключом и доступом к связанным данным сделки и документам.

Раздел «ИИ» работает через Django API `/api/v1/ai/`. Источники общие, но чаты и расходы доступны только владельцу. Загружать, распределять и удалять файлы могут `Vova` и администраторы. Исходные файлы лежат в CRM media volume, метаданные, извлечённые фрагменты, история и задания — в PostgreSQL. Qdrant хранит только семантический индекс и не публикует порт наружу; полнотекстовый поиск выполняет PostgreSQL. Для поиска точных пунктов, например `11.2.4.1`, используется также поиск по исходному тексту фрагментов.

Отправка вопроса создаёт постоянное задание и сразу возвращает `202`. Отдельный `ai_answer_worker` выполняет поиск и генерацию, а интерфейс примерно раз в две секунды читает сохранённые состояние и текст. Если закрыть вкладку, ответ продолжит формироваться; при возвращении в чат он восстанавливается из базы. Одновременно в одном чате может обрабатываться только один ответ. Остановка не гарантирует отмены уже понесённых расходов Polza. После сбоя начатый платный запрос не повторяется автоматически, а незапущенные задания в очереди продолжаются после рестарта.

В production используется Polza через существующие `AI_API_KEY`, `AI_BASE_URL` и `AI_MODEL`. Необязательные `INSURANCE_ASSISTANT_POLZA_CHAT_MODEL` и `INSURANCE_ASSISTANT_EMBEDDING_MODEL` задают отдельные модели чата и эмбеддингов. Qdrant использует новую коллекцию `crm_insurance_documents_v2`. Старые `insurance_assistant_data` и `insurance_assistant_qdrant` volumes сохраняются для отката; старые документы и чаты в новый интерфейс не переносятся. При откате к прежнему релизу не удаляйте эти volumes.

### Распознавание полисов

При запуске распознавания во вкладках «Полисы» и «Файлы» сразу открывается окно «Добавить полис». Пока работает ИИ, поля заблокированы. Справа расположен журнал, на телефоне используйте вкладки «Полис» и «Журнал». В журнале можно раскрыть и скопировать запросы, фрагменты ответов, замечания и итоговые данные. Они содержат персональные данные из документов. Прокрутка вверх приостанавливает автоматическое следование за ответом.

Если поток прервётся после получения ID генерации, CRM покажет этап «Восстановление ответа» и попробует получить уже оплаченный ответ из истории Polza.ai. Для этого у провайдера должно быть включено сохранение логов. Восстановление действует для новых фоновых заданий. Без ID CRM пропустит восстановление и предложит проверенный черновик, если успела его сохранить. Повторно отправлять документы модели CRM не будет. Восстановленный первичный ответ нужно сверить вручную. Если восстановлен ответ самопроверки, CRM проверяет его и заполняет форму в обычном порядке.

Когда черновик готов, CRM заполняет форму и сворачивает журнал. При ошибке без черновика можно заполнить полис вручную. Закрытие окна не отменяет фоновое задание. После отправки файлов можно перейти в другую сделку или перезагрузить страницу. Последний результат и журнал доступны автору задания с правом изменения сделки в течение 24 часов после завершения. В сделке нажмите «Открыть журнал» или «Открыть черновик». Если самопроверка не успела завершиться или сервис временно недоступен, CRM предложит пригодный черновик с предупреждением. Сверьте его с оригиналом и отметьте «Данные сверены с полисом» перед сохранением. Само распознавание не создаёт полис и платежи.

После миграций запустите в каталоге `backend` отдельный процесс `python manage.py run_policy_recognition_worker`. В Compose за это отвечает сервис `policy_recognition_worker`. На подготовку документов, извлечение и самопроверку вместе отводится `POLICY_RECOGNITION_BUDGET_SECONDS` (по умолчанию 600 секунд). Подробности приведены в [описании фоновых заданий](backend/README.md#фоновые-обращения-к-внешним-сервисам).

Для распознавания полисов backend поддерживает `.docx` напрямую, а `.doc` обрабатывает через LibreOffice (`soffice`); в docker-образ backend эта зависимость уже включена. Также поддерживаются PDF и изображения JPG/JPEG/PNG. Распознавание выполняется через OpenAI-совместимый API Polza.ai в два AI-прохода: первичное извлечение JSON и самопроверка результата по исходному тексту/визуальным входам с формальными замечаниями CRM. Для всех AI-сценариев по умолчанию используется `google/gemini-2.5-flash-lite` из `AI_MODEL`; для полисов можно задать отдельную модель через `POLICY_RECOGNITION_MODEL`. Подключение задают `AI_API_KEY` и `AI_BASE_URL=https://polza.ai/api/v1`. Vision настраивается через `POLICY_RECOGNITION_VISION_FALLBACK_ENABLED`, `POLICY_RECOGNITION_PDF_RENDER_DPI`, `POLICY_RECOGNITION_MAX_VISION_PAGES` и `POLICY_RECOGNITION_MAX_IMAGE_DIMENSION`. Лимит страниц ограничивает суммарное число PDF-страниц и изображений в одном запросе, а размер изображения по умолчанию — 2048 px по большей стороне. Фоновое задание хранит идентификаторы файлов, структурированный результат и текстовый журнал без бинарных вложений. Виды страхования и страховые компании передаются в промпт вместе с описаниями справочника; для точного выбора типов важно заполнять `InsuranceType.description`. В Django admin у видов страхования есть фильтр пустых описаний и action `Заполнить стандартные AI-описания` для базовых категорий ОСАГО, КАСКО, ДГО/ДСАГО, GAP и авто-прочее.

При ошибке AI-распознавания API возвращает код, понятную причину и очищенный текст Polza.ai; интерфейс показывает подробное сообщение и признак возможности повторить операцию. `ai_insufficient_funds` означает, что нужно пополнить баланс Polza.ai; `ai_timeout`, `ai_rate_limited` и `ai_provider_unavailable` допускают повтор операции позже; `ai_authentication_failed` требует проверки `AI_API_KEY` администратором. Текст запросов доступен только в журнале фонового распознавания. Ключи, заголовки авторизации, изображения и трассировки в него не включаются. Повреждённые PDF и PDF с сырым текстовым слоем переводятся на Vision, а не передаются в text-mode. VIN из текстовых документов дополнительно сверяется с детерминированно извлечёнными 17-символьными последовательностями, включая строки таблиц с раздельными ячейками: единственное подтверждённое значение имеет приоритет, а некорректный VIN AI очищается без дополнительных ретраев.

Для семидневной полной диагностики AI задайте `AI_DIAGNOSTICS_ENABLED=true`, `AI_DIAGNOSTICS_DIRECTORY=/var/lib/crm3/ai-diagnostics` и `AI_DIAGNOSTICS_RETENTION_DAYS=7`. Журнал содержит персональные данные и base64 изображений, поэтому каталог доступен только root на VPS (`0700`, файлы `0600`), исключён из backup и никогда не содержит API-ключей или токенов.

При распознавании полиса с агентом или представителем страховщика Музыченко CRM выбирает канал продаж по страховщику: «Гриша. Ресо» для РЕСО-Гарантии, «Гриша. Сбер» для СберСтрахования, «Гриша. Ренессанс» для Ренессанс страхования. Регистр фамилии и инициалы не влияют на выбор. Если Музыченко указан только как клиент или полис выдан другим страховщиком, действуют остальные правила выбора канала. Банк Сбер в ипотечных реквизитах не подтверждает, что страховщик — СберСтрахование. Перед выпуском правила добавьте активный канал «Гриша. Ренессанс» в разделе «Каналы продаж» админки. Интерфейс сначала ищет точное совпадение названия канала, затем применяет нечёткий поиск.

### Локальное наполнение данными из backup
Основной production-подобный локальный сценарий теперь использует реальный backup, а не искусственный demo-seed:

```powershell
python scripts/restore_local_backup.py
```

По умолчанию скрипт:

- берёт самый свежий снапшот из `G:\Мой диск\CRM 3.0 Backup`
- копирует нужный SQL-дамп в локальный `tmp/local-backup` для Docker-совместимого restore
- зеркалирует `Media` в локальный `tmp/local-media`
- восстанавливает локальную Postgres из `database-dumps/*.sql`
- поднимает стек с `Media`, доступным через локальный `/media/...`

Если нужен конкретный снапшот:

```powershell
python scripts/restore_local_backup.py --snapshot crm3-backup-20260418-220018
```

Если нужен только restore БД без `Media`:

```powershell
python scripts/restore_local_backup.py --skip-media
```

## Проверки и workflow
- **Python**: `isort .` (учитывает `.isort.cfg`), затем `black .` (исключая папки `migrations` через `pyproject.toml`).
- **Frontend**: `npm run lint`, `npm run test`, `npm run build`.
- **Тесты**: `python manage.py test` и `pytest` по умолчанию используют `backend/config/test_settings.py` и SQLite, а PostgreSQL-профиль включается только через `CRM_TEST_USE_POSTGRES=true`.
- **CI Quality Gate**: все обязательные проверки, включая SQLite smoke и определение Docker-изменений, должны завершиться успешно. Пропуск Docker-сборки допустим только для PR без изменений, требующих этой сборки; отменённые и пропущенные обязательные проверки блокируют gate. Локальная проверка защит CI и production Compose: `python -X utf8 -m unittest scripts.test_ci_quality_gate scripts.test_production_compose` из корня репозитория.
- **Перед PR** убедитесь, что `python manage.py test`, `npm run lint`, `npm run test` и `npm run build` проходят. Docker-compose можно использовать для интеграции.

## Путь разработчика
```bash
# Backend: smoke/локальные проверки без PostgreSQL
cd backend
python -X utf8 manage.py test
pytest

# Backend: проверка на PostgreSQL только при явном флаге
set CRM_TEST_USE_POSTGRES=true
pytest

# Frontend
cd frontend
npm run test
npm run build

# Local docker
docker compose up --build
```
- Для production-подобного локального контура используйте `docker-compose.yml` и [docs/local-prod-like-stack.md](docs/local-prod-like-stack.md).
- Для production-подобного наполнения данными используйте `python scripts/restore_local_backup.py`; `seed_demo_data` оставлен как fallback для полностью автономного dev-режима.
- `frontend/.env` нужен для отдельного Vite dev-режима; в docker-сценарии frontend собирается с аргументами из compose.
- Для Google Drive используйте только OAuth env: `GOOGLE_DRIVE_OAUTH_CLIENT_ID`, `GOOGLE_DRIVE_OAUTH_CLIENT_SECRET`, `GOOGLE_DRIVE_OAUTH_REFRESH_TOKEN` или `GOOGLE_DRIVE_OAUTH_REFRESH_TOKEN_FILE`.
- `docker-compose*.yml` не требуют отдельного JSON-файла с Drive-учётными данными.

## Admin Conventions
- Используем единые базовые классы из `apps/common/admin.py`: `CRMAdminUXMixin` и `SoftDeleteAdmin`/`SoftDeleteImportExportAdmin`.
- Для моделей с `SoftDeleteModel` не дублируем restore-action в доменных админках: применяется общий `restore_selected`.
- Для тяжёлых списков (`Deal`, `Task`, `Policy`, `Notification`, `FinancialRecord`, `AuditLog`) обязательно задаём `list_select_related`, `list_per_page` и `show_full_result_count=False`.
- Для больших внешних связей используем `autocomplete_fields` вместо стандартных select.
- Пользовательские подписи и сообщения в админке держим на русском языке, без смешения RU/EN.
- Read-only модели (например, журнал аудита и сервисные Telegram-сущности) должны явно запрещать add/change/delete.
- Оперативные метрики и быстрые ссылки на главной `/admin/` добавляются через `config.admin.configure_admin_site()` и шаблон `apps/common/templates/admin/index.html`.
- Для измерения API latency на локальном или staging-окружении можно временно включить `PERFORMANCE_TIMING_ENABLED=True`. Ответы получат `Server-Timing`, `X-Response-Time-Ms` и, для нестриминговых ответов, `X-Response-Bytes`. В production настройка по умолчанию выключена.
- Фронтенд публикует TTFB/FCP/LCP/CLS/INP как событие `crm:performance-metric`. `VITE_PERFORMANCE_DEBUG=true` выводит метрики в dev-консоль, а `VITE_PERFORMANCE_ENDPOINT` включает отправку JSON через `sendBeacon` в систему наблюдаемости.

## Безопасность секретов
- Реальные секреты храните только в локальных `.env`/секретах CI. В репозитории оставляйте только шаблоны (`backend/.env.example`, `frontend/.env.example`, `.env.production.example`).
- В `.gitignore` уже закрыты `.env` и локальные секретные файлы; перед добавлением новых env-файлов проверяйте, что они не попадают в индекс Git.
- Перед каждым коммитом запускайте pre-commit: `pre-commit run --all-files`. Конфигурация включает `detect-secrets` и блокирует утечки в изменённых файлах.
- В CI добавлен job `Secret Scan (changed files)`, который проверяет только изменённые файлы в push/PR, чтобы не требовать ретроспективной ротации текущих кредов.
- Перед merge делайте ручную проверку diff на секреты: `git diff --cached`.
- JWT по-прежнему хранятся во frontend в `localStorage`; это оставлено как совместимый текущий контракт, но считается отдельным security backlog item из-за XSS-риска.

## Ресурсы и контакты
- `AGENTS.md` — требования по кодировке, SSH-доступ, стандарты задавания секретов.
- `backend/README.md` и `frontend/README.md` — подробные инструкции по каждому сервису.
- `frontend_example/` — эксперименты и UI-прототипы, отдельно от production-бандла.
