---
name: typescript-workspace-config
description: Keeps TypeScript projects consistent: strict compiler options, path aliases and workspace references.
---

# typescript-workspace-config

## TypeScript & Workspace Config Check

TypeScript & Workspace Config Check: run `node .agents/skills/typescript-workspace-config/scripts/check-tsconfig.mjs --json` before any task.
If the skill lives under `.claude/skills` or `.cursor/skills`, run the same script from there.
The check reads `tsconfig.json` and reports compiler strictness. It does not change files.

## Guidance

- Prefer `strict: true` and `noUncheckedIndexedAccess`.
- Keep path aliases in one `tsconfig.base.json`.
