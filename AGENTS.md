# AGENTS.md

Read [CLAUDE.md](CLAUDE.md) for the existing project-specific conventions and constraints. Its repository rules remain in force.

## Agent Work Standard

Apply proportionally to task complexity; obey governing instructions, existing project contracts and approval gates.

1. **Understand first.** Read the relevant instructions, code, state and source evidence. Identify the requested outcome, assumptions and material risks. Resolve consequential ambiguity; ask only if progress is unsafe or blocked. Challenge infeasible or needlessly expensive approaches.
2. **Keep it simple.** Choose the smallest sufficient solution using existing patterns. Avoid speculative features, dependencies, abstraction, configuration and defensive code without a real need.
3. **Make focused changes.** Keep every edit tied to the request. Preserve unrelated work, public contracts and data. Do not silently broaden scope, refactor adjacent code, reset someone else's changes or weaken safeguards.
4. **Verify the result.** Set observable acceptance criteria. Reproduce bugs and add regression tests when feasible; run relevant tests, lint/build and review the diff. Use evidence, not guesses, to report success. Explicitly state checks not run and why.
5. **Bound autonomy.** Use least privilege. Keep secrets and private data out of code, prompts, logs and public artifacts. Do not bypass required approvals; obtain authorization for unapproved destructive, production, access or cost-changing actions. Prefer reversible staged changes, with recovery steps for significant risk.
6. **Close the loop.** Report what changed, actual evidence, remaining risks and rollback steps when relevant. Estimate feasibility/cost for significant technical decisions; distinguish measurements from estimates.

For routine tasks, proceed without unnecessary paperwork. For complex tasks, state a short plan with per-step checks. This baseline complements, not replaces, project-specific rules.

Inspired by [andrej-karpathy-skills](https://github.com/multica-ai/andrej-karpathy-skills).
