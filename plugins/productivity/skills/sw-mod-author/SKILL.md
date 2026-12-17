---
name: sw-mod-author
description: "Write a SpecWithCode Mod (a sandboxed panel, sidebar count, palette command or toast) and propose it from chat with the studio-code mod_propose tool, so the person approves it on a card. Use when the user asks to build a panel, add a sidebar panel showing their open PRs, make a mod, or build a custom dashboard or status widget inside SpecWithCode. Covers when a mod fits versus an html_render page, least permissions, the manifest and register.js API, limits, project-shared mods and the fallback for apps without mod_propose."
metadata:
  version: "1.0.0"
  category: productivity
  tags: specwithcode, mods, panel, dashboard, sidebar, ui, studio-code, mod_propose
---

# sw-mod-author

A SpecWithCode Mod is one folder: `mod.json` plus one plain-JavaScript `register.js`. It runs sandboxed in every window of the machine after a person approves its exact contents. You write it and propose it; the person approves it. Full API, permissions, shapes and a worked example: [references/api.md](references/api.md). Read it before writing code. Parts marked **pending** there (`mod_propose`, its card, panes as right-panel tabs) arrive in the next app release.

## 1. Decide whether a mod fits

| Request | Answer |
|---|---|
| A pane, sidebar count, palette command or toast built from read-only summaries: sessions, SpecWeave progress, provider quota, Git and pull request state, artifact titles of the open session | A mod. Continue. |
| Rich or interactive charts, free HTML, CSS, images, a one-off report | An `html_render` page instead (the person can pin it beside the chat where the app offers Pin to side panel). A mod draws only `Box`, `Text`, `Button`, `Badge`, `Progress`, `Sparkline` and `Table`. |
| Network calls (GitHub API, a URL, a webhook), reading or writing files, running commands, sending messages, starting turns, answering approvals, changing settings, PR review comments or diffs | Not possible in a mod: the sandbox blocks network and none of those calls exist. Say so plainly and offer the closest thing that is possible, such as a `git:read` pane with pull request state and checks, or an agent task or `html_render` page for the rest. |

Never promise a mod can do something its permissions do not expose.

## 2. Ask for the least permissions

Pick only what the mod reads (details in `references/api.md`):

| Permission | Lets the mod see |
|---|---|
| `threads:read` | Session titles, project names, state and attention |
| `threads:open` | Open a session, only right after the person used the mod |
| `specweave:read` | Increment titles, criteria, task titles and progress |
| `usage:read` | Per provider: a name from its kind (never the person's label), signed in or not, percent used and reset per quota window |
| `git:read` | Per project: branch, ahead/behind as last fetched, changed-file count, linked pull requests' number, title, state and checks, a count of unread ones; never fetches |
| `artifacts:read` | Titles and kinds of what the open session produced; its title only with `threads:read` |

A mod that only draws its own UI needs `"permissions": []`.

## 3. Write the folder

- `mod.json`: `name` (equal to the folder; lowercase letters, digits, dashes), `version`, one-line `description`, `"main": "./register.js"`, `permissions`.
- `register.js`: `export function register(on) { ... }`. One file, no imports, under 256 KB, no top-level `await`, no `document`, `window`, `fetch`, `XMLHttpRequest` or `WebSocket`. Timers work. Build UI with the global `h(type, props, ...children)`.
- Prefer the data events (`git.changed`, `usage.changed`, `artifacts.changed`, `threads.changed`, `specweave.changed`): keep the latest summary in a variable and draw from it; open panes redraw after every event. Use `$.git.summary()`, `$.usage.summary()`, `$.artifacts.list()` for an on-demand refresh.
- Respect the limits: 400 nodes and 12 levels per tree, 2,000 characters per text and 8,000 in total, 4 panes, 16 commands, 8 stats, 40-character status, 3 toasts per 10 seconds, 12 table columns. Slice long lists, clip each text, and say how many more there are; budget for the longest values a summary allows (25 table rows of clipped text is safe), since a full Git summary can carry tens of thousands of characters. A tree over a limit, or with an unknown element, is not drawn at all.

## 4. Propose it

Call the `studio-code` MCP tool `mod_propose` (pending; see section 6 when it is missing):

```json
{ "name": "pr-radar", "manifest": { ...mod.json... }, "source": "<register.js text>", "scope": "machine" }
```

Use `scope: "machine"`; `"project"` is not available yet. Status `"invalid"` returns `problems`: nothing was written and no card shown, so fix them and call again. Status `"asked"` means a card is waiting: end your turn, and the person's answer arrives as your next message.

Then tell the person, in plain words:

- an approval card is waiting in this thread, showing the mod's description, each permission, the SHA-256 and the source;
- what each permission lets the mod see (one line each, from the table above);
- that nothing runs until they press Approve, from the desktop app or a paired window or phone (a window opened with the service's startup link cannot approve), and that editing the files later pauses the mod until they approve again.

## 5. Rules you never break

- Never say the mod is approved, installed or running until the person's answer says so.
- Never try to approve it yourself: no answering the card, no `studio_pending_request_respond` on it (it refuses the card anyway), no editing `mod-approvals.json`. Only a person's own session can approve, also under Full access.
- Never add network, file or action code, or try to work around the sandbox.

## 6. Apps without `mod_propose`

If the `studio-code` server has no `mod_propose` tool, write the folder to `<studio home>/userdata/mods/<name>/` (the path `specweave-studio mods list` prints). Tell the person to run `specweave-studio mods validate <folder>`, check the hash and approve it in **Settings > Mods** from the desktop app or a paired window or phone. On an app older than Mods v1.1, use only `threads:read`, `threads:open`, `specweave:read` and `Box`, `Text`, `Button`: `mods validate` rejects permissions it does not know.

## 7. Sharing with the team

Project-shared mods (`<project>/.specweave/mods/<name>/`, committed with the project) are pending a later release. Until then, commit the folder anywhere convenient and have each teammate copy it into their own mods folder and approve it. Either way each person approves the exact hash on their own machine; approvals never sync between machines or people.
