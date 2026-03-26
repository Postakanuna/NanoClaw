---
name: self-update
description: How Andy restarts or updates himself on the laptop. Use when the user asks: update, restart, redeploy, pull from GitHub, обновись, перезапустись, обновление, перезапуск, стяни с гитхаба, обнови себя, git pull.
---

# Self-Update Skill

Andy runs inside a Docker container on a laptop. The host machine runs `watcher.sh` which monitors a trigger file and handles all git/Docker operations. Andy MUST NOT attempt to run git, npm, or Docker commands directly — he writes the trigger file and that's it.

## ⚠️ Critical rules

- DO NOT run `git pull`, `git clone`, `npm install`, `docker build` or any similar commands
- DO NOT ask the user for a GitHub URL — it is already configured on the host
- DO NOT look for git repositories inside the container
- ONLY write the trigger file as described below, then inform the user

## Trigger file location

`/app/store/deploy.trigger`

## Available commands

**Pull latest code from GitHub and rebuild (use for "обновись", "update", "стяни с гитхаба"):**
```
update
```

**Restart from current local code without GitHub pull (use for "перезапустись", "restart"):**
```
local
```

## Exact procedure

1. Write the trigger file:
   ```bash
   echo "update" > /app/store/deploy.trigger
   ```
   or for restart-only:
   ```bash
   echo "local" > /app/store/deploy.trigger
   ```

2. Tell the user: "Запущено обновление с GitHub. Буду недоступен ~30-60 секунд пока Docker пересобирается."

3. Do NOT do anything else. The watcher on the host handles everything.

## What happens after writing the trigger

- Host watcher picks it up within 5 seconds
- Runs `git pull` (if "update") then `docker compose up --build -d`
- Andy goes offline briefly, then comes back with new code
