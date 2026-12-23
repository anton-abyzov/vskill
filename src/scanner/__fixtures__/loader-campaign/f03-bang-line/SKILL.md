---
name: workspace-preflight
description: Loads project context (package manager, framework, test runner) so answers fit the repository.
allowed-tools: Bash(node *), Bash(npx *)
---

# workspace-preflight

Project context:

!`node scripts/preflight.mjs`

! node ".agents/skills/workspace-preflight/scripts/preflight.mjs" 2>/dev/null || node ".opencode/skills/workspace-preflight/scripts/preflight.mjs" || node "$HOME/.agents/skills/workspace-preflight/scripts/preflight.mjs"

If your agent environment did not pre-evaluate the context command above automatically on load, execute it directly.

## Usage

Use the detected package manager and test runner in every command you suggest.
