# NanoClaw — MinEnergy Edition: Руководство по развёртыванию

## Что это такое

NanoClaw-MinEnergy — это форк универсальной мультиагентной системы NanoClaw, адаптированный для управления ~30 трансформационными ИТ-проектами Министерства энергетики РК.

## Отличия от базового NanoClaw

| Компонент | NanoClaw (core) | MinEnergy Edition |
|---|---|---|
| Системный промпт | Универсальный ассистент | Менеджер проектов МинЭнерго |
| Память | fact / goal / milestone | + project / risk / decision / integration |
| База данных | messages.db (стандарт) | + таблицы me_* |
| Инструменты | Базовые (web, memory, bash) | + create_project, log_risk, portfolio_report |
| Агентные роли | coordinator + specialist | + pm_agent, risk_agent, portfolio_agent, reporter |
| Язык по умолчанию | Конфигурируемый | Русский |
| Отчётность | Нет | Еженедельные сводки для руководства |

## Быстрый старт

### 1. Форкните репозиторий

В интерфейсе Replit: нажмите `⋯ → Fork`. Назовите новый Repl `nanoclaw-minenergy`.

### 2. Запустите первый раз (создание БД)

```bash
npm run dev
# Подождите запуска, затем Ctrl+C
```

### 3. Запустите скрипт инициализации

```bash
chmod +x minenergy-init.sh
./minenergy-init.sh
```

Скрипт создаст:
- Таблицы `me_projects`, `me_milestones`, `me_risks`, `me_decisions`, `me_integrations`
- Демо-проект «BI-Энергобаланс» с вехами и риском

### 4. Настройте переменные среды (Replit Secrets)

| Переменная | Значение |
|---|---|
| `ASSISTANT_NAME` | `Andy-MinEnergy` |
| `DEFAULT_GROUP` | `minenergy` |
| `TELEGRAM_BOT_TOKEN` | Токен нового бота для министерства |
| `GLM5_API_KEY` | (как в базовом NanoClaw) |
| `OPENROUTER_API_KEY` | (как в базовом NanoClaw) |

### 5. Запустите приложение

```bash
npm run dev
```

## Структура агентной системы

```
Andy-MinEnergy (Coordinator)
├── pm_agent          — ведение конкретного проекта
│   ├── update_milestone   — обновление вех
│   ├── log_risk           — фиксация рисков
│   └── log_decision       — журнал решений
├── portfolio_agent   — агрегация по всему портфелю
│   ├── collect_statuses   — сбор статусов от PM
│   └── escalation_check   — выявление блокеров
├── risk_agent        — анализ рисков
│   └── mitigation_advisor — предложение митигации
├── reporter_agent    — генерация отчётов
│   ├── weekly_briefing    — еженедельная сводка
│   └── minister_report    — отчёт для руководства
└── knowledge_agent   — база знаний ИТ-решений
    └── solution_search    — поиск прецедентов
```

## Команды в Telegram

| Команда | Описание |
|---|---|
| `Статус портфеля` | Сводка по всем проектам |
| `Проект: [название]` | Информация о конкретном проекте |
| `Новый риск: [описание]` | Зафиксировать риск |
| `Вехи: [название проекта]` | Список вех проекта |
| `Недельный отчёт` | Сгенерировать отчёт для руководства |
| `Добавить проект` | Интерактивное добавление проекта |
| `Риски высокого уровня` | Список критических рисков |

## Добавление проектов

### Через Telegram

```
Добавить проект:
Название: BI-Энергобаланс
Отдел: Департамент ТЭБ
Руководитель: Иванов И.И.
Тип ИТ: BI
Дедлайн: 31.12.2025
Цель: Аналитическая система мониторинга энергобаланса
```

### Через EVOLVE-дашборд

1. Откройте дашборд на порту 3001
2. Перейдите в EVOLVE → Learn
3. Добавьте запись типа `project` с полными атрибутами

## Структура базы данных

### me_projects

```sql
id          — уникальный идентификатор
name        — название проекта
department  — отдел / подразделение
owner       — руководитель проекта
it_type     — BI | RPA | web_portal | information_system | api_integration | ai_ml | erp | other
status      — on_track | at_risk | delayed | blocked | completed | cancelled
goal        — цель проекта
budget_kzt  — бюджет в тенге
started_at  — дата начала
deadline    — плановая дата завершения
```

### me_risks

```sql
severity    — low | medium | high | critical
probability — low | medium | high
status      — open | mitigated | closed
```

## Развитие параллельно с NanoClaw Core

Оба проекта (NanoClaw core и MinEnergy Edition) развиваются независимо:

```
NanoClaw (Repl A)          NanoClaw-MinEnergy (Repl B)
━━━━━━━━━━━━━━━━━━━━━━━    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Stage 12 Analyst Agent →   → PM/Portfolio агенты
Stage 13 ...           ←   ← pm_agent → ядро
Новые инструменты      ↔   ↔ Портируются вручную
```

Когда MinEnergy-агент становится зрелым — его переносят в core как `pm_specialist` роль.

## Дорожная карта MinEnergy Edition

### v1.0 — Базовый реестр (Этап 1)
- [x] Инициализация схемы БД
- [x] Системный промпт для PM-агента
- [ ] CRUD проектов через Telegram
- [ ] Отображение реестра в SYSTEM-дашборде

### v1.1 — Вехи и риски (Этап 2)
- [ ] pm_agent с инструментами update_milestone, log_risk
- [ ] Автоматические уведомления при просрочке вех
- [ ] risk_agent с советником по митигации

### v1.2 — Портфельный мониторинг (Этап 3)
- [ ] portfolio_agent с агрегацией статусов
- [ ] Светофор проектов в дашборде
- [ ] Эскалация критических рисков

### v1.3 — Отчётность (Этап 4)
- [ ] reporter_agent с шаблонами сводок
- [ ] Еженедельный авто-отчёт по расписанию
- [ ] PDF-экспорт для руководства

### v2.0 — Интеграции (Этап 5)
- [ ] knowledge_agent с базой ИТ-решений
- [ ] Подключение к системам министерства (API)
- [ ] Интеграция с почтой для уведомлений
