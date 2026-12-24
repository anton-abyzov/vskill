/** Install only authenticated, integrity-checked hosted private versions. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { detectInstalledAgents, getInstallableAgents, type AgentDefinition } from "../agents/agents-registry.js";
import { filterAgents } from "../utils/agent-filter.js";
import { resolveEffectiveSkillsDir } from "../installer/canonical.js";
import { ensureFrontmatter, stripClaudeFields } from "../installer/frontmatter.js";
import { installSkillToAgents } from "../installer/multi-install.js";
import { lstatOrNull } from "../installer/real-dirs.js";
import { skillDirIn } from "../installer/safe-segment.js";
import { getProjectRoot, readLockfile, writeLockfile, type SkillLockEntry } from "../lockfile/index.js";
import { nameMap } from "../lockfile/migration.js";
import { UNVERIFIED_EXIT_CODE } from "../lib/platform-security.js";
import { downloadPrivateSkill, resolvePrivateSkill, resolvePrivateTenant, type PrivateDownload, type PrivateTenant } from "../api/private-skills.js";
import { checkLocalInstallSafety } from "../blocklist/blocklist.js";
import { blockedReason, blockedUpdateMessage, blocklistAnswered, staleListNote, UNCHECKED, type EntrySafety } from "../blocklist/entry-safety.js";
import { yellow } from "../utils/output.js";
import { blockingSummary, bundleFacts, gateBundle, reportBundleGate, withoutAgentRulesFiles, type BundleGateResult } from "./bundle-gate.js";
import { exitCodeOf, raiseExitCode } from "./exit-code.js";
import { InstallRefusal, settleBundle } from "./install-trust.js";

/** The flags of the unverified gate, as on a public install. */
export interface PrivateGateFlags {
  /** Lifts a blocklist entry and hard-fail findings; the bundle still needs allowUnverified or a yes. Install only. */
  force?: boolean;
  allowUnverified?: boolean;
  /** Never prompt. */
  yes?: boolean;
}
export interface PrivateInstallOptions extends PrivateGateFlags {
  tenant: string;
  version?: string;
  global?: boolean;
  scope?: string;
  cwd?: boolean;
  agent?: string | string[];
  copy?: boolean;
  dryRun?: boolean;
}
export function privateInstallName(tenant: PrivateTenant, download: PrivateDownload): string {
  const clean = (value: string, max: number) => value.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max) || "skill";
  const identity = createHash("sha256").update(`${tenant.tenantId}\0${download.skill.id}`).digest("hex").slice(0, 12);
  return `private-${clean(tenant.slug, 16)}-${clean(download.skill.displayName || download.skill.name, 26)}-${identity}`;
}
const executablesOf = (download: PrivateDownload): string[] => download.manifest.filter((file) => file.mode === "100755").map((file) => file.path);
/** The files an install writes: agent rules files are reported and never installed. */
const installedFiles = (download: PrivateDownload): string[] => Object.keys(withoutAgentRulesFiles(download.files)).sort();

/** The names the blocklist may list the skill under; the lock keeps them for the check of a pinned copy. */
const namesOf = (download: PrivateDownload): string[] =>
  [...new Set([download.skill.name, download.skill.displayName].filter((name): name is string => !!name))];

/**
 * The blocklist check of a private repository (blocklist/entry-safety.ts): the
 * skill is looked up in the downloaded list only, so at most the anonymous
 * full list is requested. A list that cannot be read is said, not refused.
 */
async function blockedPrivateNames(names: Iterable<string>, contentHash: string, repoUrl: string | undefined): Promise<EntrySafety | null> {
  for (const name of new Set(names)) {
    const safety: EntrySafety = { ...(await checkLocalInstallSafety(name, contentHash, repoUrl)), ownSource: true };
    if (safety.blocked) return safety;
    const note = staleListNote(safety);
    if (note) console.log(yellow(`  ${note}`));
    if (!blocklistAnswered(safety)) {
      console.log(yellow(`  ${UNCHECKED}`));
      break;
    }
  }
  return null;
}

const blockedPrivateSkill = (download: PrivateDownload): Promise<EntrySafety | null> =>
  blockedPrivateNames(namesOf(download), download.contentHash, download.skill.repoUrl);

/**
 * The same check for a pinned copy, which `update` does not download: from the
 * lock entry alone. An entry without recorded names is looked up by its lock
 * name, its slug and its folder in the repository.
 */
export function blockedPinnedPrivateSkill(name: string, entry: SkillLockEntry): Promise<EntrySafety | null> {
  const slug = entry.hostedPrivate?.skillSlug?.replace(/^private:/, "");
  const folder = entry.sourceSkillPath?.split("/").at(-2);
  const names = [...(entry.hostedPrivate?.names ?? []), name, slug, folder].filter((n): n is string => !!n);
  return blockedPrivateNames(names, entry.sha, entry.sourceRepoUrl);
}

/** The whole-bundle scan of a public install (bundle-gate.ts). Throws on a hard-fail finding unless forced. */
function scanPrivateBundle(name: string, download: PrivateDownload, action: "install" | "update", force = false): BundleGateResult {
  const gate = gateBundle(download.files, { force, executables: executablesOf(download) });
  const refusal = reportBundleGate(gate, name);
  if (!refusal) return gate;
  throw new InstallRefusal(action === "install" ? `${refusal}\n  No files installed.` :
    `Refusing to update ${name}: blocking findings in ${gate.blocking.length} bundled file(s):\n${blockingSummary(gate)}\n  The installed copy was left as it is.`, 1);
}

/**
 * The unverified decision of a public install, for a bundle no public verdict
 * can cover: only an inert one goes on with no question. The platform is not
 * asked; the name appears in terminal output only.
 */
async function settlePrivateBundle(name: string, download: PrivateDownload, gate: BundleGateResult, action: "install" | "update", flags: PrivateGateFlags): Promise<void> {
  const args = {
    owner: "hosted-private", repo: "source", skillName: name, label: name, privateRepo: true,
    force: !!flags.force, allowUnverified: !!flags.allowUnverified, yes: !!flags.yes,
  };
  const settled = await settleBundle(args, { state: "ok" }, gate, { executables: executablesOf(download) });
  if (settled === "ok") return;
  throw new InstallRefusal(
    `Refusing to ${action} ${name}: unverified and not inert (more than markdown files, or scan findings). ` +
      `${action === "install" ? "No files installed." : "The installed copy was left as it is."} Rerun with --allow-unverified to ${action} on the local scan alone.`,
    UNVERIFIED_EXIT_CODE,
  );
}

/**
 * Whether every selected agent already has exactly the files this download
 * would write, and none that its recorded inventory would have removed.
 */
function onDiskAlready(name: string, download: PrivateDownload, agents: AgentDefinition[], scope: "user" | "project", projectRoot: string, recorded: Record<string, string[]>): boolean {
  const content = ensureFrontmatter(download.files["SKILL.md"], name, true);
  const stripped = stripClaudeFields(content, name);
  const executables = new Set(executablesOf(download));
  const next = installedFiles(download);
  return agents.every((agent) => {
    const dir = skillDirIn(resolveEffectiveSkillsDir(agent, { global: scope === "user", projectRoot }), name);
    if ((recorded[agent.id] ?? []).some((path) => !next.includes(path) && lstatOrNull(join(dir, ...path.split("/"))))) return false;
    return next.every((path) => {
      const file = join(dir, ...path.split("/"));
      const stat = lstatOrNull(file);
      if (!stat?.isFile()) return false;
      const isSkillMd = path === "SKILL.md";
      if (!isSkillMd && process.platform !== "win32" && ((Number(stat.mode) & 0o111) !== 0) !== executables.has(path)) return false;
      const expected = !isSkillMd ? download.files[path] : agent.id === "claude-code" ? content : stripped;
      return readFileSync(file).equals(Buffer.from(expected, "utf8"));
    });
  });
}
function supportsPrivateBundle(agent: AgentDefinition, scope: "user" | "project"): boolean {
  const sharedReader = agent.readsSharedSkills?.[scope === "user" ? "global" : "project"] === true;
  return !agent.isRemoteOnly && agent.installMode !== "clipboard" && (!agent.formatTransformer || sharedReader);
}
function assertInstallable(name: string, agents: AgentDefinition[], scope: "user" | "project"): void {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error("Invalid private install directory identity.");
  const unsupported = agents.filter((agent) => !supportsPrivateBundle(agent, scope));
  if (unsupported.length) throw new Error(`Hosted private bundles require native skill-folder support. Unsupported agents: ${unsupported.map((agent) => agent.id).join(", ")}. Use --agent codex or --agent claude-code.`);
}
/** Writes a bundle that scanPrivateBundle and settlePrivateBundle let through. */
function writeBundle(name: string, download: PrivateDownload, agents: AgentDefinition[], scope: "user" | "project", projectRoot: string, copy = false, previousFiles?: string[], previousFilesByAgent?: Record<string, string[]>): void {
  const files = Object.fromEntries(installedFiles(download).filter((path) => path !== "SKILL.md").map((path) => [path, download.files[path]]));
  const written = installSkillToAgents({
    skillName: name, rawContent: ensureFrontmatter(download.files["SKILL.md"], name, true), agents, scope, projectRoot, copy,
    bundleFiles: files, bundleExecutables: executablesOf(download), previousFiles, previousFilesByAgent,
  });
  if (!written.length) throw new Error("No agent files were installed.");
}
function lockEntry(tenant: PrivateTenant, slug: string, download: PrivateDownload, scope: "user" | "project", agents: AgentDefinition[], copy: boolean): SkillLockEntry {
  return {
    version: download.version, sha: download.contentHash, tier: "SCANNED", installedAt: new Date().toISOString(),
    source: `hosted-private:${tenant.tenantId}/${slug}`, sourceType: "hosted-private", sourcePrivate: true,
    sourceRepoUrl: download.skill.repoUrl, sourceSkillPath: download.skill.skillPath, sourceCommitSha: download.gitSha,
    scope, files: installedFiles(download),
    hostedPrivate: { tenantId: tenant.tenantId, tenantSlug: tenant.slug, skillId: download.skill.id, skillSlug: slug, names: namesOf(download), treeHash: download.treeHash, agents: agents.map((agent) => agent.id), agentFiles: Object.fromEntries(agents.map((agent) => [agent.id, installedFiles(download)])), copy },
  };
}
export async function installPrivateCommand(source: string | undefined, opts: PrivateInstallOptions): Promise<void> {
  try {
    if (!source || source.includes("/")) throw new Error("Use vskill install --tenant <account> <private-skill-name> [--version 1.0.0].");
    if (opts.scope && !["user", "project"].includes(opts.scope)) throw new Error("Scope must be user or project.");
    if (opts.global && opts.scope === "project") throw new Error("--global conflicts with --scope project.");
    const tenant = await resolvePrivateTenant(opts.tenant);
    const { row, slug } = await resolvePrivateSkill(tenant, source);
    const download = await downloadPrivateSkill(tenant, slug, row.id, opts.version);
    const scope = opts.global || opts.scope === "user" ? "user" : "project";
    const projectRoot = opts.cwd ? process.cwd() : getProjectRoot();
    const lockDir = scope === "user" ? join(homedir(), ".agents") : projectRoot;
    const name = privateInstallName(tenant, download);
    const existing = readLockfile(lockDir);
    const old = existing?.skills[name];
    if (old && (old.hostedPrivate?.tenantId !== tenant.tenantId || old.hostedPrivate?.skillId !== row.id)) {
      throw new Error("Install identity conflicts with an existing skill. No files installed.");
    }
    const requested = typeof opts.agent === "string" ? [opts.agent] : opts.agent;
    let agents = filterAgents(requested?.length ? getInstallableAgents() : await detectInstalledAgents(), requested);
    if (!requested?.length) {
      const skipped = agents.filter((agent) => !supportsPrivateBundle(agent, scope));
      if (skipped.length) console.log(`Skipping agents without native private bundle support: ${skipped.map((agent) => agent.id).join(", ")}.`);
      agents = agents.filter((agent) => supportsPrivateBundle(agent, scope));
    }
    if (!agents.length) throw new Error("No agents with native skill-folder support detected. Select one explicitly with --agent codex or --agent claude-code.");
    if (agents.some((agent) => !supportsPrivateBundle(agent, scope))) throw new Error("Hosted private bundles require native skill-folder support. Use --agent codex or --agent claude-code.");
    assertInstallable(name, agents, scope);
    const blocked = await blockedPrivateSkill(download);
    if (blocked && !opts.force) throw new InstallRefusal(`Refusing to install ${name}: it is ${blockedReason(blocked)}\n  No files installed.`, 1);
    if (blocked) console.log(yellow(`  --force: ${name} is ${blockedReason(blocked)}`));
    const gate = scanPrivateBundle(name, download, "install", !!opts.force);
    if (opts.dryRun) {
      const facts = bundleFacts(gate, executablesOf(download));
      if (!(facts.docsOnly && facts.clean) && !opts.allowUnverified) {
        console.log(`Unverified and not inert (${facts.reasons.join(", ")}): the install asks first, and needs --allow-unverified without a terminal.`);
      }
      console.log(`Would install private ${name}@${download.version} for ${agents.map((a) => a.id).join(", ")} (${scope}).`);
      return;
    }
    const previousInventories = privateAgentFiles(old);
    const copy = opts.copy ?? old?.hostedPrivate?.copy ?? false;
    await settlePrivateBundle(name, download, gate, "install", opts);
    writeBundle(name, download, agents, scope, projectRoot, copy, old?.files, previousInventories);
    const now = new Date().toISOString();
    const lock = existing ?? { version: 1 as const, agents: [], skills: nameMap<SkillLockEntry>(), createdAt: now, updatedAt: now };
    const next = lockEntry(tenant, slug, download, scope, agents, copy);
    next.hostedPrivate!.agents = [...new Set([...(old?.hostedPrivate?.agents ?? []), ...next.hostedPrivate!.agents])];
    next.hostedPrivate!.agentFiles = { ...previousInventories, ...next.hostedPrivate!.agentFiles };
    lock.skills[name] = { ...next, ...(opts.version ? { pinnedVersion: opts.version } : {}) };
    lock.agents = [...new Set([...lock.agents, ...agents.map((a) => a.id)])];
    writeLockfile(lock, lockDir);
    console.log(`Installed private ${name}@${download.version} (${scope}).${opts.version ? " Version pinned." : ""}`);
  } catch (error) {
    console.error((error as Error).message);
    raiseExitCode(exitCodeOf(error));
  }
}

function privateAgentFiles(entry?: SkillLockEntry): Record<string, string[]> {
  if (!entry?.hostedPrivate) return {};
  return Object.fromEntries(entry.hostedPrivate.agents.map((id) => [id, entry.hostedPrivate!.agentFiles?.[id] ?? entry.files ?? []]));
}

/**
 * updateCommand branches here before source parsing or any public lookup.
 * Throws InstallRefusal when the new bundle may not be written. There is no
 * override for a blocklist entry or hard-fail findings, as on a public update.
 */
export async function updateHostedPrivateSkill(name: string, entry: SkillLockEntry, agents: AgentDefinition[], projectRoot: string, flags: Omit<PrivateGateFlags, "force"> = {}): Promise<SkillLockEntry> {
  const provenance = entry.hostedPrivate;
  if (!provenance || !entry.sourcePrivate) throw new Error("Hosted private skill is missing its tenant provenance.");
  const tenant = await resolvePrivateTenant(provenance.tenantSlug);
  if (tenant.tenantId !== provenance.tenantId) throw new Error("Account identity changed; refusing to replace a private skill.");
  const download = await downloadPrivateSkill(tenant, provenance.skillSlug, provenance.skillId);
  const unchanged = entry.version === download.version && provenance.treeHash === download.treeHash;
  const selected = agents.filter((agent) => provenance.agents.includes(agent.id));
  if (!selected.length) throw new Error("None of this private skill's installed agents are selected.");
  const scope = entry.scope ?? "project";
  const inventories = privateAgentFiles(entry);
  const nextFiles = installedFiles(download);
  const inventoryChanged = selected.some((agent) => JSON.stringify(inventories[agent.id]) !== JSON.stringify(nextFiles));
  const nextInventories = { ...inventories, ...Object.fromEntries(selected.map((agent) => [agent.id, nextFiles])) };
  // A shared lock version cannot prove every agent copy is current: an earlier
  // --agent update or a partial install may have left another copy behind.
  const lockCurrent = unchanged && !inventoryChanged && !!provenance.agentFiles;
  assertInstallable(name, selected, scope);
  // Ahead of the unchanged skip: a copy that is current is still not safe.
  const blocked = await blockedPrivateSkill(download);
  if (blocked) throw new InstallRefusal(blockedUpdateMessage(name, blocked, scope === "user"), 1);
  const gate = scanPrivateBundle(name, download, "update");
  // Nothing to write, so nothing to ask: at most the lock's inventory is
  // refreshed (older versions recorded agent rules files, or no inventory per
  // agent). Any copy that differs is rewritten, through the gate.
  if (!(unchanged && onDiskAlready(name, download, selected, scope, projectRoot, inventories))) {
    await settlePrivateBundle(name, download, gate, "update", { allowUnverified: flags.allowUnverified, yes: flags.yes });
    writeBundle(name, download, selected, scope, projectRoot, provenance.copy, entry.files, inventories);
  }
  if (lockCurrent) return entry;
  return { ...entry, ...lockEntry(tenant, provenance.skillSlug, download, scope, selected, provenance.copy),
    hostedPrivate: { ...provenance, names: namesOf(download), treeHash: download.treeHash, agentFiles: nextInventories } };
}
