# Frontend (React + Vite + TypeScript)

## Обзор

Frontend — SPA на React 19 + Vite с TypeScript, основанной на проксировании `/api/v1` через Vite dev-сервер. Порядок модулей делится по API-клиенту, компонентам, контекстам, хукам и утилитам; комбинация Vitest + Testing Library покрывает UI и логические модули.

## Структурные блоки

- **`src/main.tsx`** монтирует приложение и оборачивает его в провайдеры (например, AuthContext, UI-провайдеры).
- **`src/App.tsx` / `src/AppContent.tsx`** управляют маршрутизацией, уровнем доступа и отображением глобальных стейтов (загрузка, ошибки).
- **`src/api.ts`** инициирует HTTP-клиент (fetch/axios) с обработкой токенов, refresh flow и логированием ошибок. Через него идут все запросы к backend (`/api/v1`).
- **`components/`** содержит визуальные блоки (карточки клиентов, списки сделок, фильтры, модальные окна, таблицы) — каждый компонент получает typed props и минимум глобального состояния.
- **`hooks/`** реализуют кастомные логики: `useAuth`, `useDebouncedValue`, `usePaginatedApi`, `useInteractions`. Они изолируют побочные эффекты, подписки на таймеры/WS и обрабатывают загрузку/ошибки.
- **`contexts/`** задают глобальные состояния/сервисы (auth, settings, notifications) и предоставляют методы обновления через `useContext`.
- **`utils/` и `types/`** хранят хелперы (formatters, validators, date utils) и central typed interfaces для API, компонентов и событий.
- **`public/`** содержит `index.html`, favicon, manifest, robots и другие статические ресурсы; `vite.config.ts` включает proxy `VITE_PROXY_TARGET`, алиасы и оптимизации.

## Переменные окружения

- `.env.example` задаёт `VITE_API_URL` (обычно `/api/v1`). В Docker используется `VITE_PROXY_TARGET=http://backend:8000`.
- `frontend/.env` нужен в первую очередь для отдельного Vite dev-режима. В локальном prod-like docker-сценарии frontend собирается в образ, а API base path задаётся через `docker-compose.yml`. Подробности: [../docs/local-prod-like-stack.md](../docs/local-prod-like-stack.md).
- При локальной разработке Vite проксирует `VITE_API_URL`, так что в коде можно обращаться по относительному пути. В production можно указывать полные URL.

## Установка и скрипты

```bash
cd frontend
npm install
npm run dev          # Vite dev-сервер на localhost:5173
npm run build        # TypeScript-компиляция и сборка production-бандла
npm run preview      # Проверка production-сборки локально
npm run lint         # ESLint по конфигурации `eslint.config.js`
npm run test         # Vitest с Testing Library и setupTests
npm run test:e2e     # Playwright desktop smoke (Vite запускается автоматически)
```

## Тестирование и качество

- Если API распознавания полиса возвращает ошибку отдельного файла внутри успешного HTTP-ответа, интерфейс показывает всплывающее уведомление с именем файла; подробности остаются во вкладке «Файлы». При частичном успехе черновик распознанного полиса открывается как обычно.
- `npm run lint` проверяет правила ESLint + React hooks.
- `npm run test` запускает Vitest (настройка в `setupTests.ts`) и выполняет юнит-тесты в `frontend/__tests__/` и `src/__tests__/` (включая mock API и событие в DOM).
- `npm run test:e2e` проверяет основные desktop-сценарии в viewport 1280×800 и 1440×900; перед первым локальным запуском установите Chromium командой `npx playwright install chromium`.
- Рабочий контекст списков хранится в URL. Для карточки сделки поддерживаются `dealId` и конечный `tab`; preview сделки использует `previewDeal`.
- Базовые UI-примитивы проверяются `jest-axe`; новые модальные окна, вкладки и combobox должны сохранять клавиатурную навигацию и управление фокусом.
- `tsconfig.app.json`, `tsconfig.node.json` и `tsconfig.json` обеспечивают строгую типизацию и поддержку библиотеки React.

## Доходы и расходы

- При открытии ведомости вкладка «Записи» автоматически загружает все доступные записи.
- Сохранённый комментарий отображается рядом с названием открытой ведомости. Чтобы добавить, изменить или очистить его в черновике, нажмите «Редактировать» и используйте поле «Комментарий».
- В доходной ведомости процент считается от текущей суммы каждой записи. Например, при применении 50% к записям на 100 ₽ и 300 ₽ получатся 50 ₽ и 150 ₽. Процент можно задать в строке или применить ко всей ведомости из заголовка столбца «Сумма».

## Горячие клавиши

Пользовательские горячие клавиши больше не являются поддерживаемым контрактом интерфейса. Основные действия открываются через кнопки, списки и палитру `Команды`.

Техническая инфраструктура для матчинга сочетаний остается в `frontend/src/hotkeys/*` как внутренний utility и не должна использоваться для новых user-facing сценариев без отдельного продуктового решения.

Если требуется вернуть hotkeys в продукт, это нужно оформлять как отдельную задачу с проверкой конфликтов браузера, явным UI-дизайном подсказок и обновлением тестов/документации.

## Переиспользование UI

- Confirm-диалоги: используйте `src/hooks/useConfirm.ts` и словарь `src/constants/confirmTexts.ts`; прямой `window.confirm` не использовать.
- Prompt-потоки: вместо `window.prompt` используйте `src/components/common/modal/PromptDialog.tsx`.
- Кнопки и иконки: для нового UI используйте `Button`, `IconButton` и `AppIcon` из `src/components/common/*`; `buttonStyles.ts` оставлен как compatibility layer для старых участков.
- Структура страниц: используйте `PageShell`, `PageHeader`, `Toolbar`, `Panel` и `SectionHeader`; правила и токены описаны в [docs/design-system.md](docs/design-system.md).
- Панели, вкладки и статусы: используйте `Tabs`, `SegmentedControl`, `StatusBadge` и `EmptyState` из `src/components/common/*`, чтобы не плодить локальные варианты `rounded-*`, `shadow-*` и tab-классов.
- Form input классы: используйте `FORM_INPUT_DISABLED` и `FORM_TEXTAREA_DISABLED` из `src/components/common/forms/formClassNames.ts`.
- Date-поля: используйте `src/components/common/forms/DateInput.tsx`, чтобы вставка дат из буфера работала одинаково во всех формах.
- Частые UI-классы: используйте `src/components/common/uiClassNames.ts` (`LINK_ACTION_XS`, `PANEL_MUTED_TEXT`, `STATUS_*`) вместо локальных строковых дублей.
- Статус/ошибки: используйте `src/components/common/InlineAlert.tsx` вместо ручных `app-alert app-alert-*`.
- Формы и таблицы: опирайтесь на примитивы из `src/components/common/forms/*` и `src/components/common/table/*` (`DataTableShell`, `EmptyTableState`, `DriveFilesTable`) вместо локальных JSX-паттернов.

## Адаптивный layout

- На desktop боковая панель имеет ширину 224 px и сворачивается до 64 px кнопкой в шапке панели.
- Выбранное состояние сохраняется в `localStorage` под ключом `crm.sidebar.collapsed`.
- На мобильных ширинах используется горизонтальная навигация с полными подписями независимо от desktop-настройки.
- Основные таблицы проверяются начиная с 1280×800; на меньших экранах локальная горизонтальная прокрутка остаётся защитным поведением.

## Docker и CI

- `frontend/Dockerfile` собирает образ на Node 20, выполняет `npm ci`, делает production build и в финальной стадии отдаёт bundle через nginx.
- В `docker-compose.yml` локальный prod-like сервис `frontend` собирает production bundle и отдаёт его из nginx-контейнера; внешний reverse proxy находится в корневом `nginx.local.conf`.

## Полезные точки входа

- `frontend/src/api.ts`: конфиг HTTP-клиента, обработка JWT, токенов refresh и общие CRUD-методы.
- `frontend/src/components/`: UI-компоненты, часто переиспользуются в разных страницах.
- `frontend/src/hooks/` и `frontend/src/contexts/`: управление auth/session, уведомлениями, фильтрами.
- `frontend/src/__tests__/` + `frontend/__tests__/`: примеры тестов, которые можно расширять при добавлении новых компонентов или логики.

## Ресурсы

- `frontend/README.md` (этот файл) описывает локальный workflow; `frontend_example/` — отдельная зона для прототипов.
- `AGENTS.md` подчёркивает работу с кодировкой, секретами и командной культурой.
