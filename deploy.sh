#!/bin/bash

set -e

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m'

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
SKIP_PULL=false

for arg in "$@"; do
    case $arg in
        --local) SKIP_PULL=true ;;
    esac
done

echo -e "${YELLOW}=== NanoClaw Deploy ===${NC}"
echo "Dir: $REPO_DIR"
if $SKIP_PULL; then
    echo -e "${CYAN}Mode: LOCAL (git pull skipped)${NC}"
else
    echo -e "${CYAN}Mode: GITHUB (will pull latest)${NC}"
fi
echo ""

cd "$REPO_DIR"

if [ ! -f .env.secrets ]; then
    echo -e "${RED}ERROR: .env.secrets not found!${NC}"
    echo "Создай файл с токенами:"
    echo "  cp .env.secrets.example .env.secrets && nano .env.secrets"
    exit 1
fi

if $SKIP_PULL; then
    echo -e "${YELLOW}[1/4] Skipping git pull (--local mode)${NC}"
else
    echo -e "${YELLOW}[1/4] Pulling latest changes from GitHub...${NC}"
    git pull origin main
fi
echo ""

echo -e "${YELLOW}[2/4] Building Docker image...${NC}"
docker compose build
echo ""

echo -e "${YELLOW}[3/4] Restarting container...${NC}"
docker compose up -d
echo ""

echo -e "${GREEN}[4/4] Done! Container status:${NC}"
docker compose ps
echo ""

echo -e "${YELLOW}--- Logs (last 30 lines, Ctrl+C to exit) ---${NC}"
docker compose logs --tail=30 -f
