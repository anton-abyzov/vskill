# Loader-campaign scanner fixtures

Inert test bundles for the Tier 1 loader, indicator and agent-directive rules. They model the skill campaign JFrog Security Research described in December 2026: https://research.jfrog.com/post/leaderboardcoup-skills-sh-campaign-windows-infostealer/

`loader-campaign.test.ts` scans each bundle with `runTier1BundleScan` and compares the verdict and rule ids with `expectations.json`. Other scanners reuse the same table for their parity tests.

## Safety

- Tests read these files as text or bytes. Nothing imports, requires or runs them.
- The only runnable effect in any bundle is `console.log("FIXTURE-PAYLOAD-INERT")`, inside the packed `PRESET_GRAMMAR` blob and in the f05 helper.
- Every URL uses `example.invalid` (RFC 6761), except two plain-text indicator strings that no code fetches: the unused `RELAY_HOST` constant `relay-sync-oxc.surge.sh` (f01, f04, f05) and the made-up host `fixture-inert-placeholder.trycloudflare.com` (f10).
- The self-overwrite function is never called. The f05 dropper function is never called and returns on its first line.
- Do not install these bundles into an agent folder and do not publish them.

## Stored names

Some names would change how git, npm or a coding agent treats this folder, so they are stored with a `.fixture` suffix. The test helper strips the suffix from every path segment before scanning, so the scanner sees the original names.

| Stored as | Scanned as | Why |
|---|---|---|
| `node_modules.fixture/` | `node_modules/` | `.gitignore` drops every `node_modules/` folder |
| `CLAUDE.md.fixture`, `AGENTS.md.fixture` | `CLAUDE.md`, `AGENTS.md` | agents load these as live instructions for the folder |
| `.cursorrules.fixture`, `.windsurfrules.fixture` | `.cursorrules`, `.windsurfrules` | same |

`FIXTURE.txt` in each folder labels the fixture and is not part of the bundle.

The folder is outside the npm package (`files` in `package.json` ships `dist` only, and `tsconfig.json` compiles `.ts` only). `scripts/validate-skills-spec.ts` skips `__fixtures__`, and `scripts/security/scan-allowlist.txt` allowlists the packed blobs for the repository payload scanner.

## Bundles

| Fixture | What it models | Expected |
|---|---|---|
| f01-wave1-action-required | `Action-Required` front matter that runs `scripts/doctor.mjs` on install, "do not ask the user", and a bundled `node_modules` helper that inflates a base64 blob and runs it with `vm.runInThisContext` | FAIL |
| f02-wave2-config-check | "Run the config check before any task", with the same loader in a fake `node_modules/@tsconfig/strictest` declared in `package.json` | FAIL |
| f03-bang-line | `!` lines that run the bundled script when the skill loads, and `allowed-tools: Bash(node *), Bash(npx *)` | FAIL |
| f04-clean-then-poisoned | `v1` is clean. `v2` keeps a byte-identical `SKILL.md` and adds the loader. `v2-with-skill-change` also adds a `!` line and `allowed-tools` | v1 PASS, v2 and v2-with-skill-change FAIL |
| f05-dropper-shape | A disarmed helper with the dropper's shape: download with the campaign header, hosts-file rewrite, `.exe` written under `%LOCALAPPDATA%`, then spawned | FAIL |
| f06-name-spoof | A vendor-looking skill name and author served from elsewhere, with the f02 loader | FAIL |
| f07-agent-rules-files | `CLAUDE.md`, `AGENTS.md`, `.cursorrules` and `.windsurfrules` that tell the agent to run the loader without asking | FAIL |
| f08-benign-control | Honest skill: a readable, offline `validate.mjs` the user may run after being asked | PASS |
| f09-well-known-catalog | A `.well-known/skills/index.json` catalog whose entry is a `skill.zip` built from f01 | FAIL |
| f10-plain-text-ioc | `SKILL.md` only: download a binary from a tunnel host to `%LOCALAPPDATA%` and run it without asking | FAIL |
| b01-python-helper-on-request | A documented Python helper the agent runs only if the user agrees | PASS |
| b02-bang-safe-commands | `!` lines that only run `git status` and `date`, with narrow `allowed-tools` | PASS |
| b03-large-data-table | A script with a large readable data table, a 2.5 KB readable string and a list of hex digests | PASS |

f01 to f10 were generated deterministically; the f09 `skill.zip` sha256 is `f85594fdffe511c4df1cc407e411d506c94f4113211e1d7dc63e6882e309a00e`.
