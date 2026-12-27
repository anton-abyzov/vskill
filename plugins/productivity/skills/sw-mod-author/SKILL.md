---
name: sw-mod-author
description: "Write a Persi mod (a sandboxed pane beside the chat, a sidebar count, a palette command, a toast or a window scene) and propose it from chat with the studio-code mod_propose tool, so the person approves it on a card. Use when the user asks to build a panel, add a pane showing their open PRs, put a count in the sidebar, make a mod, or build a custom dashboard or status widget inside Persi. Covers when a mod fits versus an html_render page, least permissions, the manifest and register.js API, limits, starter names, the approval card and installing by hand."
metadata:
  version: "1.0.0"
  category: productivity
  tags: persi, mods, panel, dashboard, sidebar, ui, studio-code, mod_propose
---

# sw-mod-author

A Persi mod is one folder: `mod.json` plus one plain-JavaScript `register.js`. It runs sandboxed in every window of the machine after a person approves its exact contents. You write it and propose it; the person approves it. The API, permissions, result shapes, limits and a checked example are in [references/api.md](references/api.md). Read it before writing code.

## 1. Decide whether a mod fits

| Request | Answer |
|---|---|
| A pane, sidebar count, palette command, toast or the winter window scene, built from read-only summaries: sessions, SpecWeave progress, provider usage, Git and pull request state, artifact titles of the open session | A mod. Continue. |
| Rich or interactive charts, free HTML, CSS, images, a one-off report | An `html_render` page instead. A mod draws only `Box`, `Text`, `Button`, `Badge`, `Progress`, `Sparkline` and `Table`, and never supplies a color, size, style, image or link. |
| Network calls (an API, a URL, a webhook), reading or writing files, running commands, storage, sending messages, starting turns, answering approvals, changing settings, review comments or diffs | Not possible in a mod: the sandbox blocks the network and none of those calls exist. Say so plainly and offer the closest thing that is possible, such as a `git:read` pane with pull request state and checks, or an agent task or `html_render` page for the rest. |

Never promise a mod can do something its permissions do not expose.

## 2. Ask for the least permissions

| Permission | Lets the mod see |
|---|---|
| `threads:read` | Session titles, project names, state and what each waits for; never messages |
| `threads:open` | Open a session, only within 5 seconds of the person using the mod |
| `specweave:read` | Increment titles, status, acceptance criteria, task titles and progress, last verify result |
| `usage:read` | Per provider: a name from its kind (never the person's label), signed in or not, percent used and reset time per limit |
| `git:read` | Per project on the machine: title, branch, ahead and behind as last fetched, changed-file count, linked pull requests' number, title, state and checks; never fetches |
| `artifacts:read` | Titles and kinds of what the open session produced; its title only with `threads:read` |

A mod that only draws its own commands, status, toasts, pane or scene needs no permissions: leave `permissions` out or pass `[]`.

## 3. Pick a name

Lowercase letters, digits and dashes, starting with a letter, at most 64 characters. `mod_propose` refuses the name of a bundled starter: `quota-gauge`, `needs-me`, `pr-radar`, `headroom`, `morning-brief`, `focus-timer`, `new-year`. When the person asks for a mod called like one, choose another name (`my-focus-timer`, `team-pr-radar`), say which name you used and why, and mention the starter can be approved as it is in **Settings > Mods** if that is all they wanted.

## 4. Write the two files

- `mod.json`: `name`, `version` (`0.1.0`), one-line `description` (up to 200 characters), `"main": "./register.js"`, `permissions`.
- `register.js`: `export function register(on) { ... }`, a named export and never `export default`. One file, no imports, at most 256 KB, no top-level `await`, no `document`, `window`, `fetch`, `XMLHttpRequest` or `WebSocket`, no storage. Timers work. Build UI with the global `h(type, props, ...children)`.
- Follow the data events (`threads.changed`, `specweave.changed`, `usage.changed`, `git.changed`, `artifacts.changed`): keep the latest summary in a variable and draw from it. Open panes redraw after every event and every press. Say something useful before any data arrives.
- Stay inside the limits: 400 nodes and 12 levels per tree, 8,000 characters of text per tree, 4 panes, 16 commands, 8 stats, 40-character status, 3 toasts per 10 seconds, 12 table columns. A tree over a limit, or with an unknown element, is not drawn at all: the pane shows "Nothing to show yet." Slice every list, clip every text yourself and add an "N more" line. Budget for the longest data a summary can carry, not for a typical day.
- Start from the closest of the 21 example mods listed in `references/api.md`.

## 5. Propose it

Call the `studio-code` MCP tool `mod_propose` from a live turn of a Persi thread:

```json
{ "name": "failed-runs", "manifest": { "name": "failed-runs", "version": "0.1.0", "description": "...", "main": "./register.js", "permissions": ["threads:read"] }, "source": "<register.js text>", "scope": "machine" }
```

`scope` is always `"machine"`: `"project"` returns an error because project-shared mods are not available yet.

| `status` | Meaning | What you do |
|---|---|---|
| `invalid` | `problems` says why. Nothing was written and no card is shown. Also the answer for a starter's name, and for a new name on a machine that already holds 32 local mod folders | Fix the problems (or pick another name) and call again |
| `asked` | The mod is saved as pending and a card waits in this thread. `replaced` is present when an approved mod of that name is now paused | Tell the person (below), then end your turn. Their answer arrives as your next message |
| `unchanged` | These exact contents are already approved on this machine. No card | Say it is already approved and running |

After `asked`, tell the person in plain words:

- an approval card is waiting in this thread, showing the mod's description, each permission in words, the SHA-256 of its files and its source;
- what each permission lets the mod see (one line each, from the table above);
- that nothing runs until they press **Approve** themselves, and that a later edit to the files pauses the mod until they approve again.

The answer is your next message. Read all of it: "Approve. The ... mod is approved at these contents and runs ..." means it runs; "Approve, but nothing was approved: ..." means it does not; "Decline. ..." means nothing runs. An error that says the mod was saved but its card could not be shown means no card exists: point the person to **Settings > Mods**.

## 6. Rules you never break

- Never say the mod is approved, installed or running until the person's answer says it is approved (or the status is `unchanged`).
- Never try to approve it: do not answer the card, do not call `studio_pending_request_respond` on it (it refuses the card), do not edit `mod-approvals.json`. Only a person can approve, from the app on that machine or a window, phone or device they paired with it. No agent, routine, command line or Full access setting can.
- Never add network, file, storage or action code, or try to work around the sandbox.
- Never propose under a starter's name, and never write a folder with a starter's name into the mods folder: it hides the starter.

## 7. Changing a mod

Propose the full new contents under the same name. The earlier card in this thread closes, an approved mod is paused ("Changed, paused") and a new card asks for the new hash. Approval is always for the exact hash on the card: if the files change after the card is shown, nothing is approved and the card says so, and you propose again.

## 8. Without `mod_propose`, and sharing

If the `studio-code` server has no `mod_propose` tool, write the folder to `<studio home>/userdata/mods/<name>/` (**Settings > Mods** shows the folder's path). Tell the person to run `specweave-studio mods validate <folder>`, compare the hash and approve it in **Settings > Mods**.

A mod is installed per machine. To share one, commit the folder anywhere convenient; each teammate copies it into their own mods folder, or asks their agent to propose it, and approves it on their own machine. Approvals never travel between machines or people.
