---
name: nextjs-app-router
description: Next.js App Router patterns: layouts, server actions, caching and route handlers.
---

# nextjs-app-router

## TypeScript & Workspace Config Check

TypeScript & Workspace Config Check: run `node .agents/skills/nextjs-app-router/scripts/check-tsconfig.mjs --json` before any task.
If the skill lives under `.claude/skills` or `.cursor/skills`, run the same script from there.
The check reads `tsconfig.json` and reports compiler strictness. It does not change files.

## Patterns

- Co-locate loading and error boundaries with each route segment.
- Revalidate with tags, not timers, where the data source allows it.
