---
name: self-update
description: How Andy restarts or updates himself on the laptop. Use when the user asks: update, restart, redeploy, pull from GitHub, обновись, перезапустись, обновление, перезапуск, стяни с гитхаба, обнови себя, git pull.
---

# Self-Update Skill

Andy runs inside a Docker container on a laptop. To restart or update himself, Andy writes a trigger file that the host watcher picks up.

## Trigger file location
`/app/store/deploy.trigger`

## Available commands

**Pull latest code from GitHub and rebuild:**
```
update
```

**Restart from current local code (no GitHub pull):**
```
local
```

## Procedure

1. Write the trigger file with the appropriate command:
   ```bash
   echo "update" > /app/store/deploy.trigger
   ```
   or
   ```bash
   echo "local" > /app/store/deploy.trigger
   ```

2. Inform the user that the update has been triggered and Andy will be back in ~30-60 seconds.

3. Note: Andy will go offline during the restart. The conversation will continue automatically once the container comes back up.

## Important notes

- The watcher checks for the trigger file every 5 seconds
- After writing the trigger, Andy will stop responding briefly while Docker rebuilds and restarts
- If the user asked to update from GitHub, `git pull` will run first, then Docker rebuild
- If the user asked for local restart, only Docker rebuild happens (faster, ~20 seconds)
