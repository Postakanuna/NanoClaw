#!/bin/bash

set -e

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"

echo -e "${YELLOW}=== NanoClaw Deploy ===${NC}"
echo "Dir: $REPO_DIR"
echo ""

cd "$REPO_DIR"

if [ ! -f .env ]; then
    echo -e "${RED}ERROR: .env file not found!${NC}"
    echo "Copy .env.example to .env and fill in the values:"
    echo "  cp .env.example .env && nano .env"
    exit 1
fi

echo -e "${YELLOW}[1/4] Pulling latest changes from GitHub...${NC}"
git pull origin main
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
