# Changelog

All notable changes to NanoClaw will be documented in this file.

---

## [Unreleased — feat/remote-control] — апрель 2026

### i18n EN/RU — Полная локализация дашборда

**Файлы:** `dashboard/src/lang.ts`, `dashboard/src/LangContext.tsx`, `dashboard/src/App.tsx`, `dashboard/src/App.css`

- Добавлен полный словарь из 120+ ключей для двух языков (EN/RU) в `lang.ts`
- Создан `LangContext.tsx` с хуком `useLang()` и провайдером `LangProvider`
- В `App.tsx` добавлена кнопка переключения языка (RU ↔ EN) в хедере
- Добавлен CSS-класс `.lang-toggle` в `App.css`

**Компоненты, обновлённые под i18n:**
- `AgentStatus.tsx` — все метки строк (role, model, deployment, hardware, uptime, active tasks, sse clients)
- `StatsBar.tsx` — статистика, метки, тултипы
- `LiveFeed.tsx` — заголовок, кнопки паузы/очистки, типы событий
- `TaskFeed.tsx` — заголовок, поиск, статусы, анализ
- `InspectView.tsx` — поиск, фильтры, плейсхолдеры; исправлен конфликт имён (`t → task` в `.map()`)
- `TaskCase.tsx` — все 6 подкомпонентов: SummaryHeader, MemoryChain, ReplayPlayer, AnalysisPanel, BranchesPanel, AnnotationsPanel; переведены все секции, кнопки, плейсхолдеры
- `EvolveView.tsx` — все 4 подкомпонента: табы Learn/Configure, LearnPanel, MemoryCard, AddMemoryForm, ConfigurePanel; полный перевод полей, кнопок, лейблов

---

### GCC-3 — BranchesPanel + onNavigate

**Файлы:** `dashboard/src/components/TaskCase.tsx`, `dashboard/src/views/InspectView.tsx`

- Добавлен компонент `BranchesPanel` в TaskCase — показывает суб-агентов с иконками ролей (🔍🔁💻📊✍️⚙️), цветами статусов, превью результата
- Реализована навигация `onNavigate` — клик по ветке переключает правую панель на задачу суб-агента
- Проп `onNavigate` передан из `InspectView.tsx`

---

### Stage 11 — EVOLVE View (Learn + Configure)

**Файлы:** `dashboard/src/views/EvolveView.tsx`, `dashboard/src/views/EvolveView.css`, `src/dashboard/api.ts`

**Learn (браузер памяти):**
- Поиск по тексту с дебаунсом 300ms
- Фильтр по типу: all / fact / goal / milestone
- Карточки памяти с: типом, статусом цели, категорией, баром важности, счётчиком использований, временем
- Кнопки действий: отметить выполненной (✓), забросить (✗), переоткрыть (↺), удалить (🗑)
- Форма добавления записи: тип, категория, важность (слайдер), содержимое

**Configure (настройки агента):**
- Сетка идентификации агента (имя, роль, версия, ID, деплой, железо)
- Отображение моделей (GLM + OpenRouter)
- Редактор системного промпта — запись в `store/system-prompt.md`
- Индикаторы: "unsaved changes" / "✓ saved"

**Backend API:**
- `DELETE /api/memories/:id` — удаление записи
- `POST /api/memories` — добавление записи
- `PATCH /api/memories/:id/goal` — изменение статуса цели
- `GET /api/config` — конфигурация агента
- `PATCH /api/config` — сохранение системного промпта

**container-runner.ts:** читает `store/system-prompt.md` как глобальный fallback промпт

---

### Stage 10 — INSPECT View

**Файлы:** `dashboard/src/views/InspectView.tsx`, `dashboard/src/views/InspectView.css`

- Двухпанельный интерфейс: список задач слева + детали задачи справа
- Фильтры по outcome (all / success / error / limit_reached) с цветовой кодировкой
- Поиск по задачам
- Интеграция с TaskCase для детального просмотра задачи

---

### Stage 9.5 — Post-task Analyzer

**Файлы:** `src/post-task-analyzer.ts`, `src/dashboard/api.ts`

- Автоматический анализ каждой задачи после завершения
- 8 диагностических правил: `llm_instability`, `tool_loop`, `web_blocked`, `memory_cold`, `spawn_timeout`, `model_mismatch`, `high_token_waste`, `no_output`
- Оценка задачи по шкале 0–10
- Флаг `flagged` для задач, требующих внимания
- Рекомендации по улучшению
- API: `GET /api/tasks/:id/analysis`
- UI: баджи с оценками в TaskFeed, разворачиваемая панель анализа

---

### GCC-1/GCC-2 — Структура целей и вех

**Файлы:** `src/memory-tools.ts`, `src/dashboard/api.ts`, `store/messages.db` (migrations)

- Новые типы памяти: `goal` (с `goal_status`: active/completed/abandoned) и `milestone`
- Колонка `goal_status` в таблице `agent_memories`
- API для управления статусами целей и вех
- OTA-структура (Observation-Thought-Action) в событиях задач
- Колонка `branches` в таблице `task_summaries`

---

### MinEnergy Fork — Пакет инициализации для Министерства энергетики

**Файлы:** `minenergy-init.sh`, `groups/minenergy/SYSTEM.md`, `docs/MINENERGY_SETUP.md`

**`minenergy-init.sh`** — скрипт первичной инициализации форка:
- Создаёт 5 таблиц: `me_projects`, `me_milestones`, `me_risks`, `me_decisions`, `me_integrations`
- Загружает демо-проект «BI-Энергобаланс» с вехами и первым риском
- Генерирует шаблон переменных окружения `.env.minenergy.example`

**`groups/minenergy/SYSTEM.md`** — системный промпт агента-менеджера проектов:
- Контекст: ~30 трансформационных ИТ-проектов министерства
- Роли агента: PM assistant, Coordinator (с spawn суб-агентов)
- Типы суб-агентов: pm_agent, risk_agent, reporter_agent, portfolio_agent, analyst_agent, knowledge_agent
- Типы памяти: project, milestone, risk, decision, integration
- Стандартный словарь статусов и серьёзности рисков
- Формат еженедельного отчёта для руководства

**`docs/MINENERGY_SETUP.md`** — полное руководство:
- Пошаговый quick start (форк → init → secrets → run)
- Архитектура агентной иерархии
- Команды Telegram для работы с проектами
- Схема всех таблиц `me_*`
- Дорожная карта v1.0 → v2.0

---

### Документация Paperclip Integration

**Файл:** `docs/PAPERCLIP_INTEGRATION.md`

Анализ трёх вариантов интеграции NanoClaw с системой оркестрации Paperclip:
- Вариант 1: OpenClaw WebSocket Gateway (полный мёрж, долгосрочная цель)
- Вариант 2: HTTP adapter — push от Paperclip в NanoClaw
- Вариант 3: Direct Heartbeat Pull — NanoClaw сам опрашивает Paperclip API (рекомендован как первый шаг)

---

## [1.2.0](https://github.com/qwibitai/nanoclaw/compare/v1.1.6...v1.2.0)

[BREAKING] WhatsApp removed from core, now a skill. Run `/add-whatsapp` to re-add (existing auth/groups preserved).
- **fix:** Prevent scheduled tasks from executing twice when container runtime exceeds poll interval (#138, #669)
