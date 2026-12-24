#!/usr/bin/env node

import { Command } from "commander";
import { createRequire } from "node:module";
import { red } from "./utils/output.js";

const require = createRequire(import.meta.url);
const pkg = require("../package.json");

const program = new Command();

program
  .name("vskill")
  .description("Secure multi-platform AI skill installer -- scan before you install")
  .version(pkg.version, "-v, --version")
  // 0932: program options are only read before the subcommand, so
  // `vskill install x --version 1.0.0` reaches install instead of printing
  // the CLI version. `vskill -v` and `vskill --version` still print it.
  .enablePositionalOptions();

/** Print a usage error to stderr and exit 1, without a stack trace. */
function failUsage(message: string): never {
  console.error(red(message));
  process.exit(1);
}

function collect(val: string, acc: string[]): string[] {
  acc.push(val);
  return acc;
}

program
  .command("install [source]")
  .alias("i")
  .description("Install a skill from GitHub after security scan")
  .option("--skill <name>", "Skill name within a multi-skill repo")
  .option("--plugin <name>", "Plugin name (checks marketplace.json, then plugins/ folder)")
  .option("--plugin-dir <path>", "Local plugin directory path")
  .option("--repo <owner/repo>", "GitHub repo to install from (use with --plugin or --all)")
  .option("--all", "Install all plugins from --repo marketplace")
  .option("--global", "Install to global agent directories")
  .option("--force", "Install despite hard-fail scan findings (loader and indicator rules, bundled node_modules); never skips the verdict check, so it still needs an approved verdict or --allow-unverified")
  .option("--allow-unverified", "Install without a verdict for this exact folder. A skill installs with no prompt only when verified-skill.com approved this exact folder or every file is a markdown text with no findings; anything else (images, SVG, PDF, fonts, LICENSE, .txt, data files and scripts included) prompts, or exits 3 without a terminal. Content inside markdown that the text tells the agent to run is left to the platform review")
  .option("--agent <id>", "Install to specific agent only (repeatable)", collect, [])
  .option("--cwd", "Install relative to current directory instead of project root")
  .option("--copy", "Install as independent copies instead of symlinks (default: symlink)")
  .option("--select", "Interactively select skills and agents (default: install all)")
  .option("--only-skills <names>", "Only install specific skills from a plugin (comma-separated)")
  // 0724 T-006: opt out of the claude-plugin enable step (file extraction + lockfile only)
  .option("--no-enable", "Install skill files + lockfile entry but skip claude plugin install (skill is on disk but not enabled)")
  // 0724 T-006: explicit user|project scope (mirrors enable/disable). Default behaviour preserved when neither is passed.
  .option("--scope <scope>", "Plugin enable scope: user|project (default mirrors --global)")
  // 0724 T-006: dry-run preview of the would-be invocations
  .option("--dry-run", "Preview install / enable invocations without executing them")
  .option("-y, --yes", "Skip all prompts, use defaults (all skills, all agents, project scope, symlink)")
  // 0839 T-010 / ADR-002: per-call tenant override for private-skill resolution.
  // Highest priority — beats VSKILL_TENANT env and config.json `currentTenant`.
  .option("--tenant <slug>", "Tenant slug for private-skill resolution (overrides config + env)")
  .option("--version <version>", "Install and pin an exact published version (owner/repo/skill, or a hosted private skill with --tenant)")
  .action(async (source: string | undefined, opts) => {
    // 0932: `owner/repo/skill@1.2.3` is the same as `--version 1.2.3`.
    const { splitVersionSuffix } = await import("./lib/registry-version.js");
    if (source) {
      const split = splitVersionSuffix(source);
      if (split.version) {
        if (opts.version && opts.version !== split.version) {
          failUsage(`Conflicting versions: ${source} and --version ${opts.version}.`);
        }
        source = split.source;
        opts.version = split.version;
      }
    }
    if (opts.tenant && (!source || !source.includes("/"))) {
      const { installPrivateCommand } = await import("./commands/install-private.js");
      await installPrivateCommand(source, opts);
      return;
    }
    if (opts.version && (!source || source.includes("://") || source.split("/").length !== 3)) {
      failUsage("--version needs owner/repo/skill, or a hosted private skill with --tenant.");
    }
    const { addCommand } = await import("./commands/add.js");
    const { isRefusal, exitCodeOf } = await import("./commands/exit-code.js");
    await addCommand(source, opts).catch((err: unknown) => {
      if (!isRefusal(err)) throw err;
      console.error(red(err.message));
      process.exit(exitCodeOf(err));
    });
  });

// 0724 T-002: enable a previously-installed skill (flip enabledPlugins back on).
program
  .command("enable <name>")
  .description("Enable a previously-installed skill in Claude Code (flip enabledPlugins on)")
  .option("--scope <scope>", "Settings scope: user|project (default: user)", "user")
  .option("--dry-run", "Print the claude plugin install invocation without running it")
  .option("-V, --verbose", "Verbose output (resolved paths, exit codes)")
  .option("--json", "Emit machine-readable JSON")
  .action(async (name: string, opts) => {
    const { enableCommand } = await import("./commands/enable.js");
    await enableCommand(name, opts);
  });

// 0724 T-002: disable an installed skill without removing files.
program
  .command("disable <name>")
  .description("Disable a skill in Claude Code (remove enabledPlugins entry; on-disk files untouched)")
  .option("--scope <scope>", "Settings scope: user|project (default: user)", "user")
  .option("--dry-run", "Print the claude plugin uninstall invocation without running it")
  .option("-V, --verbose", "Verbose output (resolved paths, exit codes)")
  .option("--json", "Emit machine-readable JSON")
  .action(async (name: string, opts) => {
    const { disableCommand } = await import("./commands/disable.js");
    await disableCommand(name, opts);
  });

program
  .command("init")
  .description("Detect installed AI agents, create lockfile, and sync core skills")
  .option("--agent <id>", "Sync to specific agent even if not installed (repeatable)", collect, [])
  .action(async (opts) => {
    const { initCommand } = await import("./commands/init.js");
    await initCommand(opts);
  });

// 0822: vskill clone — fork an installed skill (or whole plugin) under a new
// authorship. Deep-copies the source, rewrites `name`/`author`/`version` in
// SKILL.md frontmatter, writes fork provenance to `.vskill-meta.json`, and
// optionally scaffolds a GitHub repo via `gh`.
program
  .command("clone [source]")
  .description(
    "Fork an installed skill (or whole plugin) — deep-copy with new authorship and provenance",
  )
  .option(
    "--target <kind>",
    "Target shape: standalone | plugin | new-plugin (interactive prompt if omitted)",
  )
  .option("--path <dir>", "Destination directory (for --target standalone or new-plugin)")
  .option(
    "--plugin <name-or-path>",
    "Existing plugin path (--target plugin); OR plugin name to bulk-clone every skill in it (whole-plugin clone)",
  )
  .option("--plugin-name <name>", "New plugin name (--target new-plugin)")
  .option("--author <name>", "Author name (default: git config user.name)")
  .option("--namespace <ns>", "Namespace for the cloned skill (default: slugified --author)")
  .option("--github", "Scaffold a GitHub repo via `gh` after files commit (--target new-plugin only)")
  .option("--force", "Overwrite an existing target")
  .option("--source <kind>", "Pin source location: project | personal | cache (auto-detect if omitted)")
  .option("--dry-run", "Print planned actions without writing")
  .option("-y, --yes", "Auto-confirm all prompts (non-interactive bulk clone)")
  .action(async (source: string | undefined, opts) => {
    const { cloneCommand } = await import("./commands/clone.js");
    await cloneCommand(source, opts);
  });

program
  .command("scan <path>")
  .description("Run the tier-1 security scan on a skill folder (every file) or a single file")
  .action(async (path: string) => {
    const { scanCommand } = await import("./commands/scan.js");
    await scanCommand(path);
  });

program
  .command("list")
  .description("List installed skills or detected agents")
  .option("--agents", "Show all 39 known agents with installed status")
  // 0724 T-005: per-scope enable status table joining lockfile with settings.json reads.
  .option("--installed", "Show installed skills with enabled/disabled status per scope")
  .option("--json", "Output as JSON")
  .option("--global", "List user-level skills (~/.agents/vskill.lock); the default outside a project")
  .action(async (opts) => {
    const { listCommand } = await import("./commands/list.js");
    await listCommand(opts);
  });

program
  .command("remove <skill-names...>")
  .description("Remove an installed skill from all agents (several names are removed together)")
  .option("--global", "Only remove from global agent directories")
  .option("--local", "Only remove from local agent directories")
  .option("--force", "Skip confirmation and proceed even if not in lockfile")
  // 0724 T-007: structured per-agent JSON output (matches enable/disable shape).
  .option("--json", "Emit machine-readable JSON of the per-agent action report")
  .action(async (skillNames: string[], opts) => {
    const { removeCommand } = await import("./commands/remove.js");
    await removeCommand(skillNames, opts);
  });

// 0894: check skill folders across every agent's dirs; --fix repairs links.
program
  .command("doctor")
  .description("Check skill folders across agents: duplicates, divergent copies, broken or redundant links")
  .option("--global", "Scan global (user) skill folders only")
  .option("--project", "Scan the current project's skill folders only")
  .option("--json", "Output the report as JSON")
  .option("--fix", "Remove broken and redundant links; replace byte-identical copies with links (lock entries with nothing on disk are only reported)")
  .action(async (opts: { global?: boolean; project?: boolean; json?: boolean; fix?: boolean }) => {
    const { doctorCommand } = await import("./commands/doctor.js");
    await doctorCommand(opts);
  });

program
  .command("find <query>")
  .alias("search")
  .description("Search the verified-skill.com registry")
  .option("--limit <n>", "Max results (default 7, up to 30)", parseInt)
  .option("--json", "Output raw JSON")
  .action(async (query: string, opts: { limit?: number; json?: boolean }) => {
    const { findCommand } = await import("./commands/find.js");
    await findCommand(query, { limit: opts.limit, json: opts.json });
  });

program
  .command("update [skill]")
  .description("Update installed skills from their source")
  .option("--all", "Update all installed skills")
  .option("--force", "Override version pin for this update")
  .option("--agent <id>", "Update only for specific agent (repeatable)", collect, [])
  .option("--global", "Update user-level skills (~/.agents/vskill.lock); the default outside a project")
  .option("--allow-unverified", "Update when verified-skill.com cannot vouch for the new version (local scan only); required in non-interactive runs")
  .option("-y, --yes", "Never prompt (an unverified update that is not inert then needs --allow-unverified)")
  .action(async (skill: string | undefined, opts) => {
    const { updateCommand } = await import("./commands/update.js");
    await updateCommand(skill, opts);
  });

program
  .command("stamp-versions")
  .description("Inject version: \"1.0.0\" into local SKILL.md files that lack a version (default: dry-run)")
  .option("--write", "Actually modify files (without this flag, prints what would change)")
  .option("--root <dir...>", "Override roots to walk (defaults to ~/.claude/skills + ~/.claude/plugins/cache)")
  .option("--version <semver>", "Version string to stamp (default: 1.0.0)")
  .option("--json", "Emit JSON report instead of human-readable output")
  .action(async (opts) => {
    const { stampVersionsCommand } = await import("./commands/stamp-versions.js");
    await stampVersionsCommand({
      root: opts.root,
      version: opts.version,
      write: opts.write,
      json: opts.json,
    });
  });

program
  .command("repair-skills")
  .description("Detect and restore corrupted SKILL.md files (duplicated name or description). Default: dry-run.")
  .option("--write", "Actually restore files (without this flag, prints what would change)")
  .option("--root <dir...>", "Override roots to walk (defaults to all known cross-tool skill dirs)")
  .option("--source-root <dir>", "Where to look for pristine sources (default: ~/.claude/plugins/marketplaces)")
  .option("--json", "Emit JSON report instead of human-readable output")
  .action(async (opts) => {
    const { repairSkillsCommand } = await import("./commands/repair-skills.js");
    await repairSkillsCommand({
      root: opts.root,
      sourceRoot: opts.sourceRoot,
      write: opts.write,
      json: opts.json,
    });
  });

program
  .command("submit [source]")
  .description(
    "Submit a skill for verification on verified-skill.com (owner/repo, or no argument inside a pushed git checkout)",
  )
  .option("--skill <name>", "Skill name within a multi-skill repo (default: the local SKILL.md name, else the repo name)")
  .option("--path <path>", "Path to SKILL.md within the repo")
  .option("--browser", "Use browser-based GitHub OAuth instead of API")
  .option("--private", "Publish only to an authenticated private account")
  .option("--tenant <slug>", "Account that owns the private skill")
  // --wait is declared before --no-wait so neither sets a default: a public
  // submit returns at once unless --wait is given, a private one waits unless
  // --no-wait is given.
  .option("--wait", "Follow the submission until it is published or rejected (about 5 minutes at most)")
  .option("--no-wait", "Return after creating a private submission")
  .option("--submission <id>", "Show (or with --wait, follow) an existing submission")
  .action(async (source: string | undefined, opts) => {
    if (opts.private) {
      const { submitPrivateCommand } = await import("./commands/submit-private.js");
      await submitPrivateCommand(source, opts);
      return;
    }
    const { submitCommand } = await import("./commands/submit.js");
    await submitCommand(source, opts);
  });

program
  .command("audit [path]")
  .description("Audit a local project for security vulnerabilities")
  .option("--json", "Output results as JSON")
  .option("--ci", "Output SARIF v2.1.0 for CI integration")
  .option("--report [path]", "Generate markdown report")
  .option("--fix", "Include suggested fixes for each finding")
  .option("--tier1-only", "Skip LLM analysis, use regex patterns only")
  .option("--exclude <patterns>", "Comma-separated exclude patterns")
  .option("--severity <level>", "Minimum severity to report")
  .option("--max-files <n>", "Maximum files to scan (default: 500)")
  .action(async (path: string | undefined, opts) => {
    const { auditCommand } = await import("./commands/audit.js");
    await auditCommand(path || ".", {
      json: opts.json,
      ci: opts.ci,
      report: opts.report,
      fix: opts.fix,
      tier1Only: opts.tier1Only,
      exclude: opts.exclude,
      severity: opts.severity,
      maxFiles: opts.maxFiles,
    });
  });

program
  .command("audit-webmcp [urls...]")
  .description("Audit the WebMCP tools websites register (headless Chromium; never runs a tool)")
  .option("--urls-file <path>", "File with one URL per line (# comments allowed)")
  .option("--json", "Output JSON (JSONL, one site per line, for several URLs)")
  .option("--out <file>", "Write the report to a file (JSON for one URL, JSONL for a batch)")
  .option("--concurrency <n>", "Sites scanned in parallel (default: 4)")
  .option("--timeout <ms>", "Page load timeout per site in ms (default: 30000)")
  .option("--fail-on <severity>", "Exit 1 if any finding is at or above: critical|high|medium|low|info")
  .option("--executable-path <path>", "Chromium or chrome-headless-shell binary to use")
  .action(async (urls: string[], opts) => {
    const { auditWebmcpCommand } = await import("./commands/audit-webmcp.js");
    await auditWebmcpCommand(urls ?? [], {
      urlsFile: opts.urlsFile,
      json: opts.json,
      out: opts.out,
      concurrency: opts.concurrency,
      timeout: opts.timeout,
      failOn: opts.failOn,
      executablePath: opts.executablePath,
    });
  });

program
  .command("check <skill-name> [path]")
  .description("Preflight: verify declared MCPs, secrets, runtime, and tests for a skill")
  .option("--json", "Emit machine-readable JSON instead of human output")
  .action(async (skillName: string, path: string | undefined, opts: { json?: boolean }) => {
    const { checkCommand } = await import("./commands/check.js");
    await checkCommand(skillName, { json: opts.json, root: path });
  });

program
  .command("info <skill-name>")
  .description("Display detailed information about a skill from the registry")
  .action(async (skillName: string) => {
    const { infoCommand } = await import("./commands/info.js");
    await infoCommand(skillName);
  });

program
  .command("versions <skill-name>")
  .description("List published versions for a skill")
  .option("--diff", "Show unified diff between installed and latest (or --from/--to)")
  .option("--from <version>", "Start version for diff comparison")
  .option("--to <version>", "End version for diff comparison")
  .option("--json", "Output as JSON")
  .action(async (skillName: string, opts: { diff?: boolean; from?: string; to?: string; json?: boolean }) => {
    const { versionsCommand } = await import("./commands/versions.js");
    await versionsCommand(skillName, opts);
  });

program
  .command("diff <skill> <from> <to>")
  .description("Show multi-file diff between two versions of a skill")
  .option("--stat", "Summary only (filename +N -M per file + total)")
  .option("--json", "Machine-readable raw compare response")
  .option("--files <pattern>", "Glob filter (minimatch)")
  .action(async (skill: string, from: string, to: string, opts: { stat?: boolean; json?: boolean; files?: string }) => {
    const { diffCommand } = await import("./commands/diff.js");
    await diffCommand(skill, from, to, opts);
  });

program
  .command("blocklist [subcommand] [name]")
  .description("Manage the malicious skills blocklist")
  .action(async (subcommand?: string, name?: string) => {
    const { blocklistCommand } = await import("./commands/blocklist.js");
    await blocklistCommand(subcommand || "list", name);
  });

program
  .command("eval [subcommand] [target]")
  .description("Eval commands: serve, init, run, coverage, generate-all")
  .option("-f, --force", "init/generate-all: overwrite existing evals.json. serve: force-restart any existing vskill server on the port")
  .option("--type <type>", "Test type for eval init: unit, integration, or all (default: unit)")
  .option("--root <path>", "Root directory to scan for skills (default: current dir)")
  .option("--port <number>", "Port for eval UI server (default: 3077)")
  .option("--concurrency <number>", "Max concurrent LLM calls (default: 5 for API, 1 for CLI)")
  .option("--judge-model <provider/model>", "Use a separate model for assertion judging")
  .option("--no-cache", "Bypass judge result cache")
  .option("--models <list>", "Comma-separated model specs for sweep (e.g., 'anthropic/claude-sonnet-4,openrouter/meta-llama/llama-3.1-70b')")
  .option("--judge <provider/model>", "Judge model for sweep (e.g., 'anthropic/claude-sonnet-4')")
  .option("--runs <number>", "Number of iterations per model in sweep (default: 1)")
  .option("--batch", "Use Anthropic Batch API for judge calls (50% cost savings, requires anthropic provider)")
  .option("--baseline", "Run each model with AND without skill to measure skill amplification")
  .action(async (subcommand?: string, target?: string, opts?: any) => {
    const { evalCommand } = await import("./commands/eval.js");
    await evalCommand(subcommand || "coverage", target, opts);
  });

program
  .command("studio")
  .description("Launch the Skill Studio UI for local skill development")
  .option("--root <path>", "Root directory (default: current dir)")
  .option("--port <number>", "Port for Skill Studio server")
  .option("-f, --force", "Force-restart: stop any existing vskill server on the port and start fresh")
  // 0832 T-003/T-004: process-lifecycle flags — print running instances or
  // replace them before starting fresh. See 0832 spec for AC trace.
  .option("--status", "Print one line per running studio instance (pid, port, source, startedAt) and exit")
  .option("--replace", "Stop every running studio instance (SIGTERM 3s grace → SIGKILL), then start fresh")
  .action(
    async (opts: {
      root?: string;
      port?: string;
      force?: boolean;
      replace?: boolean;
      status?: boolean;
    }) => {
      const { resolve } = await import("node:path");
      const { runEvalServe } = await import("./commands/eval/serve.js");
      const root = opts.root ? resolve(opts.root) : resolve(".");
      const port = opts.port ? parseInt(opts.port, 10) : null;
      await runEvalServe(root, port, {
        force: !!opts.force,
        replace: !!opts.replace,
        status: !!opts.status,
      });
    },
  );

program
  .command("marketplace [subcommand]")
  .alias("mp")
  .description("Manage marketplace.json — sync plugins, list entries")
  .option("--dry-run", "Preview changes without writing")
  .option("--cwd <path>", "Root directory containing .claude-plugin/ (default: project root)")
  .action(async (subcommand = "sync", opts) => {
    const { marketplaceCommand } = await import("./commands/marketplace.js");
    await marketplaceCommand(subcommand, opts);
  });

program
  .command("cleanup")
  .description("Reconcile missing plugin registrations while preserving shared caches")
  // 0724 T-008: preview the would-be uninstall invocations + reconciliation summary.
  .option("--dry-run", "Preview stale plugin uninstalls without executing them")
  .action(async (opts) => {
    const { cleanupCommand } = await import("./commands/cleanup.js");
    await cleanupCommand(opts);
  });

program
  .command("pin <skill> [version]")
  .description("Pin a skill to prevent automatic updates")
  .action(async (skill: string, version?: string) => {
    const { pinCommand } = await import("./commands/pin.js");
    await pinCommand(skill, version);
  });

program
  .command("unpin <skill>")
  .description("Remove version pin from a skill")
  .action(async (skill: string) => {
    const { unpinCommand } = await import("./commands/pin.js");
    await unpinCommand(skill);
  });

program
  .command("outdated")
  .description("Check installed skills for available updates")
  .option("--json", "Output as JSON")
  .option("--global", "Check user-level skills (~/.agents/vskill.lock); the default outside a project")
  .action(async (opts: { json?: boolean; global?: boolean }) => {
    const { outdatedCommand } = await import("./commands/outdated.js");
    await outdatedCommand(opts);
  });

// 0670: vskill skill {new|import|list|info|publish} — skill-builder workflow.
const { registerSkillCommand } = await import("./commands/skill.js");
registerSkillCommand(program);

// 0793: vskill plugin {new} — plugin authoring (Claude Code's CLI has no
// `claude plugin new` so vskill owns this scaffolder; schema validation
// delegates to `claude plugin validate`).
const { registerPluginCommand } = await import("./commands/plugin.js");
registerPluginCommand(program);

// 0702: vskill keys {set|list|remove|path} — cross-platform API key storage.
program
  .command("keys [subcommand] [provider]")
  .description("Manage API keys stored at ~/.vskill/keys.env (set|list|remove|path)")
  .action(async (subcommand?: string, provider?: string) => {
    const { keysCommand } = await import("./commands/keys.js");
    await keysCommand(subcommand, provider);
  });

// 0826: vskill auth {login|status|logout} — GitHub Device Flow for private skills.
program
  .command("auth [subcommand]")
  .description("Sign in to GitHub for private skill access (login [--repos]|status|logout)")
  .allowUnknownOption(true)
  .allowExcessArguments(true)
  .action(async (subcommand?: string, _opts?: unknown, command?: { args?: string[] }) => {
    const { authCommand } = await import("./commands/auth.js");
    const argv = command?.args ?? (subcommand ? [subcommand] : []);
    const exit = await authCommand(argv, {
      io: {
        stdout: process.stdout,
        stderr: process.stderr,
      },
    });
    if (exit !== 0) process.exit(exit);
  });

// 0839 T-008: vskill orgs {list|use|current} — manage the active tenant.
program
  .command("orgs [subcommand] [slug]")
  .description("Manage the active tenant for private-skill access (list|use|current)")
  .allowUnknownOption(true)
  .action(async (subcommand?: string, slug?: string, _opts?: unknown, command?: { args?: string[] }) => {
    const { orgsCommand } = await import("./commands/orgs.js");
    const argv = command?.args ?? [
      ...(subcommand ? [subcommand] : []),
      ...(slug ? [slug] : []),
    ];
    const exit = await orgsCommand(argv, {
      io: {
        stdout: process.stdout,
        stderr: process.stderr,
      },
    });
    if (exit !== 0) process.exit(exit);
  });

// 0839 T-009: vskill whoami — single-screen identity summary.
program
  .command("whoami")
  .description("Show the current GitHub login, active tenant, and tenant list")
  .action(async () => {
    const { whoamiCommand } = await import("./commands/whoami.js");
    const exit = await whoamiCommand([], {
      io: {
        stdout: process.stdout,
        stderr: process.stderr,
      },
    });
    if (exit !== 0) process.exit(exit);
  });

program.parse();
