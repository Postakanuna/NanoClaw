#!/bin/bash
# ═══════════════════════════════════════════════════════════════════════════════
# minenergy-init.sh — Initialization script for NanoClaw-MinEnergy fork
# Run this ONCE after forking the NanoClaw repo.
# ═══════════════════════════════════════════════════════════════════════════════
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DB="$PROJECT_ROOT/store/messages.db"
LOG="$PROJECT_ROOT/logs/minenergy-init.log"

mkdir -p "$PROJECT_ROOT/logs"
echo "[$(date)] MinEnergy init started" >> "$LOG"

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
RED='\033[0;31m'
NC='\033[0m'

say()  { echo -e "${CYAN}[init]${NC} $*"; echo "[$(date)] $*" >> "$LOG"; }
ok()   { echo -e "${GREEN}[ok]${NC} $*"; }
warn() { echo -e "${YELLOW}[warn]${NC} $*"; }
fail() { echo -e "${RED}[fail]${NC} $*"; exit 1; }

echo ""
echo -e "${CYAN}╔══════════════════════════════════════════╗${NC}"
echo -e "${CYAN}║  NanoClaw — MinEnergy Edition  (init)   ║${NC}"
echo -e "${CYAN}╚══════════════════════════════════════════╝${NC}"
echo ""

# ─── 1. Check DB exists ────────────────────────────────────────────────────────
say "Checking database..."
if [ ! -f "$DB" ]; then
  warn "Database not found at $DB"
  warn "Run 'npm run dev' first to create the DB, then re-run this script."
  exit 1
fi
ok "Database found: $DB"

# ─── 2. Apply schema migrations ────────────────────────────────────────────────
say "Applying MinEnergy schema migrations..."

node - <<'EOF'
const Database = require('better-sqlite3');
const path = require('path');
const db = new Database(path.join(process.cwd(), 'store/messages.db'));

// Enable WAL for performance
db.pragma('journal_mode = WAL');

// ── Projects table ──────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS me_projects (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    department  TEXT NOT NULL,
    owner       TEXT NOT NULL,
    it_type     TEXT NOT NULL DEFAULT 'other',
    status      TEXT NOT NULL DEFAULT 'on_track',
    goal        TEXT,
    budget_kzt  REAL,
    started_at  TEXT,
    deadline    TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

// ── Milestones table ────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS me_milestones (
    id          TEXT PRIMARY KEY,
    project_id  TEXT NOT NULL REFERENCES me_projects(id),
    title       TEXT NOT NULL,
    description TEXT,
    status      TEXT NOT NULL DEFAULT 'on_track',
    deadline    TEXT,
    completed_at TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

// ── Risks table ─────────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS me_risks (
    id          TEXT PRIMARY KEY,
    project_id  TEXT NOT NULL REFERENCES me_projects(id),
    title       TEXT NOT NULL,
    description TEXT,
    severity    TEXT NOT NULL DEFAULT 'medium',
    probability TEXT NOT NULL DEFAULT 'medium',
    mitigation  TEXT,
    status      TEXT NOT NULL DEFAULT 'open',
    logged_by   TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

// ── Decisions table ─────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS me_decisions (
    id           TEXT PRIMARY KEY,
    project_id   TEXT REFERENCES me_projects(id),
    title        TEXT NOT NULL,
    description  TEXT,
    participants TEXT,
    decided_at   TEXT NOT NULL DEFAULT (datetime('now')),
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

// ── Integrations table ──────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS me_integrations (
    id           TEXT PRIMARY KEY,
    project_id   TEXT REFERENCES me_projects(id),
    system_name  TEXT NOT NULL,
    direction    TEXT NOT NULL DEFAULT 'bidirectional',
    protocol     TEXT NOT NULL DEFAULT 'REST API',
    status       TEXT NOT NULL DEFAULT 'planned',
    owner        TEXT,
    notes        TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

// ── Indexes ─────────────────────────────────────────────────────────────────
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_me_milestones_project ON me_milestones(project_id);
  CREATE INDEX IF NOT EXISTS idx_me_risks_project ON me_risks(project_id);
  CREATE INDEX IF NOT EXISTS idx_me_risks_severity ON me_risks(severity, status);
  CREATE INDEX IF NOT EXISTS idx_me_decisions_project ON me_decisions(project_id);
  CREATE INDEX IF NOT EXISTS idx_me_integrations_project ON me_integrations(project_id);
`);

console.log('Schema migrations applied successfully');
db.close();
EOF

ok "Schema migrations complete"

# ─── 3. Seed demo project ──────────────────────────────────────────────────────
say "Seeding demo project (BI-Энергобаланс)..."

node - <<'EOF'
const Database = require('better-sqlite3');
const path = require('path');
const { randomUUID } = require('crypto');
const db = new Database(path.join(process.cwd(), 'store/messages.db'));

const projectId = 'demo-bi-energobalans';
const existing = db.prepare('SELECT id FROM me_projects WHERE id = ?').get(projectId);
if (existing) {
  console.log('Demo project already exists, skipping');
  db.close();
  process.exit(0);
}

db.prepare(`
  INSERT INTO me_projects (id, name, department, owner, it_type, status, goal, started_at, deadline)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run(
  projectId,
  'BI-Энергобаланс',
  'Департамент топливно-энергетического баланса',
  'Иванов И.И.',
  'BI',
  'on_track',
  'Создание аналитической системы мониторинга энергетического баланса страны в режиме реального времени',
  '2025-01-01',
  '2025-12-31'
);

db.prepare(`
  INSERT INTO me_milestones (id, project_id, title, status, deadline)
  VALUES (?, ?, ?, ?, ?)
`).run(randomUUID(), projectId, 'Техническое задание утверждено', 'completed', '2025-02-28');

db.prepare(`
  INSERT INTO me_milestones (id, project_id, title, status, deadline)
  VALUES (?, ?, ?, ?, ?)
`).run(randomUUID(), projectId, 'Подключение источников данных (KEGOC, KAZENERGY)', 'on_track', '2025-06-30');

db.prepare(`
  INSERT INTO me_risks (id, project_id, title, severity, probability, mitigation, status)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`).run(
  randomUUID(), projectId,
  'Задержка предоставления API от KEGOC',
  'high', 'medium',
  'Параллельно собирать данные через Excel-выгрузки; подготовить письмо-запрос на уровне руководства',
  'open'
);

console.log('Demo project seeded');
db.close();
EOF

ok "Demo project seeded"

# ─── 4. Write .env.minenergy template ─────────────────────────────────────────
say "Writing environment template..."

cat > "$PROJECT_ROOT/.env.minenergy.example" << 'ENVEOF'
# NanoClaw — MinEnergy Edition environment variables
# Copy relevant values to your Replit Secrets

# Agent identity
ASSISTANT_NAME=Andy-MinEnergy
DEFAULT_GROUP=minenergy

# Telegram
TELEGRAM_BOT_TOKEN=<your_minenergy_bot_token>

# LLM APIs (same as NanoClaw core)
GLM5_API_KEY=<your_key>
GLM5_BASE_URL=https://api.us-west-2.modal.direct/v1
GLM5_MODEL=zai-org/GLM-5-FP8
OPENROUTER_API_KEY=<your_key>

# Optional: Ministry-specific settings
ME_ORG_NAME=Министерство энергетики РК
ME_REPORT_CHAT_ID=<telegram_group_id_for_reports>
ME_ESCALATION_CHAT_ID=<telegram_group_id_for_escalations>
ENVEOF

ok "Environment template written to .env.minenergy.example"

# ─── 5. Summary ───────────────────────────────────────────────────────────────
echo ""
echo -e "${GREEN}╔══════════════════════════════════════════╗${NC}"
echo -e "${GREEN}║  MinEnergy Init — COMPLETE               ║${NC}"
echo -e "${GREEN}╚══════════════════════════════════════════╝${NC}"
echo ""
echo "  Tables created:"
echo "    ✓ me_projects      — реестр проектов"
echo "    ✓ me_milestones    — вехи проектов"
echo "    ✓ me_risks         — риски"
echo "    ✓ me_decisions     — журнал решений"
echo "    ✓ me_integrations  — карта ИТ-интеграций"
echo ""
echo "  Demo data:"
echo "    ✓ Проект: BI-Энергобаланс (статус: on_track)"
echo "    ✓ 2 вехи, 1 риск (high)"
echo ""
echo "  Next steps:"
echo "    1. В Replit Secrets установите ASSISTANT_NAME=Andy-MinEnergy"
echo "    2. Установите DEFAULT_GROUP=minenergy"
echo "    3. Создайте Telegram-бот для министерства (@BotFather)"
echo "    4. Установите TELEGRAM_BOT_TOKEN для нового бота"
echo "    5. Запустите: npm run dev"
echo ""
echo "  Документация: docs/MINENERGY_SETUP.md"
echo ""
