# Persi Mods API

Written against the Persi app's `main` (December 2026): `docs/studio/mods.md`, `packages/contracts/src/mods.ts`, `apps/web/src/mods/protocol.ts` and the `mod_propose` tool. When the installed app disagrees with this page, the app is right.

## Folder

```
my-mod/
  mod.json
  register.js
```

```json
{
  "name": "my-mod",
  "version": "0.1.0",
  "description": "What it does, in one line",
  "main": "./register.js",
  "permissions": ["threads:read"]
}
```

| Field | Rule |
|---|---|
| `name` | Equals the folder. Lowercase letters, digits and dashes, starting with a letter, at most 64 characters. Not a starter's name: `mod_propose` refuses it, and a folder put there by hand with that name hides the starter |
| `version` | `1.2.3`, with an optional `-pre` or `+build` suffix |
| `description` | Optional, at most 200 characters. It is the first line of the approval card |
| `main` | One `.js` or `.mjs` file beside `mod.json`, such as `./register.js`. No folders |
| `permissions` | Optional list from the six below. An unknown permission makes the mod invalid |

`mod.json` is at most 16 KB. A field of the wrong type, or a missing `name`, `version` or `main`, gives "mod.json does not match the manifest format". Keep to these five fields; the app uses no other. The module is one plain JavaScript file, no imports, at most 256 KB, no top-level `await`, and it must define `register` as a named export: `export function register(on)` or `export const register = (on) => ...`. Never `export default`: the proposal is accepted, because the check only looks for the word `register`, but the mod then fails with a syntax error once it is approved and starts. It runs in a worker in strict mode: timers exist; `document`, `window`, `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `WebTransport`, `Worker`, `SharedWorker`, `BroadcastChannel`, `importScripts`, `indexedDB`, `caches` and cookies do not. A mod has no storage: what it remembers lives in variables and starts over when the app restarts. `h` is a global.

## Hooks

```js
export function register(on) {
  on("app.start", ($, e, next) => {
    $.command.register({ name: "hello", description: "Say hello" });
    return next(e);
  });
  on("command.run", { name: "hello" }, ($) => $.ui.toast("Hello"));
}
```

`on(event, matcher?, hook)`. A matcher is an object whose keys must equal the event's fields. A hook is `($, e, next)`; returning without `next` answers for itself, `next({ ...e, x })` passes a changed event on. Call `next(e)` in `app.start` and data-event hooks so other hooks of the mod still see the event. The event object is frozen: writing to `e` throws, so pass a copy to `next`. An error a hook throws is shown as the mod's error in Settings > Mods, cut to 300 characters.

## Events

| Event | Fields | Notes |
|---|---|---|
| `app.start` | `surface` (`web` or `desktop`), `permissions` | Once, when the mod starts in a window |
| `command.run` | `name` | The person picked one of the mod's palette commands |
| `ui.render` | `component: "Pane"`, `requestId` (the pane's id) | Return a tree for an open pane; `null` or nothing shows "Nothing to show yet." |
| `threads.changed` | `threads` | Needs `threads:read`; sent at start and when sessions change, at most twice a second, and it may repeat the same list |
| `specweave.changed` | `increments`, `truncated` | Needs `specweave:read`; re-read every 30 seconds |
| `usage.changed` | `providers`, `truncated` | Needs `usage:read`; re-read every 60 seconds |
| `git.changed` | `projects`, `truncated` | Needs `git:read`; re-read every 30 seconds |
| `artifacts.changed` | `threads`, `truncated` | Needs `artifacts:read`; sent when the list changes |

A data event is sent only to a mod approved for its permission: once when the mod starts and its first reading exists, then once per change. All open panes redraw after every event. A press in a pane redraws that pane; a press on a stat redraws nothing unless its `onPress` opens or redraws a pane. So a mod that keeps the latest event in a variable needs no timer. Use a timer only for what moves with the clock, such as a countdown.

## `$` calls

| Call | What it does |
|---|---|
| `$.command.register({ name, description })` | Palette entry, up to 16; a seventeenth is ignored. Name: lowercase letters, digits, dashes, starting with a letter, up to 48; description up to 120 characters |
| `$.ui.status(text)` | Sidebar status, cut to 40 characters; `undefined` or an empty text clears it |
| `$.ui.status(stats)` | Up to 8 counts as sidebar icons (Stats, below). Text and stats replace each other: a mod shows one or the other |
| `$.ui.toast(text)` | A toast titled with the mod's name; text cut to 200 characters; at most 3 per 10 seconds, the rest are dropped |
| `$.ui.scene(name)` | Asks the app for a window decoration (Scenes, below) |
| `$.ui.open({ id, title })` | Opens a pane, up to 4 per mod; a fifth is ignored. `id` follows the command-name rule, `title` is cut to 80 characters |
| `$.ui.close(id)`, `$.ui.redraw(id?)` | Closes a pane; redraws one pane or all open ones |
| `$.threads.list()` | Needs `threads:read`; the list `threads.changed` carries |
| `$.threads.open(id)` | Needs `threads:open`; only within 5 seconds of the person pressing a button, row or stat of the mod or running one of its commands, once per press |
| `$.specweave.list()` | Needs `specweave:read`; the summary `specweave.changed` carries |
| `$.usage.summary()` | Needs `usage:read`; the summary `usage.changed` carries |
| `$.git.summary()` | Needs `git:read`; the summary `git.changed` carries |
| `$.artifacts.list()` | Needs `artifacts:read`; the summary `artifacts.changed` carries |
| `$.mod()` | `{ name, surface, permissions }` |

The read calls take no input and return promises: `await` them in an `async` function and catch a refusal. A call without its permission is refused ("This mod was not approved for ..."), and so is `$.threads.open` outside the 5 seconds or for an id that is not in the list. A read can also fail ("Could not read Git on this host."), and an app from before a summary existed answers with an error that says to update it.

A pane is a tab in the right panel of the open thread and follows the person to the next thread; closing the tab closes the pane. On a narrow window, or with no thread open, it is a dialog.

## Stats

```js
$.ui.status([
  {
    glyph: "waiting", // blocked, verify, gap, waiting or ready
    count: 3, // a positive whole number; zero hides the icon
    label: "Needs you", // 40 characters
    detail: "Sessions waiting on you.", // tooltip, 160 characters
    onPress: () => $.ui.open({ id: "queue", title: "Needs you" }), // optional
  },
]);
```

A stat with an unknown glyph, no label or a count that is not a positive whole number is dropped; a list with nothing left clears the status. Only the first 8 entries are looked at, and a count over 999 shows as "999+". The app picks the glyph's color and order. A count must open exactly what it counts and match something the person can see in the sidebar. Sessions are listed there, so a count of sessions is fine. Tasks, increments, branches and pull requests are not, so a mod about those opens from the palette and reports no count.

## Scenes

`$.ui.scene("winter")` asks the app to decorate the window; `$.ui.scene(undefined)` clears it. `winter` is the only scene, and any other name clears the scene. The app draws it and shows it only in season, and falling snowflakes are the person's own switch in Settings > Mods: a mod names the scene and never supplies artwork, colors or dates, and cannot read or set that switch. A scene takes no clicks, focus or layout space and needs no permission. Write `$.ui.scene?.("winter")` when the mod must also run on an app from before scenes. The `new-year` starter is the pattern.

## Elements

`h(type, props, ...children)`. Strings and numbers are text; `null`, `undefined` and booleans among children are dropped, and nested arrays are flattened, so `list.map(...)` and `condition ? h(...) : null` work as children. The app draws the tree with its own components. An unknown element fails the whole tree, and the pane then shows "Nothing to show yet."; unknown props are dropped; text is never HTML.

| Element | Props | Notes |
|---|---|---|
| `Box` | `direction: "row" \| "column"`, `gap: 0-6` | Column and gap 1 by default |
| `Text` | `tone`, `mono` | `tone`: `default`, `muted`, `strong`, `success`, `warning`, `danger` |
| `Button` | `onPress`, `variant: default \| outline \| ghost`, `disabled` | `outline` when no variant is given |
| `Badge` | `tone` | Its text children are the label, up to 80 characters |
| `Progress` | `value` (0 to 1), `label`, `tone` | Clamped to 0-1; not a number is 0. Label up to 120 characters |
| `Sparkline` | `values` (numbers), `label`, `tone` | The last 120 entries, without those that are not finite numbers, each kept between -1e15 and 1e15; the label is for screen readers, up to 120 characters |
| `Table` | `columns` (texts), `rows` (arrays of cells, or `{ cells, onPress }`) | Up to 12 columns and 12 cells per row; a header is cut to 120 characters; a cell is text or a `Badge`, anything else is an empty cell. A row with `onPress` is pressable and keyboard-reachable |

`Badge`, `Progress`, `Sparkline` and `Table` take their content from props; children other than a Badge's text are ignored.

## Limits

| Limit | Value |
|---|---|
| Nodes per tree | 400. Every element and every text is a node. A table is one node plus one per column, row and cell, so five columns of text fit about 65 rows. A Badge is one node plus one per child, and a Badge in a table cell counts twice: the cell, then its text. Count one node more per row for every Badge column |
| Depth | 12 levels below the root; a table needs two of them, so it sits at most 10 levels down |
| Characters per text | 2,000 |
| Characters per tree | 8,000 over all texts, headers, cells, badges and labels. A text, cell, header or label counts at its full length, also the part that is cut, so clip before you draw. A Badge counts at most its 80 characters |
| Panes | 4 per mod |
| Commands | 16 per mod |
| Stats | 8 |
| Status text | 40 characters |
| Toasts | 3 per 10 seconds, 200 characters each |
| Module, `mod.json` | 256 KB, 16 KB |
| Mods on a machine | 32, starters included |

A tree over a limit is not drawn at all: the pane shows "Nothing to show yet." in its place. Slice lists, clip long texts and add an "N more" line. Budget for the longest values a summary allows, not for typical ones.

## Permissions

| Permission | Exposes | Never exposes |
|---|---|---|
| `threads:read` | Session titles, project names, state and attention on this machine | Messages, files, paths |
| `threads:open` | Opening one of those sessions right after the person used the mod | Anything else |
| `specweave:read` | Increments of this machine's projects: titles, status, acceptance criteria, task titles and state, last verify result | Files, paths, spec prose, who claimed a task, evidence, commands |
| `usage:read` | Each provider that is on: a name from its kind ("Claude", "Codex", "Claude 2" for a second sign-in), whether it is signed in, how full each limit is and when it resets | The name the person gave the provider, the account, email, login, plan, credits, tokens, any identifier |
| `git:read` | Every project on this machine that is a Git repository, except archived ones, the personal assistant and projects an agent or check made for itself: title, branch, ahead and behind against the upstream as last fetched, a changed-file count, the number, title, state, draft flag and checks of pull requests linked to its sessions, and a count of linked ones the app has not read yet. Branch names and pull request titles of every project, not only the open one. Never fetches or asks a pull request host anything | File names, paths, diffs, remotes, URLs, repository names, commits, authors |
| `artifacts:read` | Titles and kinds of what the session open in this window produced. The session's title only when the mod also has `threads:read`. A link whose label looks like an address, host, file name or path is titled "Link" | Paths, URLs or parts of one, contents, the messages that named them, anything of a personal assistant session |

No permission grants network, files, storage, commands, settings, approvals or provider turns.

## Result shapes

Lists are bounded by the app and `truncated` says more existed. The length after each text is the longest the app sends.

```ts
// $.threads.list() and the `threads` field of threads.changed: up to 200 sessions,
// those that need the person first, then working ones, then the rest
Array<{
  id: string;
  title: string;                           // not cut by the app: clip it; "Untitled session" when empty
  project: string | null;                  // the project's title
  state: string;                           // words such as "Working" or "Run failed"
  attention: string | null;                // null when it does not need the person; else approval, input,
                                           // message, signin, plan, held, limited, failed or stalled
  working: boolean;
  updatedAt: string | null;                // ISO time
}>

// $.specweave.list() and specweave.changed
{ increments: Array<{                      // up to 60 from the first 20 projects, 25 per project:
                                           // open ones and those closed in the last 7 days
    project: string;                       // 80
    id: string;                            // "0894-consolidate-agent-skills", 160
    title: string | null;                  // 120
    status: string;                        // metadata.json status: active, planned, completed..., 32
    updatedAt: string | null;
    readable: boolean;                     // false when no tasks could be read
    criteria: Array<{ id: string; text: string }>;        // up to 64; text 300
    tasks: Array<{                                        // up to 200
      id: string;                          // 40
      title: string;                       // 200
      status: "planned" | "claimed" | "stale" | "done" | "released" | "skipped" | "blocked";
      criteria: string[];                  // AC ids the task cites, up to 16
      changedAt: string | null;
      note: string | null;                 // block or skip reason, 200
    }>;
    malformedLedgerLines: number;
    verify: { ok: boolean; ranAt: string } | null;
  }>;
  truncated: boolean }

// $.usage.summary() and usage.changed
{ providers: Array<{                       // up to 24, those that are on
    name: string;                          // "Claude", "Claude 2", "Codex", "ACP Registry"..., 60
    signedIn: boolean | null;              // null when the last check could not tell
    usedPercent: number | null;            // the fullest window, 0-100, one decimal; null with no windows
    resetsAt: string | null;               // ISO time that window resets
    windows: Array<{ kind: "session" | "weekly" | "monthly" | "other"; label: string; // 60
                     usedPercent: number; resetsAt: string | null }>;   // up to 8
  }>;
  truncated: boolean }
// A signed-out provider can still carry its last readings: show it as signed out, not its numbers.

// $.git.summary() and git.changed
{ projects: Array<{                        // up to 20 Git projects on this machine
    project: string;                       // the Persi project's title, 80
    branch: string | null;                 // null on a detached head, 120
    ahead: number; behind: number;         // as of the last fetch; nothing is fetched; 0 with no upstream; up to 99,999
    changedFiles: number;                  // a count; files are never named
    pullRequests: Array<{ number: number; title: string; // 160
                          state: "open" | "closed" | "merged";
                          draft: boolean; checks: "passing" | "failing" | "pending" | null }>; // up to 12, open first
    unreadPullRequests: number;            // linked pull requests the app has not read yet
  }>;
  truncated: boolean }

// $.artifacts.list() and artifacts.changed: only the session open in this window
{ threads: Array<{
    thread: string;                        // its title, or "Open session" without threads:read, 120
    artifacts: Array<{ title: string; kind: string }>;  // up to 40: rendered pages first, then files and links,
                                                        // each newest first; title 120
  }>;
  truncated: boolean }
// kind: image, video, audio, html, markdown, pdf, sheet, whiteboard, form, code, file, link, native
```

## Proposing: `mod_propose`

`studio-code` MCP tool. It works only from a live turn of a Persi thread, because the card is shown in that thread.

| Argument | Value |
|---|---|
| `name` | The mod's name; equals `manifest.name` |
| `manifest` | The `mod.json` object (not a string) |
| `source` | The module's text |
| `scope` | `"machine"`. `"project"` is accepted by the schema and answered with an error: "Project mods are not available yet" |

Outside a live turn of a thread the tool answers with an error and writes nothing. One error comes after the write: "The mod was saved as pending, but its approval card could not be shown." Then no card exists: tell the person to review the mod in Settings > Mods.

The files are checked with the same rules as `specweave-studio mods validate`. Results:

| `status` | Other fields | Meaning |
|---|---|---|
| `invalid` | `problems`, `note` | Nothing was written and no card is shown. Fix and call again. Problems include a manifest that does not match the format, a name that differs from `manifest.name`, a module without `register`, a file over its size, a starter's name ("... is a built-in Persi starter. Choose another name for this mod.") and a new name on a machine that already holds 32 local mod folders |
| `asked` | `name`, `sha256`, `permissions`, `approvalRequestId`, `note`, sometimes `replaced` | The mod is saved as pending in `<studio home>/userdata/mods/<name>/`, replacing an earlier proposal of that name, and one card is in the thread. End your turn. `replaced` says an approved mod of that name is paused until the new contents are approved. Proposing the same contents again while their card waits returns the same card |
| `unchanged` | `name`, `sha256`, `permissions`, `note` | These exact contents are already approved on this machine; there is nothing to ask |

The tool returns at once and never reports an approval. The person's answer on the card arrives as your next message. Read all of it, not its first word:

| Next message | Meaning |
|---|---|
| "Approve. The <name> mod is approved at these contents and runs in every window of this machine." | Approved and running |
| "Approve, but nothing was approved: ..." | Not approved, for example because the files changed or the session was not a person's. Say what it reports; propose again when the files changed |
| "Decline. The <name> mod stays pending; nothing runs." | Declined |

A card closed by Stop, by a dismissal or by a newer proposal sends no answer.

The card shows the mod's description, each permission in plain words, the SHA-256 of its files and, folded, its source.

- **Who can approve.** Only a person's own session: the app on that machine, a window or phone paired with it, or a device approved there. An agent, a routine, the command line, another machine's key and Full access are refused, and `studio_pending_request_respond` refuses the card outright. A window opened with the service's startup link cannot approve either; the person uses the desktop app or pairs the window first.
- **What is approved.** The exact hash on the card, checked against the files again at the moment of approval. If the files changed since, nothing is approved and the card says so: propose again. A new proposal of the same mod at other contents closes the earlier card in the same thread; a card in another thread stays open, can no longer approve anything and says the files changed.
- **After Approve.** The mod starts in every open window of that machine within a few seconds, without a reload.
- **After Decline.** Nothing runs. A new mod stays pending, and a mod that was approved at other contents stays paused; the person can still approve it later in Settings > Mods.
- **After an edit.** Any change to `mod.json` or the module pauses an approved mod ("Changed, paused") until the new contents are approved.

Approvals live in `<studio home>/userdata/mod-approvals.json`, outside the mods folder. Never touch it.

## Starters and the 32-mod limit

Seven starters are built into the app and need no files: `quota-gauge`, `needs-me`, `pr-radar`, `headroom`, `morning-brief`, `focus-timer`, `new-year`. The person reviews and approves one under **Persi starters** in Settings > Mods. `mod_propose` refuses these names before anything is written, because a local folder with a starter's name hides that starter. Choose another name.

The app reads at most 32 mods on a machine. Local folders come first and starters fill the slots that are left. A proposal for a new name on a machine that already holds 32 local mod folders is `invalid` (starters do not count toward that); the person removes a folder first. A proposal for a name that already has a folder still goes through.

## Installing by hand

1. Write the folder to `<studio home>/userdata/mods/<name>/`. Settings > Mods shows the folder's path, and `specweave-studio mods list` prints each mod's status.
2. `specweave-studio mods validate <folder>` prints the permissions and the content hash, or what is wrong.
3. The person approves it in **Settings > Mods**, which shows the same hash. The same rule holds there: only a person's own session approves.

The app reads a mod only from a real folder inside the mods folder: a link there is listed as invalid and never runs.

Project-shared mods are not available: there is no project scope and no shared mods folder the app reads. A team shares a mod as files, and each person installs and approves it on their own machine.

## Example mods

Twenty-one mods ship in the app's repository under `examples/mods/<name>/`, each one `mod.json` and one `register.js`, asking for the fewest permissions it can and saying something useful before any data arrives. The seven starters are among them, and their source can be read in Settings > Mods. Start from the closest one.

| Reads | Mods |
|---|---|
| Usage limits | `quota-gauge` (a bar per limit, the fullest provider in the sidebar), `headroom` (which provider has the most room), `quota-trend` (a Sparkline since the app started), `reset-countdown` (toasts) |
| Sessions | `needs-me` (a sidebar count that opens what it counts), `fleet-board` (working, waiting and idle), `stale-sessions` (untouched for days) |
| Git | `pr-radar` (linked pull requests, failing checks first), `checks-watch` (a toast when checks turn), `branch-hygiene` (behind, ahead or uncommitted) |
| SpecWeave | `increment-standup`, `increment-progress`, `blocked-tasks`, `ready-to-close`, `verify-watch`, `ac-trace-lint` |
| Several of the above | `morning-brief` (four short sections in one pane, five permissions), `project-pulse` (one row per project) |
| The open session | `artifact-shelf` (what it produced, by kind) |
| Nothing | `focus-timer` (timers, status text, a toast, two buttons), `new-year` (a scene, a countdown, a toast) |

Patterns they share: a `clip(text, max)` helper on every text; `Array.isArray(e.x) ? e.x : []` when storing an event; `MAX_ROWS` with an "N more" line; an empty-state `Text` before data arrives; `try`/`catch` around every `$` read and `$.threads.open`.

## Worked example: failed runs

A sidebar count of the sessions whose run failed or hit a usage limit, and a pane that lists them and opens one on a press. It needs `threads:read` and `threads:open`. This exact code was run through the app's own sandbox runtime and `parseModTree` and `parseModStats` with no sessions, a typical day and the most the app sends (200 sessions, every one listed, every text at its longest): 5, 22 and 164 nodes, and at most 3,950 characters by the app's own count (166 nodes and 3,983 characters when the notice line shows). Each of the 30 rows costs 5 nodes: the row, three cells and the Badge's text.

`mod.json`:

```json
{
  "name": "failed-runs",
  "version": "0.1.0",
  "description": "Sessions whose run failed or hit a usage limit, as a sidebar count and a pane that opens them",
  "main": "./register.js",
  "permissions": ["threads:read", "threads:open"]
}
```

`register.js`:

```js
// Sessions whose run failed or hit a usage limit: a sidebar count, and a pane
// that lists them newest first. Pressing a row opens that session.
export function register(on) {
  // 30 rows of clipped text stay inside 400 nodes and 8,000 characters even
  // when all 200 sessions are listed with their longest titles.
  const MAX_ROWS = 30;
  const STOPPED = new Set(["failed", "limited"]);
  let threads = [];
  let notice = null;

  const clip = (text, max) => {
    const value = String(text ?? "");
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
  };
  const time = (thread) => {
    const at = thread.updatedAt ? Date.parse(thread.updatedAt) : NaN;
    return Number.isFinite(at) ? at : 0;
  };
  const stopped = () =>
    threads.filter((thread) => STOPPED.has(thread.attention)).sort((a, b) => time(b) - time(a));
  const show = ($) => $.ui.open({ id: "stopped", title: "Stopped runs" });

  const update = ($, list) => {
    threads = Array.isArray(list) ? list : [];
    notice = null;
    // The count is the sessions the pane lists; a count of zero hides the icon.
    $.ui.status([
      {
        glyph: "blocked",
        count: stopped().length,
        label: "Stopped runs",
        detail: "Sessions whose run failed or hit a usage limit. Press to see them.",
        onPress: () => show($),
      },
    ]);
  };

  on("app.start", ($, e, next) => {
    $.command.register({ name: "failed-runs", description: "Show sessions whose run stopped" });
    return next(e);
  });

  on("threads.changed", ($, e, next) => {
    update($, e.threads);
    return next(e);
  });

  on("command.run", { name: "failed-runs" }, ($) => show($));

  on("ui.render", { component: "Pane", requestId: "stopped" }, ($) => {
    const rows = stopped();
    const refresh = h(
      "Button",
      {
        variant: "ghost",
        onPress: async () => {
          try {
            update($, await $.threads.list());
          } catch {
            notice = "The sessions could not be read.";
          }
        },
      },
      "Refresh",
    );
    if (rows.length === 0)
      return h("Box", { gap: 2 }, h("Text", { tone: "muted" }, "No run is stopped."), refresh);
    return h(
      "Box",
      { gap: 2 },
      h(
        "Box",
        { direction: "row", gap: 2 },
        h("Text", { tone: "strong" }, "Stopped runs"),
        h("Badge", { tone: "danger" }, String(rows.length)),
      ),
      h("Table", {
        columns: ["Session", "Project", "State"],
        rows: rows.slice(0, MAX_ROWS).map((thread) => ({
          cells: [
            clip(thread.title, 60),
            clip(thread.project ?? "No project", 30),
            h(
              "Badge",
              { tone: thread.attention === "failed" ? "danger" : "warning" },
              clip(thread.state, 40),
            ),
          ],
          onPress: async () => {
            try {
              await $.threads.open(thread.id);
            } catch {
              notice = "That session could not be opened.";
            }
          },
        })),
      }),
      rows.length > MAX_ROWS
        ? h("Text", { tone: "muted" }, `${rows.length - MAX_ROWS} more.`)
        : null,
      notice === null ? null : h("Text", { tone: "warning" }, notice),
      refresh,
    );
  });
}
```

Proposal: `mod_propose({ name: "failed-runs", manifest: <the mod.json object>, source: <the register.js text>, scope: "machine" })`. On `asked`, tell the person the card is waiting, that `threads:read` lets the mod see session titles, project names and state on this machine and never messages, that `threads:open` lets it open a session only right after they press a row, and that nothing runs until they press Approve. Then end the turn.
