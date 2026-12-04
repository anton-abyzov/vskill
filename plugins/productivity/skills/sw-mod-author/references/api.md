# SpecWithCode Mods API

The source of truth is the installed app's `docs/studio/mods.md`. Everything here shipped in SpecWithCode Mods v1.1 except the parts marked **pending**: `mod_propose`, its approval card and panes as right-panel tabs, which arrive in the next app release. A host from before v1.1 answers the usage, Git and artifact calls with an error that says to update it, and `specweave-studio mods validate` rejects permissions it does not know.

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

`name` equals the folder: lowercase letters, digits and dashes, starting with a letter. `register.js` is one plain JavaScript file, no imports, at most 256 KB, no top-level `await`. It runs in a worker: timers exist, `document`, `window`, `fetch`, `XMLHttpRequest` and `WebSocket` do not. `h` is a global.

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

`on(event, matcher?, hook)`. A matcher is an object whose keys must equal the event's fields. A hook is `($, e, next)`; returning without `next` answers for itself, `next({ ...e, x })` passes a changed event on. Call `next(e)` in data-event hooks so other hooks still see the event.

## Events

| Event | Fields | Notes |
|---|---|---|
| `app.start` | `surface` (`web` or `desktop`), `permissions` | Once, when the mod starts |
| `command.run` | `name` | The user picked one of the mod's palette commands |
| `ui.render` | `component: "Pane"`, `requestId` | Return a tree for an open pane |
| `threads.changed` | `threads` | Needs `threads:read`; when sessions change |
| `specweave.changed` | `increments`, `truncated` | Needs `specweave:read`; when progress changes (re-read every 30 s) |
| `usage.changed` | `providers`, `truncated` | Needs `usage:read`; when a reading changes (re-read every 60 s) |
| `git.changed` | `projects`, `truncated` | Needs `git:read`; when a project changes (re-read every 30 s) |
| `artifacts.changed` | `threads`, `truncated` | Needs `artifacts:read`; when the list changes |

Open panes redraw after every event and after a button press, so a mod that keeps the latest event in a variable needs no timer.

## `$` calls

| Call | What it does |
|---|---|
| `$.command.register({ name, description })` | Palette entry, up to 16 |
| `$.ui.status(text)` | Sidebar status, 40 characters; `undefined` clears it |
| `$.ui.status(stats)` | Up to 8 counts as sidebar icons (below) |
| `$.ui.toast(text)` | At most 3 per 10 seconds |
| `$.ui.open({ id, title })`, `$.ui.close(id)`, `$.ui.redraw(id?)` | Panes, up to 4 per mod. **Pending:** each pane opens as a tab in the right panel of the open thread (a dialog on a narrow window or with no thread open); until then it is a dialog |
| `$.threads.list()` | Needs `threads:read` |
| `$.threads.open(id)` | Needs `threads:open`; only within 5 seconds of the user using the mod |
| `$.specweave.list()` | Needs `specweave:read`; the summary `specweave.changed` carries |
| `$.usage.summary()` | Needs `usage:read`; the summary `usage.changed` carries |
| `$.git.summary()` | Needs `git:read`; the summary `git.changed` carries |
| `$.artifacts.list()` | Needs `artifacts:read`; the summary `artifacts.changed` carries |
| `$.mod()` | The mod's name, surface and permissions |

The read calls take no input and return promises: `await` them in an `async` function and catch a refusal (a call without its permission is refused).

## Stats

```js
$.ui.status([
  {
    glyph: "waiting", // blocked, verify, gap, waiting or ready
    count: 3, // positive whole number; zero hides the icon
    label: "Needs you", // 40 characters
    detail: "Sessions waiting on you.", // tooltip, 160 characters
    onPress: () => $.ui.open({ id: "queue", title: "Needs you" }), // optional
  },
]);
```

A count must open exactly what it counts and match something the user can see. A stat with an unknown glyph, no label or a count that is not a positive whole number is dropped.

## Elements

`h(type, props, ...children)`. Strings and numbers are text; `null`, `undefined` and booleans among children are dropped. The workbench draws trees with its own components; unknown elements fail the tree, unknown props are dropped, text is never HTML, and a mod never supplies a color, size, style or link.

| Element | Props | Notes |
|---|---|---|
| `Box` | `direction: "row" \| "column"`, `gap: 0-6` | Column by default |
| `Text` | `tone`, `mono` | `tone`: `default`, `muted`, `strong`, `success`, `warning`, `danger` |
| `Button` | `onPress`, `variant: default \| outline \| ghost`, `disabled` | |
| `Badge` | `tone` | Its text children are the label, up to 80 characters |
| `Progress` | `value` (0 to 1), `label`, `tone` | Clamped to 0-1; not a number is 0. Labels up to 120 characters |
| `Sparkline` | `values` (numbers), `label`, `tone` | The newest 120 finite numbers; the label is for screen readers |
| `Table` | `columns` (texts), `rows` (arrays of cells, or `{ cells, onPress }`) | Up to 12 columns; a cell is text or a `Badge`, anything else is an empty cell. A row with `onPress` is pressable and keyboard-reachable |

`Badge`, `Progress`, `Sparkline` and `Table` take their content from props; children other than a Badge's text are ignored. A table costs one node, plus one per column, row and cell, so five columns fit about 65 rows.

## Limits

| Limit | Value |
|---|---|
| Nodes per tree | 400 |
| Depth | 12 |
| Characters per text | 2,000 |
| Characters per tree (all text, headers, cells, badges, labels) | 8,000 |
| Panes | 4 |
| Commands | 16 (names: lowercase, digits, dashes, up to 48) |
| Stats | 8 |
| Status text | 40 characters |
| Toasts | 3 per 10 seconds |
| Module size | 256 KB |

A tree over a limit is not drawn at all. Slice lists, clip long texts and add a "N more" line. Budget for the longest values a summary allows (project titles 80, branches 120, PR titles 160 characters), not for typical ones.

## Permissions

| Permission | Exposes | Never exposes |
|---|---|---|
| `threads:read` | Session titles, project names, state and attention on this machine | Messages, files, paths |
| `threads:open` | Opening one of those sessions right after the user used the mod | Anything else |
| `specweave:read` | Increments of this machine's projects: titles, status, acceptance criteria, task titles and state, last verify result | Files, paths, spec prose, who claimed a task, evidence, commands |
| `usage:read` | Each provider that is on: a name from its kind ("Claude", "Codex", "Claude 2" for a second sign-in), whether it is signed in, how full each quota window is and when it resets | The name the user gave the provider, the account, email, login, plan, credits, tokens, any identifier |
| `git:read` | Every project on this machine: title, branch, ahead/behind against the upstream as last fetched, a changed-file count, the number, title, state, draft flag and checks of pull requests linked to its sessions, and a count of linked ones the app has not read yet. Branch names and PR titles of every project, not only the open one. Never fetches or asks a PR host anything | File names, paths, diffs, remotes, URLs, repository names, commits, authors |
| `artifacts:read` | Titles and kinds of what the session open in this window produced. The session's title only when the mod also has `threads:read`. A link whose label looks like an address, host, file name or path is titled "Link" | Paths, URLs or parts of one, contents, the messages that named them, anything of a personal assistant session |

No permission grants network, files, commands, settings, approvals or provider turns.

## Result shapes

Lists are bounded and `truncated` says more existed.

```ts
// $.threads.list() and threads.changed
Array<{ id: string; title: string; project: string | null; state: string; attention: string | null }>

// $.usage.summary() and usage.changed
{ providers: Array<{                       // up to 24, those that are on
    name: string;                          // "Claude", "Claude 2", "Codex", "ACP Registry"...
    signedIn: boolean | null;              // null when the last check could not tell
    usedPercent: number | null;            // the fullest window, 0-100
    resetsAt: string | null;               // ISO time that window resets
    windows: Array<{ kind: "session" | "weekly" | "monthly" | "other"; label: string;
                     usedPercent: number; resetsAt: string | null }>;   // up to 8
  }>;
  truncated: boolean }

// $.git.summary() and git.changed
{ projects: Array<{                        // up to 20 Git projects on this machine
    project: string;                       // the SpecWithCode project's title
    branch: string | null;                 // null on a detached head
    ahead: number; behind: number;         // as of the last fetch; nothing is fetched
    changedFiles: number;                  // a count; files are never named
    pullRequests: Array<{ number: number; title: string; state: "open" | "closed" | "merged";
                          draft: boolean; checks: "passing" | "failing" | "pending" | null }>; // up to 12, open first
    unreadPullRequests: number;            // linked PRs the app has not read yet
  }>;
  truncated: boolean }

// $.artifacts.list() and artifacts.changed: only the session open in this window
{ threads: Array<{
    thread: string;                        // its title, or "Open session" without threads:read
    artifacts: Array<{ title: string; kind: string }>;  // up to 40, newest first
  }>;
  truncated: boolean }
// kind: image, video, audio, html, markdown, pdf, sheet, whiteboard, form, code, file, link, native
```

`$.specweave.list()` returns `{ increments, truncated }`; see the app's docs for its full shape.

## Proposing: `mod_propose` (pending)

`studio-code` MCP tool. Input `{ name, manifest, source, scope }`: `name` equals `manifest.name`; `manifest` is the `mod.json` object; `source` is the module text; `scope` is `"machine"` (`"project"` is not available yet).

- Invalid files: status `"invalid"` with `problems`. Nothing is written and no card appears. Fix and call again.
- Valid: the mod is saved as pending in `<studio home>/userdata/mods/<name>/` (replacing an earlier proposal of that name) and one card appears in the thread with the description, each permission in words, the SHA-256 and the folded source. Status `"asked"`: end your turn. The person's answer arrives as your next message.
- Approve comes only from a person's own session: the app on that machine, a window or phone paired with it, or an approved Connect device. Agents, routines, the command line, another machine's key and Full access are refused; `studio_pending_request_respond` refuses the card outright. A window opened with the service's startup link cannot approve either (SpecWithCode 1.1.29 and newer); the person uses the desktop app or pairs the window first.
- Approval is for the exact hash on the card. If the files changed since, nothing is approved and the card says so: propose again. After approval the mod starts in every open window within about 2 seconds, without a reload. Decline leaves it pending; it can still be approved in Settings > Mods.
- Proposing new contents for an approved mod pauses it ("Changed, paused") until the new contents are approved.

Without `mod_propose`: write the folder to `<studio home>/userdata/mods/<name>/` (the path `specweave-studio mods list` prints), run `specweave-studio mods validate <folder>` and approve in **Settings > Mods** with the same hash. Since SpecWithCode 1.1.29 only a person's own session can approve there too: the desktop app, a paired window or phone, or an approved Connect device, never a window opened with the service's startup link. Approvals live in `<studio home>/userdata/mod-approvals.json`; never touch it.

Project-shared mods (`<project>/.specweave/mods/<name>/`, approved per machine by each person) are **pending** a later release; until then each teammate copies the folder into their own mods folder and approves it there.

## Worked example: PR radar

A pane listing the pull requests of this machine's projects, a badge with the open count and a sparkline of that count since the mod started. Needs only `git:read`.

`mod.json`:

```json
{
  "name": "pr-radar",
  "version": "0.1.0",
  "description": "Pull requests of this machine's projects, with an open-count trend",
  "main": "./register.js",
  "permissions": ["git:read"]
}
```

`register.js`:

```js
// Follows git.changed; never calls the network.
export function register(on) {
  let git = { projects: [], truncated: false };
  const history = []; // open pull requests at each reading, newest 120
  // 25 rows of clipped text stay well inside 400 nodes and 8,000 characters,
  // even with 20 projects of 12 pull requests at their longest.
  const MAX_ROWS = 25;
  const clip = (text, length) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);
  const stateTone = { open: "success", merged: "strong", closed: "muted" };
  const checksTone = { passing: "success", failing: "danger", pending: "warning" };

  const rows = () =>
    git.projects.flatMap((project) =>
      project.pullRequests.map((pullRequest) => ({ project, pullRequest })),
    );
  const openCount = () => rows().filter((row) => row.pullRequest.state === "open").length;

  const update = ($, summary) => {
    git = summary;
    history.push(openCount());
    if (history.length > 120) history.shift();
    $.ui.status([
      {
        glyph: "verify",
        count: openCount(),
        label: "Open pull requests",
        detail: "Open pull requests linked to this machine's projects, drafts included. Press to see them.",
        onPress: () => $.ui.open({ id: "radar", title: "PR radar" }),
      },
    ]);
  };

  on("app.start", ($, e, next) => {
    $.command.register({ name: "pr-radar", description: "Show pull requests of my projects" });
    return next(e);
  });

  on("git.changed", ($, e, next) => {
    update($, e);
    return next(e);
  });

  on("command.run", { name: "pr-radar" }, ($) => $.ui.open({ id: "radar", title: "PR radar" }));

  on("ui.render", { component: "Pane", requestId: "radar" }, ($) => {
    const all = rows();
    const unread = git.projects.reduce((sum, project) => sum + project.unreadPullRequests, 0);
    if (all.length === 0) return h("Text", { tone: "muted" }, "No linked pull requests.");
    const open = openCount();
    return h(
      "Box",
      { gap: 3 },
      h(
        "Box",
        { direction: "row", gap: 2 },
        h("Badge", { tone: open > 0 ? "warning" : "success" }, `${open} open`),
        history.length >= 2
          ? h("Sparkline", { values: history, label: "Open pull requests over time", tone: "muted" })
          : null,
      ),
      h("Table", {
        columns: ["Project", "Branch", "Pull request", "State", "Checks"],
        rows: all.slice(0, MAX_ROWS).map(({ project, pullRequest }) => [
          clip(project.project, 30),
          clip(project.branch ?? "detached", 30),
          clip(`#${pullRequest.number} ${pullRequest.title}`, 70),
          h(
            "Badge",
            { tone: pullRequest.draft ? "muted" : stateTone[pullRequest.state] },
            pullRequest.draft ? "draft" : pullRequest.state,
          ),
          pullRequest.checks === null
            ? "-"
            : h("Badge", { tone: checksTone[pullRequest.checks] }, pullRequest.checks),
        ]),
      }),
      all.length > MAX_ROWS ? h("Text", { tone: "muted" }, `${all.length - MAX_ROWS} more.`) : null,
      unread > 0 ? h("Text", { tone: "muted" }, `${unread} linked, not read yet.`) : null,
      h(
        "Button",
        {
          variant: "ghost",
          onPress: async () => {
            try {
              update($, await $.git.summary());
            } catch {
              $.ui.toast("Could not read Git state.");
            }
          },
        },
        "Refresh",
      ),
    );
  });
}
```

Proposal: `mod_propose({ name: "pr-radar", manifest: <mod.json>, source: <register.js>, scope: "machine" })`. Then tell the person the card is waiting and that `git:read` lets the mod see, for every project on this machine, the branch, ahead/behind as of the last fetch, how many files changed, and the number, title, state and checks of linked pull requests, never file names, contents, diffs or remotes, and that it never fetches.
