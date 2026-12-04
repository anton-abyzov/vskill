# SpecWithCode Mods API

Parts marked **v1.1** arrive with SpecWithCode Mods v1.1 and are not in SpecWithCode 1.1.28. Their call names, prop names and result shapes below are provisional; if the installed app's `docs/studio/mods.md` differs, the docs win. Unknown props are dropped and unknown permissions fail `specweave-studio mods validate`, so check before relying on a v1.1 part.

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

`name` equals the folder: lowercase letters, digits and dashes. `register.js` is one plain JavaScript file, no imports, at most 256 KB, no top-level `await`. It runs in a worker: timers exist, `document`, `window`, `fetch`, `XMLHttpRequest` and `WebSocket` do not.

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

`on(event, matcher?, hook)`. A matcher is an object whose keys must equal the event's fields. A hook is `($, e, next)`; returning without `next` answers for itself, `next({ ...e, x })` passes a changed event on.

## Events

| Event | Fields | Notes |
|---|---|---|
| `app.start` | `surface` (`web` or `desktop`), `permissions` | Once, when the mod starts |
| `command.run` | `name` | The user picked one of the mod's palette commands |
| `ui.render` | `component: "Pane"`, `requestId` | Return a tree for an open pane |
| `threads.changed` | `threads` | Needs `threads:read` |
| `specweave.changed` | `increments`, `truncated` | Needs `specweave:read` |

Open panes redraw after every event and after a button press. The v1.1 summaries are read with calls, not events: poll them with `setInterval` (once a minute is plenty) and call `$.ui.redraw()`.

## `$` calls

| Call | What it does |
|---|---|
| `$.command.register({ name, description })` | Palette entry, up to 16 |
| `$.ui.status(text)` | Sidebar status, 40 characters; `undefined` clears it |
| `$.ui.status(stats)` | Up to 8 counts as sidebar icons (below) |
| `$.ui.toast(text)` | At most 3 per 10 seconds |
| `$.ui.open({ id, title })`, `$.ui.close(id)`, `$.ui.redraw(id?)` | Panes, up to 4 per mod. v1.1 opens them as a right-panel tab beside the chat (a dialog on narrow screens) |
| `$.threads.list()` | Needs `threads:read` |
| `$.threads.open(id)` | Needs `threads:open`; only within 5 seconds of the user using the mod |
| `$.specweave.list()` | Needs `specweave:read` |
| `$.usage.list()` | **v1.1**, needs `usage:read` |
| `$.git.list()` | **v1.1**, needs `git:read` |
| `$.artifacts.list()` | **v1.1**, needs `artifacts:read` |
| `$.mod()` | The mod's name, surface and permissions |

The `list` and `open` calls return promises: `await` them inside an `async` hook or function. A call without its permission is refused (the promise rejects), so catch it.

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

A count must open exactly what it counts and match something the user can see.

## Elements

`h(type, props, ...children)`. Strings and numbers are text. The workbench draws trees with its own components; other elements and props are dropped and text is never HTML.

| Element | Props |
|---|---|
| `Box` | `direction: "row" \| "column"`, `gap: 0-6` |
| `Text` | `tone: default \| muted \| strong \| success \| warning \| danger`, `mono` |
| `Button` | `onPress`, `variant: default \| outline \| ghost`, `disabled` |
| `Table` (**v1.1**) | `columns: string[]`, `rows: Array<Array<string \| number>>`; cells are text |
| `Badge` (**v1.1**) | `tone` as `Text`; child is the label |
| `Progress` (**v1.1**) | `value` (0-100), `label` |
| `Sparkline` (**v1.1**) | `values: number[]`, `tone` |

## Limits

| Limit | Value |
|---|---|
| Nodes per tree | 400 |
| Depth | 12 |
| Characters per text | 2,000 |
| Characters per tree | 8,000 |
| Panes | 4 |
| Commands | 16 |
| Stats | 8 |
| Status text | 40 characters |
| Toasts | 3 per 10 seconds |
| Module size | 256 KB |

A tree over a limit is not drawn. Slice lists and add a "N more" line.

## Permissions

| Permission | Exposes | Never exposes |
|---|---|---|
| `threads:read` | Session titles, project names, state and attention on this machine | Messages, files, paths |
| `threads:open` | Opening one of those sessions right after the user used the mod | Anything else |
| `specweave:read` | Increments of this machine's projects: titles, status, acceptance criteria, task titles and state, last verify result | Files, paths, spec prose, who claimed a task, evidence, commands |
| `usage:read` (**v1.1**) | Per provider: signed in or not, usage percent and reset time per quota window | Account, email, login, plan, credits, tokens, any identifier |
| `git:read` (**v1.1**) | Per project on this machine: branch, ahead/behind, changed-file count, and its pull requests' number, title, state, draft flag and checks | Paths, file names, contents, diffs, remotes, URLs, commits, authors, other machines' projects |
| `artifacts:read` (**v1.1**) | Titles and kinds of artifacts in the threads open in this client | Contents, paths, URLs, the messages that named them |

No permission grants network, files, commands, settings, approvals or provider turns.

Result shapes. Every list result is bounded and says when it was cut (`truncated`). v1.1 shapes are provisional: read them defensively with `?.` and `??`.

```ts
// $.threads.list()
Array<{ id: string; title: string; project: string | null; state: string; attention: string | null }>

// $.usage.list()  (v1.1)
{ providers: Array<{ name: string; signedIn: boolean | null;
    usedPercent: number | null; resetsAt: string | null;          // the fullest window
    windows: Array<{ kind: "session" | "weekly" | "monthly" | "other"; label: string;
                     usedPercent: number; resetsAt: string | null }> }>;   // up to 24 providers
  truncated: boolean }

// $.git.list()  (v1.1)
{ projects: Array<{ project: string; branch: string | null; ahead: number; behind: number; changedFiles: number;
    pullRequests: Array<{ number: number; title: string; state: "open" | "closed" | "merged";
                          draft: boolean; checks: "passing" | "failing" | "pending" | null }> }>;  // up to 20 projects
  truncated: boolean }

// $.artifacts.list()  (v1.1): artifacts of the threads open in this client
{ threads: Array<{ thread: string; artifacts: Array<{ title: string; kind: string }> }>; truncated: boolean }
```

## Proposing: `mod_propose` (v1.1)

`studio-code` MCP tool. Input `{ name, manifest, source, scope }`: `manifest` is the `mod.json` object, `source` the `register.js` text, `scope` is `"machine"` or `"project"`. A valid proposal writes the folder as pending and shows the person one card naming the mod, its description, each permission in words and the SHA-256. An invalid one returns its problems and shows no card. Approve is accepted only from a person, for exactly the hash shown; within about 2 seconds the mod runs in every open client of the machine. Editing an approved mod's files shows "Changed, paused".

Without `mod_propose`: write the folder to `<studio home>/userdata/mods/<name>/`, run `specweave-studio mods validate <folder>`, approve in **Settings > Mods**. Approvals live in `<studio home>/userdata/mod-approvals.json`; never touch it.

Project mods: `<project>/.specweave/mods/<name>/`, committed with the project and approved per machine by each person. An app that does not list project mods yet needs each teammate to copy the folder to their machine folder.

## Worked example: PR radar

A pane listing the pull requests of this machine's projects with their state, a badge for open ones, and a sparkline of the open count over the session. Needs only `git:read`.

`mod.json`:

```json
{
  "name": "pr-radar",
  "version": "0.1.0",
  "description": "Pull request state of every project on this machine, with a trend line",
  "main": "./register.js",
  "permissions": ["git:read"]
}
```

`register.js`:

```js
// Reads the bounded Git summary once a minute; never calls the network.
export function register(on) {
  let rows = []; // one row per pull request: { project, pr }
  const history = []; // open PR count per minute, last 60 samples
  const MAX_ROWS = 40;

  const refresh = async ($) => {
    try {
      const result = await $.git.list();
      rows = (result?.projects ?? []).flatMap((p) =>
        (p.pullRequests ?? []).map((pr) => ({ project: p.project, pr })),
      );
    } catch {
      rows = []; // refused or unavailable: draw an empty pane, never crash
    }
    const open = rows.filter((r) => r.pr.state === "open").length;
    history.push(open);
    if (history.length > 60) history.shift();
    $.ui.status([
      {
        glyph: "verify",
        count: open,
        label: "Open pull requests",
        detail: "Open pull requests of this machine's projects, drafts included. Press to see them.",
        onPress: () => $.ui.open({ id: "radar", title: "PR radar" }),
      },
    ]);
    $.ui.redraw("radar");
  };

  on("app.start", ($, e, next) => {
    $.command.register({ name: "pr-radar", description: "Show pull requests of my projects" });
    refresh($);
    setInterval(() => refresh($), 60_000);
    return next(e);
  });

  on("command.run", { name: "pr-radar" }, ($) => $.ui.open({ id: "radar", title: "PR radar" }));

  on("ui.render", { component: "Pane", requestId: "radar" }, () => {
    if (rows.length === 0) return h("Text", { tone: "muted" }, "No pull requests on this machine.");
    const open = rows.filter((r) => r.pr.state === "open").length;
    const table = rows.slice(0, MAX_ROWS).map(({ project, pr }) => [
      String(project).slice(0, 40),
      `#${pr.number} ${String(pr.title).slice(0, 60)}`,
      pr.draft ? "draft" : pr.state,
      pr.checks ?? "",
    ]);
    return h(
      "Box",
      { gap: 3 },
      h(
        "Box",
        { direction: "row", gap: 2 },
        h("Badge", { tone: open > 0 ? "warning" : "success" }, `${open} open`),
        h("Sparkline", { values: history.slice(), tone: "muted" }),
      ),
      h("Table", { columns: ["Project", "Pull request", "State", "Checks"], rows: table }),
      rows.length > MAX_ROWS ? h("Text", { tone: "muted" }, `${rows.length - MAX_ROWS} more.`) : null,
    );
  });
}
```

Proposal: `mod_propose({ name: "pr-radar", manifest: <mod.json>, source: <register.js>, scope: "machine" })`. Then tell the person the card is waiting and that `git:read` lets the mod see each project's branch, ahead/behind count, number of changed files and its pull requests' number, title, state and checks, never file names, contents, diffs or remotes.
