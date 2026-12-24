<h1 align="center">vskill</h1>

<p align="center">
  <strong>The package manager for AI skills.</strong><br/>
  Author. Eval. Publish. Install — across 53 agent platforms.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/vskill"><img src="https://img.shields.io/npm/v/vskill?color=cb3837&logo=npm" alt="npm" /></a>
  <a href="https://www.npmjs.com/package/vskill"><img src="https://img.shields.io/npm/dw/vskill?color=cb3837&logo=npm&label=downloads" alt="downloads" /></a>
  <a href="https://github.com/anton-abyzov/vskill/stargazers"><img src="https://img.shields.io/github/stars/anton-abyzov/vskill?color=FFD700&logo=github" alt="GitHub stars" /></a>
  <a href="https://github.com/anton-abyzov/vskill/actions/workflows/desktop-release.yml"><img src="https://img.shields.io/github/actions/workflow/status/anton-abyzov/vskill/desktop-release.yml?branch=main&label=desktop%20build&logo=githubactions" alt="desktop build" /></a>
  <img src="https://img.shields.io/badge/agents-56_platforms-0969DA" alt="56 agents" />
  <img src="https://img.shields.io/badge/plugins-10-8B5CF6" alt="10 plugins" />
  <img src="https://img.shields.io/badge/skills-26-10B981" alt="26 skills" />
  <a href="https://verified-skill.com"><img src="https://img.shields.io/badge/registry-verified--skill.com-F59E0B" alt="registry" /></a>
  <a href="https://github.com/anton-abyzov/vskill/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT" /></a>
</p>

<p align="center">
  <strong>Download Skill Studio:</strong><br/><br/>
  <a href="https://github.com/anton-abyzov/vskill/releases/latest/download/Skill.Studio_1.0.16_aarch64.dmg"><img src="https://img.shields.io/badge/Download-macOS-000000?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS" /></a>
  <a href="https://github.com/anton-abyzov/vskill/releases/latest/download/Skill.Studio_1.0.16_x64-setup.exe"><img src="https://img.shields.io/badge/Download-Windows-0078D4?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows" /></a>
  <a href="https://github.com/anton-abyzov/vskill/releases/latest"><img src="https://img.shields.io/badge/Download-Linux-FCC624?style=for-the-badge&logo=linux&logoColor=black" alt="Download for Linux" /></a>
</p>

<p align="center">
  <em>All releases: <a href="https://github.com/anton-abyzov/vskill/releases">github.com/anton-abyzov/vskill/releases</a></em>
</p>

<br/>

```bash
# Browser studio — zero install
npx vskill@latest studio        # open the local IDE for AI skills
npx vskill@latest install remotion-best-practices
```

Native Mac, Windows, and Linux desktop apps available at
**[GitHub Releases](https://github.com/anton-abyzov/vskill/releases/latest)** — 1.5 s cold launch,
no telemetry. macOS Apple Silicon is signed by `Developer ID Application: EasyChamp, Inc.`
and notarized + stapled by Apple — no Gatekeeper warning.

The desktop app wraps the same studio runtime as `npx vskill studio` in a Tauri 2 shell:
native menu bar, global `⌘K` find-skill palette, `⌘,` Preferences with General / Updates /
Privacy / Advanced tabs, settings persisted to `~/.vskill/settings.json` (atomic, 0600 perms),
and signed auto-update via `tauri-plugin-updater` against minisign-signed manifests.

<br/>

## Why vskill

**36.82% of AI skills have security flaws** ([Snyk ToxicSkills](https://snyk.io/blog/toxicskills-malicious-ai-agent-skills-clawhub/)).
And the ones that aren't malicious often *don't even improve the model* — they just feel like they should.

vskill is built around three problems:

- **Trust** — every install runs a 3-tier scan (68 patterns + hidden-content checks → blocklist → LLM intent). No `--skip-scan`.
- **Proof** — Skill Studio runs A/B evals so you can *show* a skill makes a model better, not assume it.
- **Reach** — one skill, 53 agents (Claude Code, Cursor, Copilot, Codex, Windsurf, Zed, Gemini CLI, Ollama, …).

<br/>

## Skill Studio — the local IDE for skills

```bash
npx vskill@latest studio
```

A localhost workbench opens at a deterministic per-project port. You can:

- **Author** new skills with an AI-assisted generator (Anthropic skill-creator engine *or* vskill native — first-class peers, you pick).
- **Edit** SKILL.md live with a Linear/Raycast-grade UI.
- **Run benchmarks** with SSE-streamed pass/fail across Claude, GPT, Llama, Gemini, local Ollama / LM Studio.
- **A/B compare** with vs. without your skill — blind LLM judge ranks outputs as EFFECTIVE / MARGINAL / INEFFECTIVE / DEGRADING.
- **Cross-model sweep** the same skill across providers (Anthropic Batch API supported — 50% cheaper).
- **Find skills** from the verified-skill.com registry with a `⌘⇧K` palette, install with consent + provenance.
- **Publish** with one click — `git push` from the UI, then opens the submit form on verified-skill.com pre-filled.

CORS-free by design: the browser only ever talks to localhost. The server proxies to verified-skill.com and to provider APIs. Every mutation is logged to `~/.vskill/studio-ops.jsonl` for audit.

<br/>

## How install works

```
  ┌──────────┐     ┌──────────┐     ┌──────────┐     ┌──────────┐
  │  Source  │────>│   Scan   │────>│  Verify  │────>│ Install  │
  │          │     │          │     │          │     │          │
  │ GitHub   │     │ 68 rules │     │ LLM      │     │ Pin SHA  │
  │ Registry │     │ Blocklist│     │ intent   │     │ Lock ver │
  │ Local    │     │ Patterns │     │ analysis │     │ Symlink  │
  └──────────┘     └──────────┘     └──────────┘     └──────────┘
```

Every install runs the full pipeline. SARIF v2.1.0 output is available for CI (`vskill audit --ci`).

- **Whole folder scanned.** Install scans every file of the skill folder (scripts, references, assets), not only SKILL.md, before anything is written, and so does `update` for skills installed from GitHub. A file that fails the scan, a vendored `node_modules/` folder, or a HIGH/CRITICAL finding in an executable script refuses the install; `vskill install --force` overrides those findings (not recommended), and the install then still needs an approved verdict or `--allow-unverified`. `update` has no override: it leaves the installed copy as it is, and it refuses a skill on the blocklist the same way. `vskill scan <folder>` runs the same per-file scan.
- **Agent rules files are never installed.** `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursorrules`, `.windsurfrules`, `.clinerules` and `copilot-instructions.md` inside a skill folder are flagged and skipped, and no other file is renamed to SKILL.md.
- **Installs without a question only when approved or inert.** A skill installs with no prompt only when verified-skill.com approved this exact folder and the local scan has no hard-fail finding, or when the folder holds nothing that can run. Everything else asks at a terminal (default No) and, without a TTY, in CI or with `-y`, stops with exit code 3 unless you pass `--allow-unverified`; `--force` lifts hard-fail findings only and never skips this check. A listed skill name is not an approval: the verdict must cover the same Git tree. "Holds nothing that can run" is decided from file names and bytes alone: every file is a markdown text file (`.md`, `.mdx`, `.markdown`, valid UTF-8 with no NUL or control characters other than tab and line breaks), with no HIGH or CRITICAL finding, in code blocks too. Any other file needs a verdict or a yes: every image, SVG, PDF, font, audio and video file, `LICENSE`, `NOTICE` and other names without an extension, `.txt`, JSON, YAML or TOML data, and every script. Text that runs a bundle file is a further reason to ask; the skills of one plugin, one marketplace install or one repository-wide install (`vskill install owner/repo`) are checked as one bundle. Residual: content inside a markdown file that the skill's prose tells the agent to run ships no other file type, so it is left to the platform review. A CRITICAL platform report always blocks. Only an explicit pass from verified-skill.com counts as clean: FAIL without a CRITICAL finding, CONCERNS, pending, unknown or missing answers are treated as unverified (exit 3 without a terminal), even when an approved version matches the folder. Plugin hooks and MCP servers are installed by the agent host (`claude plugin install`), not checked by this scan, and the install says so. That command fetches the plugin's branch itself, so with `--global` or `--scope` a plugin whose files came from an approved commit behind the branch, or that is unverified, is installed but not enabled in Claude Code unless you say yes at a terminal or pass `--allow-unverified`; `--no-enable` always leaves it out.
- **Bundle hash in the lock.** `vskill.lock` stores `bundleSha` (a SHA-256 over every file of the folder) next to the SKILL.md `sha`. `update` and `outdated` compare it, so a change to any bundled file counts as an update, and the changed folder is rescanned and refused if it fails. Older lockfiles without it still work; the first update rescans the folder and records it.

<br/>

## Quick Start

```bash
# Install one skill
npx vskill@latest install remotion-dev/skills/remotion-best-practices

# Browse a repo, pick interactively
npx vskill@latest install remotion-dev/skills

# Install a Claude Code plugin (full domain bundle)
npx vskill@latest install --repo anton-abyzov/vskill --plugin frontend
```

Install globally for repeat use: `npm i -g vskill`

<sub>Behind a private npm registry? See <a href="https://verified-skill.com/docs/getting-started">Getting Started</a> for the E401 workaround.</sub>

<br/>

## What ships today

| Surface | Count | Notes |
|---|---|---|
| **Agent platforms** | **53** | Claude Code, Cursor, Copilot, Windsurf, Codex, Gemini CLI, Zed, Ollama, LM Studio, … |
| **Plugins** | **8** | Multi-skill bundles for Claude Code |
| **Skills** | **14** | Individual SKILL.md files inside plugins |
| **Top-level CLI commands** | **22** | `install`, `studio`, `eval`, `find`, `scan`, `audit`, `submit`, `skill`, `keys`, … |
| **Tests** | **307 test files** | More tests than source files |

### Plugins (Claude Code)

| Plugin | Skills |
|---|---|
| **frontend** | figma-connect, frontend-design, task-skill-announcer (deprecated) |
| **personal** | obsidian-brain, greet-anton, tax-filing |
| **marketing** | slack-messaging, social-media-posting |
| **skills** | skill-builder, scout |
| **mobile** | appstore |
| **google-workspace** | gws |
| **easychamp** | tournament-manager |
| **productivity** | survey-passing |

Install all eight: `npx vskill@latest install --repo anton-abyzov/vskill --all`

Browse the full catalog → [verified-skill.com/docs/plugins](https://verified-skill.com/docs/plugins)

<br/>

## Commands you'll actually use

```bash
npx vskill@latest studio               # open local IDE
npx vskill@latest install <skill>      # install with full security scan
npx vskill@latest find <query>         # search verified-skill.com registry
npx vskill@latest list --installed     # what's installed where
npx vskill@latest update --global      # update skills installed with --global
npx vskill@latest doctor --global      # broken links, bad names, lock entries with no files
npx vskill@latest diff <skill> v1 v2   # compare versions before upgrading
npx vskill@latest skill new            # create a new skill (AI-assisted)
npx vskill@latest eval sweep <skill>   # benchmark across models
npx vskill@latest audit --ci           # SARIF v2.1.0 for CI
npx vskill@latest audit-webmcp <url>   # score a site's WebMCP tools (headless)
npx vskill@latest keys set anthropic   # store API keys in ~/.vskill/keys.env
npx vskill@latest auth login --repos   # sign in to GitHub for private skills repos
```

Full reference → [verified-skill.com/docs/cli-reference](https://verified-skill.com/docs/cli-reference)

### Publish, pin and republish

```bash
# Publish a public skill (repo must be public on GitHub)
npx vskill@latest submit owner/repo --skill my-skill
npx vskill@latest info owner/repo/my-skill          # status, by full name

# Install an exact published version (resolved through the registry to its commit)
npx vskill@latest install owner/repo/my-skill@1.0.0
npx vskill@latest install owner/repo/my-skill --version 1.0.0

# Keep a skill on its version; `vskill pin` prints the matching install command
npx vskill@latest pin my-skill 1.0.0
npx vskill@latest unpin my-skill

# Private publishing (hosted, visible only to your account)
npx vskill@latest submit owner/private-repo --skill my-skill --private --tenant <account>
npx vskill@latest install my-skill --tenant <account> --version 1.0.0
```

- Without a version, a public skill the registry has approved installs the commit of its newest approved version, not the default branch HEAD (the lock keeps the branch and is not pinned). When that commit does not hold the skill, the install stops; to take a branch as it is, give the skill's folder URL. When verified-skill.com or GitHub does not answer, or the newest listed version names no full approved commit, the approved version is unknown: a first install then reads the branch as unverified content (only markdown installs without `--allow-unverified`, and it is recorded `UNSCANNED`), and an install over a copy recorded `VERIFIED` exits 1 and leaves it as it is. The same goes for a `VERIFIED` copy whose repository is private or gone now, or that verified-skill.com no longer lists; for the last one the message gives the two ways on: remove it, or install it again with `--allow-unverified`. The copy is kept the same way when a plugin of that repository recorded `VERIFIED` holds the skill's folder or its name in the lock; Skill Studio and `vskill update` follow the same rule. Plugins follow the same rule per skill: each skill in a plugin is read at its approved commit when the registry has one, a plugin recorded `VERIFIED` is not replaced by unapproved content without `--allow-unverified`, and the lock records `VERIFIED` only when every skill in it matches an approved version.
- `--version` (or `@version`) installs the commit the registry scanned for that version and pins it; an unknown version exits 1 and lists the published ones. A ref you give in a GitHub URL is read as given.
- The lock records `tier: VERIFIED` only when the Git tree SHA of the installed skill folder equals the registry's bundle hash for a published version (`git-tree:<sha>`). A SKILL.md match alone, a version without a bundle hash, or a folder that could not be compared is `UNSCANNED`, with a note saying which, and the install names the registry's latest version.
- `install <name> -y` installs only a skill whose name matches exactly; otherwise it lists the candidates and exits 1.
- **Republish:** push the SKILL.md change, then run the same `vskill submit` again. A changed SKILL.md is rescanned and published as a new version; an unchanged one reports the existing result. A rejected submission stays rejected until its SKILL.md changes.
- `vskill outdated` reports a GitHub-sourced skill as outdated when its SKILL.md upstream differs from the installed one, the same check `vskill update` makes. It offers no update for a skill that `vskill update` would refuse because of the blocklist, and says why.
- `vskill update` moves a skill to its newest approved version. When that version cannot be looked up, names no full approved commit, or is no longer listed for a copy recorded `VERIFIED`, the entry fails with exit 1 and the installed copy stays, also with `--allow-unverified`; the branch is never read in its place. A skill that was never approved follows its branch.
- `vskill update` checks every skill against the verified-skill.com blocklist before anything else, also a pinned one, a plugin (its own name and each skill recorded for it) and one that is up to date. A blocked skill is not updated: the message gives the reason and the `vskill remove` command, the installed files and the lock entry stay, the other skills still update, and the run exits 1. `--force` and `--allow-unverified` do not lift this. A registry skill at trust tier T0 is refused the same way.
- When the blocklist cannot be read, `vskill update` uses the last downloaded copy and says how old it is. Without a copy it writes nothing for a skill from a public repository or the registry and exits 1. Skills from private repositories and local folders go on with a warning. A private repository is only looked up in the downloaded list, so its name is never sent.
- `vskill update` also refreshes the recorded tier of a skill that has not changed: `VERIFIED` once its exact folder is approved and its security report has no CRITICAL finding, `UNSCANNED` when no listed version approves it any more.
- `vskill update` leaves plugin installs as they are, in a project and with `--global`, and prints the `vskill install` command that refreshes each one.
- Only a 404 from GitHub counts as "not there". After any other failed read (rate limit, outage, network) the install or update entry stops with exit 1 and writes nothing. Set `GITHUB_TOKEN` or run `vskill auth login` when the rate limit is the cause.
- `vskill update` reads only the repository, branch or commit, and path in the lock. A skill moved or deleted upstream is reported with exit 1 and stays as it is; install it again from its new folder.
- A file GitHub lists but does not serve, or serves with other content (a cut or empty `SKILL.md` included), fails the install. A folder over the install limits (1,000 files, 25 MB per file, 100 MB in all) installs in part only with your consent or `--allow-unverified`, and is never `VERIFIED`.
- Reinstalling a plugin removes the files the last install wrote and the new version no longer has.
- A lock entry names one source. Installing the same skill name from another repository or another branch for some agents leaves the entry to those agents and names the others.
- When an install or `update --agent` leaves other agents with an earlier copy, the lock names them under `stale`, the entry is `VERIFIED` only if that copy was approved too, and the next `vskill update` writes them again.
- A skill folder that belongs to an entry from another source is never written over: the install or update exits 1 and names the entry to remove first. When two entries of one repository share a folder, the entry whose approved copy was replaced by an unapproved one is recorded as `UNSCANNED`, also when a plugin install fails partway. A single-skill install or update that fails partway records the skill as `UNSCANNED` and `stale`, and the next `vskill update` writes it again. A marketplace entry from an older version that lists neither skills nor files is recorded as `UNSCANNED` once another install writes over an existing skill folder beside it.
- `vskill remove` exits 1 and removes nothing when another lock entry, such as a plugin, also names the skill's folder, also with `--force`; remove that entry first. Entries that each name a folder of the other are removed together: `vskill remove one two`.
- A file listing GitHub cuts short, a name that matches several skills, and files or skills that would share one path on a case-insensitive disk are refused. The message gives the folder URL to install one skill.
- `--agent` limits every install, marketplace plugins included, to the agents it names. An unknown agent exits 1 before anything is written.
- Skill Studio installs `owner/repo/skill` under the same rules as the CLI. A skill that needs your consent is refused there with the terminal command to run. A skill copied from this machine is recorded as `UNSCANNED`.
- An agent whose folder was refused is named, left out of `vskill.lock`, and makes the run exit 1; the other agents stay installed.

### Audit a site's WebMCP tools

`vskill audit-webmcp` loads each URL once in headless Chromium with WebMCP turned on, lists the tools the page registers through `document.modelContext.registerTool`, and scores them. It never calls a tool, never clicks or submits a form, blocks popups and service workers, and refuses downloads.

```bash
npx vskill@latest audit-webmcp allbirds.com
npx vskill@latest audit-webmcp --urls-file sites.txt --out report.jsonl --concurrency 4 --fail-on high
```

Playwright is not bundled. Install `playwright-core` (or `playwright`) and a Chromium build with `npx playwright install chromium-headless-shell`, or pass `--executable-path`. Without one the command exits 2 with these instructions. Options: `--urls-file <path>` (one URL per line, `#` comments), `--json`, `--out <file>` (JSON for one URL, JSONL for a batch), `--concurrency <n>` (default 4), `--timeout <ms>` (default 30000), `--fail-on <severity>` (exit 1 when any finding is at or above it), `--executable-path <path>`.

Tools are found three ways and merged by name: a wrapper around `registerTool` that records the calling script, the CDP `WebMCP` domain, and `getTools()`. Chrome 153 drops `consequentialHint` from `getTools()` and CDP, so the wrapper is the only source for it.

| Rule | Severity | Finding |
|---|---|---|
| WMCP-001 | per pattern | Prompt-injection or tool-poisoning text in a name, title, description or parameter description (the skill scanner's patterns plus WebMCP-specific ones) |
| WMCP-002 | high / medium / low | Write-shaped tool (checkout, pay, delete / book, send, subscribe / cart changes) without `consequentialHint`. Names that lead with a read verb (`get_cart`), nouns qualified as reads (`order_status`, `payment_methods`) and UI state (`remove_filter`) are not write-shaped |
| WMCP-003 | high | Write-shaped tool marked `readOnlyHint: true` |
| WMCP-004 | info / low | Asks for email, phone, address, birth date, government ID or card details it does not need |
| WMCP-005 | medium / info | Registered by a script from another site (medium). The message names the script's origin: a brand's own asset domain (`assets.targetimg1.com` on `target.com`) looks the same as a vendor, so check whether you own it. A WebMCP library from a public npm CDN (unpkg, jsDelivr, esm.sh, cdnjs, jspm, Skypack) is info and names the package and whether its version is pinned. No finding for first-party scripts (`cdn.shop.example` on `www.shop.example`) or for the hosting platform's own code |
| WMCP-006 | low / medium | Description over 500 characters, or more than 40 tools on the page |
| WMCP-007 | low / medium | `inputSchema` missing, invalid, or not an object schema |
| WMCP-008 | info | Tools registered but no `Permissions-Policy` that mentions tools |
| WMCP-009 | info | Tool exposed to other origins via `exposedTo` |

Each tool's `registeredByKind` says who registered it: `first-party` (the page's site), `platform` (the hosting platform's own script, with `registeredByPlatform`), `library` (a public npm CDN, with `registeredByPackage`) or `third-party`; `thirdParty` is true only for `third-party`. The platform list is short and only holds what a scan has shown: Shopify's `cdn.shopify.com/shopifycloud/` scripts on a page that carries a Shopify storefront marker (`window.Shopify.shop`, a `shopify-digital-wallet` or `shopify-checkout-api-token` meta, or a `myshopify.com` host). `cdn.shopify.com/extensions/` is app code and stays third-party. The report's `platforms` lists the markers found. Attribution comes from the registering call's stack trace, so it reports where a well-behaved page's code lives; a script that registers through an inline `<script>` or a `//# sourceURL` comment can make itself look first-party.

The verdict uses the skill scanner's weights and thresholds (PASS at 80 or above, CONCERNS from 50, FAIL below 50). Each rule deducts at most twice its worst finding, any critical finding is FAIL, and any high finding is at least CONCERNS.

Each site produces one JSON object (`schemaVersion: 1`); a batch writes one per line and keeps going after timeouts, DNS errors, hung pages and browser crashes, recording `error`. A site that failed to load with no tools found has `summary.verdict: "ERROR"` and `summary.score: null`; a partial load that found tools is scored and keeps `error`:

```json
{
  "schemaVersion": 1,
  "url": "https://allbirds.com/",
  "finalUrl": "https://www.allbirds.com/",
  "scannedAt": "2026-10-11T06:00:40.000Z",
  "webmcp": { "documentModelContext": true, "navigatorModelContext": false },
  "headers": { "permissionsPolicy": null },
  "platforms": ["shopify"],
  "tools": [{ "name": "proceed_to_checkout", "title": "…", "description": "…", "inputSchema": {}, "annotations": { "readOnlyHint": false }, "registeredBy": "https://www.allbirds.com/cdn/…/webmcp.js", "registeredByKind": "first-party", "thirdParty": false, "sources": ["registerTool", "cdp", "getTools"] }],
  "findings": [{ "id": "WMCP-002", "severity": "high", "tool": "proceed_to_checkout", "message": "…" }],
  "summary": { "toolCount": 12, "readOnlyCount": 4, "consequentialCount": 0, "writeShapedCount": 4, "thirdPartyCount": 0, "platformCount": 0, "libraryCount": 0, "findingsBySeverity": { "critical": 0, "high": 1, "medium": 2, "low": 8, "info": 1 }, "score": 65, "verdict": "CONCERNS" },
  "error": "only present when the page failed to load or timed out"
}
```

<br/>

## Authentication (GitHub, for private skills)

`vskill auth` signs you in to GitHub using the official Device Flow so the CLI
can install skills from private repos and the local Studio can list your org's
private catalog.

```bash
npx vskill@latest auth login    # interactive Device Flow — copy code, visit URL
npx vskill@latest auth status   # show the current GitHub identity
npx vskill@latest auth logout   # forget all stored tokens
npx vskill@latest whoami        # combined identity + active tenant snapshot
```

How it works:

1. `vskill auth login` requests a device + user code from `github.com/login/device/code`.
2. You visit `https://github.com/login/device` and enter the 8-character code (rendered as `XXXX-XXXX`).
3. The CLI polls `github.com/login/oauth/access_token` until you authorize, then validates against `api.github.com/user`.
4. The CLI calls `POST /api/v1/auth/github/exchange-for-vsk-token` to mint a verified-skill API token (`vsk_…`) scoped to the same identity.
5. **Both** tokens are stored in your **OS keychain** (macOS Keychain / Windows DPAPI / libsecret) under distinct service names:
   - `com.verifiedskill.desktop` / `github-oauth-token` → `gho_…` (raw GitHub OAuth)
   - `com.verifiedskill.desktop` / `vskill-token` → `vsk_…` (verified-skill API token)

   On systems without a keyring daemon, both fall back to `~/.vskill/keys.env` with mode `0600` and a startup warning.

If the exchange step fails (network error, 5xx), login still succeeds with just the `gho_…` token and the CLI prints `Logged in (legacy mode — some features unavailable)`. Re-run `vskill auth login` later to mint the `vsk_…` token without losing your session.

Where the tokens are used:

- **`vskill add <skill>`, `vskill list`, `vskill marketplace`** — every request to `verified-skill.com` carries `Authorization: Bearer <vsk_… or gho_…>` (preferring `vsk_` when present). Anonymous requests for public skills still work when no token is stored.
- **`vskill install <github-url>`** — added as `Authorization: Bearer …` on every fetch to `api.github.com` and `raw.githubusercontent.com`. Public skills still install anonymously.
- **`vskill studio`** — the local eval-server proxies private routes (`/api/v1/private/*`, `/api/v1/tenants/*`) to verified-skill.com with the bearer header injected at the proxy boundary. Your browser never holds the token.

Configuration:

- `VSKILL_GITHUB_CLIENT_ID` — the OAuth/App `client_id` used during Device Flow. Defaults are baked in for the public Skill Studio App; set this only if you are running a self-hosted variant.
- `VSKILL_TENANT` — overrides the active tenant for a single invocation (CI / scripted use). See "Tenant resolution priority" below.

Inspect status of all credentials in one place:

```bash
npx vskill@latest keys list      # shows AI provider keys + the github slot
npx vskill@latest whoami         # email, token prefix, active tenant, all tenants
```

### Tenants and `vskill orgs`

When your GitHub identity belongs to multiple organizations that have the Skill Studio App installed, each org is a **tenant** in verified-skill.com. The CLI calls them "orgs" for symmetry with `gh org`, `gcloud config configurations`, and `kubectl config use-context`.

```bash
npx vskill@latest orgs list           # table: slug | name | role | active (* marks the active tenant)
npx vskill@latest orgs use <slug>     # write currentTenant to ~/.vskill/config.json
npx vskill@latest orgs current        # print the active tenant slug, or `(none)`
```

`orgs` and `whoami` are anonymous-safe — running them without a stored token prints `Not logged in. Run \`vskill auth login\`.` and exits non-zero (orgs returns 0; whoami returns 1) without crashing.

#### Tenant resolution priority

When a tenant-scoped command (`vskill add`, `vskill install` for a private skill, etc.) needs to pick an active tenant, it walks this list in order — first match wins:

1. **`--tenant <slug>` flag** — per-command override (highest precedence).
2. **`VSKILL_TENANT` env var** — non-interactive / CI use.
3. **`currentTenant` in `~/.vskill/config.json`** — the persistent active tenant set by `vskill orgs use` or the Studio sidebar picker.
4. **Auto-pick when N=1** — if you belong to exactly one tenant, that one is used silently.
5. **Error** — if you belong to N>1 tenants and none of (1)–(3) is set, the CLI prints `Multiple tenants available — set one with \`vskill orgs use <slug>\`.` and exits non-zero. The CLI never silently picks one of N>1.

The same `~/.vskill/config.json` is shared with Skill Studio — switching tenants in Studio's sidebar picker updates the same file the CLI reads, so the two surfaces stay in sync.

#### `vskill add` resolution order (private skills)

When you run `vskill add <skill>`, the resolver tries:

1. The public registry.
2. The active tenant's scoped registry (resolved via the priority above).
3. Other tenants you belong to, in parallel HEAD requests — first match wins.

If a `--tenant <slug>` flag is set, only the public registry and that tenant are tried.

Common error messages:

- `Skill found in multiple tenants: acme, contoso. Re-run with --tenant <slug> or set an active tenant: vskill orgs use <slug>.` — ambiguity guard for N>1 with no active tenant.
- `Authentication failed. Run \`vskill auth login\` to re-authenticate.` — the registry returned 401. The keychain is **not** auto-cleared (you might be on a flaky network).
- `Upgrade required: <message> (<upgradeUrl>)` — the registry returned 402: skill exists in this tenant but you lack entitlement.

### Private skill workflow

Once authenticated, installing a private org skill is identical to a public one — the CLI silently attaches the keychain token to every request:

```bash
npx vskill@latest auth login                                # one-time setup (mints gho_ + vsk_)
npx vskill@latest orgs use acme                             # pick a tenant if you belong to multiple
npx vskill@latest add private-skill                         # private skill installs same as public
```

The local skill bundle on disk **never contains** your GitHub token — the token is used only at fetch time. Your project's `vskill.lock` records `source: "private"` and the org name so future updates re-authenticate correctly.

### Private skills repo on GitHub

A team can keep its skills in a private GitHub repo and install them like public ones. Sign in with `vskill auth login --repos` (or `gh auth login`, or `GITHUB_TOKEN`), then:

```bash
npx vskill@latest install acme/team-skills/onboarding      # one skill
npx vskill@latest install --repo acme/team-skills --all    # everything in marketplace.json
```

Skills from a private repo are never reported to verified-skill.com, and `vskill update` only ever reads them from that repo. Walkthrough: [docs/private-skills-repo.md](docs/private-skills-repo.md).

## Security & Compliance

Skill Studio private-repo support (increment 0826) ships with documented threat model, verification checklist, SOC 2 evidence map, and operational runbooks — all in the umbrella repo under `.specweave/docs/`:

- **Customer quickstart** — `.specweave/docs/external/private-repos-quickstart.md`
- **Vendor security questionnaire** — `.specweave/docs/external/security-questionnaire-template.md`
- **Threat model & verification checklist** — `.specweave/docs/internal/security/0826-*.md`
- **SOC 2 evidence map** — `.specweave/docs/internal/compliance/0826-soc2-evidence-map.md`
- **Operations + rotation runbooks** — `.specweave/docs/internal/runbooks/0826-*.md`

<br/>

## Recent highlights (0.5.x)

- **0.5.129** — Studio Publish: one-click `git push` + open verified-skill.com submit pre-filled
- **0.5.12x** — Studio Find palette (`⌘⇧K`): search the registry from inside Studio
- **0.5.11x** — Engine selector in Create flow: choose Anthropic skill-creator *or* vskill native
- **0.5.10x** — Multi-project tabs, deterministic per-project port (3077–3177), bookmarkable URLs
- **0.5.0x** — A/B comparison with blind LLM judge, cross-model sweep, MCP-skill simulation mode

Full changelog → [github.com/anton-abyzov/vskill/releases](https://github.com/anton-abyzov/vskill/releases)

<br/>

## Learn more

| Topic | Where |
|---|---|
| Quick start & first install | [verified-skill.com/docs/getting-started](https://verified-skill.com/docs/getting-started) |
| Full CLI reference | [verified-skill.com/docs/cli-reference](https://verified-skill.com/docs/cli-reference) |
| Security model & 3-tier verification | [verified-skill.com/docs/security-guidelines](https://verified-skill.com/docs/security-guidelines) |
| Plugin marketplace | [verified-skill.com/docs/plugins](https://verified-skill.com/docs/plugins) |
| Submit a skill for verification | [verified-skill.com/docs/submitting](https://verified-skill.com/docs/submitting) |
| FAQ | [verified-skill.com/docs/faq](https://verified-skill.com/docs/faq) |
| Browse the registry | [verified-skill.com](https://verified-skill.com) |

<br/>

## Related projects

- [Persi, from the makers of SpecWeave](https://persi.dev/): a free desktop app for Mac, Windows and Linux, with iPhone and Android apps. It plans your work and runs coding agents such as Claude Code, Codex, Copilot and Gemini on your own machines and subscriptions.

<br/>

## Contributing

Issues and PRs welcome at [github.com/anton-abyzov/vskill](https://github.com/anton-abyzov/vskill). To submit a skill to the registry, see [verified-skill.com/docs/submitting](https://verified-skill.com/docs/submitting).

Inside this repo dependency install scripts are disabled (`.npmrc`): run `npm ci`, then `npm run setup` (rebuilds esbuild), and `npm run security:scan` before pushing — see [SECURITY.md](SECURITY.md).

## License

MIT

### Local experiments in Skill Studio

Open a source skill in **Tests → Improve with exact answers**. Use this for short canonical outputs such as classification labels. Use regular evaluations for prose, tools and integration work.

1. Enter an installed local Ollama GGUF model name. Studio uses loopback port 11434. It never pulls a model or switches provider. Use a trusted local server with cloud features disabled.
2. Enter development cases or draft them with the model. Correct the answers against independent evidence. Supply a separate holdout from different real examples. Each set takes 2–4 JSON objects with string fields `prompt` and `expected`, including at least two distinct answers. Remove sensitive content first.
3. Choose **3 or 5 trials** and **1–3 edit rounds** independently. Defaults are three trials and two edits. Review both sets and freeze them. Each trial scores every case once, matching the full reply after trimming outer whitespace and normalizing line endings. The same case order and seeds are used for every version within a split. Reusing the incumbent scores saves calls. Local model inference can still vary.
4. Each edit adds one instruction. All trials must agree on each case. Every edit must fix a failure without losing a pass. A tie, loss, mixed case or incomplete run keeps the original, even after an earlier gain. A perfect development score stops further proposals. Only the original and finalist see holdout prompts during final scoring. A stable original must leave room for improvement and the finalist must pass every holdout on every trial. Rotate holdouts after use. Inspect any candidate before copying it. No skill or benchmark is written.

**Cost and noise.** The ceiling is `((rounds + 1) × development cases + 2 × holdout cases) × trials + rounds` local chat calls, excluding the model check and optional draft. With four cases in each split, defaults allow 62 calls. Five trials at two rounds allow 102, and five at three allow 123. A run stops at ten minutes or after a single request takes 60 seconds. Cancellation disconnects the run. Incomplete generations cannot promote. Input and output token totals cover only calls reporting both counts.

**Download scores only** saves a JSON report in the browser. It includes the plan, generation usage, completed trial counts, paired differences, verdict and score range in percentage points. It excludes prompts, answers, model replies and the candidate. A zero range can hide cases trading places, so check mixed cases too. The range is an observation, not a confidence interval. Rerun the broader suite before adopting an edit.
