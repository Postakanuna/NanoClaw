#!/bin/bash

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
TRIGGER="$REPO_DIR/store/deploy.trigger"
LOG="$REPO_DIR/store/watcher.log"

echo "[$(date '+%H:%M:%S')] Watcher started. Watching: $TRIGGER" | tee -a "$LOG"

while true; do
    if [ -f "$TRIGGER" ]; then
        MODE=$(cat "$TRIGGER" 2>/dev/null | tr -d '[:space:]')
        rm -f "$TRIGGER"
        echo "[$(date '+%H:%M:%S')] Trigger received: '$MODE'" | tee -a "$LOG"

        case "$MODE" in
            update)
                echo "[$(date '+%H:%M:%S')] Running: deploy.sh (git pull + rebuild)" | tee -a "$LOG"
                cd "$REPO_DIR" && ./deploy.sh >> "$LOG" 2>&1 &
                ;;
            local)
                echo "[$(date '+%H:%M:%S')] Running: deploy.sh --local (rebuild only)" | tee -a "$LOG"
                cd "$REPO_DIR" && ./deploy.sh --local >> "$LOG" 2>&1 &
                ;;
            *)
                echo "[$(date '+%H:%M:%S')] Unknown mode: '$MODE'. Use 'update' or 'local'." | tee -a "$LOG"
                ;;
        esac
    fi
    sleep 5
done
