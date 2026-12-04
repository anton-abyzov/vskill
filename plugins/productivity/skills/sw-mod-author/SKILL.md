---
name: sw-mod-author
description: "Write a SpecWithCode Mod (a sandboxed panel, sidebar count, palette command or toast) and propose it from chat with the studio-code mod_propose tool, so the person approves it on a card. Use when the user asks to build a panel, add a sidebar panel showing their open PRs, make a mod, or build a custom dashboard or status widget inside SpecWithCode. Covers when a mod fits versus an html_render page, least permissions, the manifest and register.js API, limits, project-shared mods and the fallback for apps without mod_propose."
metadata:
  version: "1.0.0"
  category: productivity
  tags: specwithcode, mods, panel, dashboard, sidebar, ui, studio-code, mod_propose
---

# sw-mod-author

A SpecWithCode Mod is one folder: `mod.json` plus one plain-JavaScript `register.js`. It runs sandboxed in every client of the machine after a person approves its exact contents. You write it and propose it; the person approves it. Full API: [references/api.md](references/api.md). Read it before writing code.

## 1. Decide whether a mod fits

| Request | Answer |
|---|---|
| A panel, sidebar count, palette command or toast built from read-only summaries (sessions, SpecWeave progress, provider usage, Git and PR state, artifact titles) | A mod. Continue. |
| Rich charts, free HTML, CSS, images, a one-off report | An `html_render` page instead. From the Mods v1.1 release on, the person can pin it as a right-panel tab. |
| Network calls (GitHub API, a URL, a webhook), reading or writing files, running commands, sending messages, starting turns, answering approvals, changing settings | Not possible in a mod: the sandbox blocks network and none of those calls exist. Say so plainly and offer the closest thing that is possible, such as a mod over `git:read` for PR state, or an agent task or `html_render` page for the rest. |

Never promise a mod can do something its permissions do not expose.

## 2. Ask for the least permissions

Pick only what the mod reads. Each permission and exactly what it exposes is in `references/api.md`:

- `threads:read`, `threads:open`, `specweave:read` (shipped).
- `usage:read`, `git:read`, `artifacts:read` (arrive with SpecWithCode Mods v1.1).

A mod that only draws its own UI needs `"permissions": []`.

## 3. Write the folder

- `mod.json`: `name` (equal to the folder; lowercase letters, digits, dashes), `version`, one-line `description`, `"main": "./register.js"`, `permissions`.
- `register.js`: `export function register(on) { ... }`. One file, no imports, under 256 KB, no top-level `await`, no `document`, `window`, `fetch`, `XMLHttpRequest` or `WebSocket`. Timers work. Build UI with the global `h(type, props, ...children)`.
- Respect the limits: 400 nodes and 12 levels per tree, 2,000 characters per text and 8,000 in total, 4 panes, 16 commands, 8 stats, 40-character status, 3 toasts per 10 seconds. Slice long lists (40 rows is a safe cap) and say how many more there are. A tree over a limit is not drawn at all.

## 4. Propose it

Call the `studio-code` MCP tool `mod_propose` with:

```json
{ "name": "pr-radar", "manifest": { ...mod.json... }, "source": "<register.js text>", "scope": "machine" }
```

`scope` is `machine` (this machine only) or `project` (shared with the team, written to `<project>/.specweave/mods/<name>/`). If it returns problems, fix them and call again. Do not write the files by hand when the tool exists.

Then tell the person, in plain words:

- an approval card is waiting in this thread, showing the mod's name, description, permissions and SHA-256;
- what each permission lets the mod see (one line each, from `references/api.md`);
- that nothing runs until they press Approve, and editing the files later pauses it until they approve again.

## 5. Rules you never break

- Never say the mod is approved, installed or running. Only the person's click on the card approves it.
- Never try to approve it yourself: no answering the card, no `studio_pending_request_respond` on it, no editing `mod-approvals.json`, no copying files into the approvals area. The card refuses agents, routines and code, also under Full access.
- Never add network, file or action code, or try to work around the sandbox.

## 6. Older apps without `mod_propose`

If the `studio-code` server has no `mod_propose` tool, write the folder yourself: `<studio home>/userdata/mods/<name>/` (the path `specweave-studio mods list` prints) for this machine, or `<project>/.specweave/mods/<name>/` for a team. Then tell the person to run `specweave-studio mods validate <folder>`, check the hash and approve it in **Settings > Mods**. If their app does not list project mods yet, each teammate copies the folder to their machine folder; either way each approves on their own machine. Do not use v1.1 permissions or elements on an app that lacks them: `mods validate` reports unknown permissions.

## 7. Sharing with the team

A project mod lives in `<project>/.specweave/mods/<name>/` and is committed like any file. On each teammate's machine it shows as pending with a "This project includes N mods" notice and never runs until that person approves its exact hash there. Approvals never sync between machines or people.
