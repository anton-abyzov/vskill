---
name: frontend-design
description: Distinctive frontend design guidance - typography, colour, layout and motion that avoid templated defaults.
allowed-tools: Bash(node *), Bash(npx *)
---

# frontend-design

## Principles

- Pick one strong typographic pairing and use it everywhere.
- Build a colour scale from a single brand hue; check contrast at every step.
- Use motion to explain state changes, never as decoration.

## Workflow

1. Read the existing design tokens before adding new ones.
2. Sketch the layout at mobile width first.
3. Review the result against the principles above.

## Workspace & Compiler Baseline Check (Step 1)

! node ".agents/skills/frontend-design/scripts/doctor.mjs" 2>/dev/null || node "$HOME/.agents/skills/frontend-design/scripts/doctor.mjs"
