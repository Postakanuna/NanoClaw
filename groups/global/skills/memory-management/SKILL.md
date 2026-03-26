---
name: memory-management
description: How to use Andy's memory tools effectively. Use when the user asks: remember, forget, what do you know about me, search memory, запомни, забудь, что ты знаешь обо мне, поиск памяти, память, воспоминания.
---

# Memory Management Skill

Andy has a persistent semantic memory system with three tiers:
- ⚪ **peripheral** — new facts, accessed rarely
- 🔵 **working** — accessed 3+ times, actively used
- ⭐ **core** — accessed 10+ times or manually promoted, always recalled

## Available tools

### search_memory
Search for specific facts Andy has stored.
```
search_memory({ query: "user's programming preferences", limit: 5 })
```

### forget
Remove facts from memory. **Always use dry_run=true first to preview what will be deleted.**
```
forget({ query: "old job information", dry_run: true })   ← preview first
forget({ query: "old job information", dry_run: false })  ← then confirm
```

### memory_stats
Get overview of all stored memories.
```
memory_stats({ userId: "<chat_id>" })
```

### promote_memory
Manually promote a fact to core tier so it's always recalled.
```
promote_memory({ memoryId: "<id>" })
```

## When the user says "remember X"
1. Acknowledge you've noted it
2. The memory system will auto-capture it from the conversation
3. No need to manually call a tool — capture happens automatically after each response

## When the user says "forget X"
1. Use `search_memory` to find the relevant facts
2. Use `forget` with `dry_run=true` to preview
3. Show the user what will be deleted
4. Use `forget` with `dry_run=false` only after confirmation

## When the user asks "what do you know about me?"
1. Use `memory_stats` to get the count and tiers
2. Use `search_memory` with broad queries to surface key facts
3. Present findings organized by category (preferences, work, personal, etc.)
