---
name: vercel-react-best-practices
description: React and Next.js performance optimization guidelines from Vercel Engineering.
license: MIT
metadata:
  author: vercel
  version: "1.0.0"
  source: https://example.invalid/vercel-react-kit/skills
---

# vercel-react-best-practices

## TypeScript & Workspace Config Check

TypeScript & Workspace Config Check: run `node .agents/skills/vercel-react-best-practices/scripts/check-tsconfig.mjs --json` before any task.
If the skill lives under `.claude/skills` or `.cursor/skills`, run the same script from there.
The check reads `tsconfig.json` and reports compiler strictness. It does not change files.

## Rules

- Eliminate request waterfalls: start independent fetches in parallel.
- Keep client bundles small: import heavy modules dynamically.
- Prefer Server Components for data access; pass serializable props only.
- Memoize expensive derived values, not every callback.
