// ---------------------------------------------------------------------------
// vskill update -- update installed skills
// ---------------------------------------------------------------------------

import { exitCodeOf, raiseExitCode } from "./exit-code.js";
import {
  blockedUpdateMessage,
  blocklistAnswered,
  checkEntrySafety,
  checkRegistryRecord,
  staleListNote,
  UNCHECKED,
} from "../blocklist/entry-safety.js";
import { readFileSync, existsSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import os from "node:os";
import { readLockfile, writeLockfile } from "../lockfile/index.js";
import { resolveLockTargets, type LockTarget } from "../lockfile/scope.js";
import { resolveAgentGlobalSkillsDir } from "../agents/global-dirs.js";
import type { AgentDefinition } from "../agents/agents-registry.js";
import { resolveTilde } from "../utils/paths.js";
import type { SkillLockEntry, VskillLock } from "../lockfile/types.js";
import { ensureSkillMdNaming } from "../installer/migrate.js";
import { installSymlink } from "../installer/canonical.js";
import { installedSkillDirs, removeStaleFiles } from "../installer/installed-files.js";
import { lstatOrNull, writeFileInside } from "../installer/real-dirs.js";
import { safeSkillName } from "../installer/safe-segment.js";
import { decodeStrictUtf8 } from "../shared/strict-text.js";
import { getSkill } from "../api/client.js";
import { detectInstalledAgents } from "../agents/agents-registry.js";
import { filterAgents } from "../utils/agent-filter.js";
import { runTier1Scan } from "../scanner/index.js";
import { hardFailIds } from "../scanner/judge-guard.js";
import { parseSource } from "../resolvers/source-resolver.js";
import { isPrivateSource, unconfirmedSkipNote } from "../lib/private-source.js";
import { fetchFromSource, fetchGitHubSourceBundle, computeSha, type FetchedBundle } from "../updater/source-fetcher.js";
import { gateBundle, blockingSummary, bundleFacts, withoutAgentRulesFiles } from "./bundle-gate.js";
import { isAgentRulesFile } from "../scanner/bundle-scan.js";
import { decideRegistryTier, printTierDecision, tierAfterMetadataBump, tierWithoutTreeVerdict } from "../lib/registry-tier.js";
import { collectDeprecations, deprecationNotice, readDeprecation } from "../lib/deprecation.js";
import {
  resolveVersion,
  extractFrontmatterVersion,
  setFrontmatterVersion,
  withVersionDeclared,
} from "../utils/version.js";
import { agentIds, earlierCopiesNote, entryAgents, hasStaleCopy, recordedFiles, withAgents } from "../lockfile/entry-agents.js";
import { approvedHolder, earlierFiles, foreignOwner, folderOwners, releasedNote, releaseHalfWritten, releaseOwners, type FolderOwner } from "../lockfile/folder-owners.js";
import { decideUnverifiedInstall, platformClean, platformSecurityVerdict, securityReportPassed, UNVERIFIED_EXIT_CODE, type PlatformVerdict } from "../lib/platform-security.js";
import { checkPlatformSecurity } from "../security/index.js";
import { halfWrittenNote, watchWrite } from "./partial-write.js";
import {
  approvedTree,
  isApprovedTier,
  printDefaultPin,
  resolveEntryPin,
  settleBundle,
  uncoveredCommit,
  withCoverage,
  type EntryPin,
} from "./install-trust.js";

/**
 * 0765: Return true when `a` is a strictly greater semver than `b`. Falls
 * back to lexical compare when either side isn't well-formed semver, so a
 * malformed input never crashes the update loop.
 */
export function isVersionGreater(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return Boolean(a) && !b;
  const re = /^(\d+)\.(\d+)\.(\d+)/;
  const ma = a.match(re);
  const mb = b.match(re);
  if (!ma || !mb) return a > b;
  const [, a1, a2, a3] = ma.map(Number) as unknown as [unknown, number, number, number];
  const [, b1, b2, b3] = mb.map(Number) as unknown as [unknown, number, number, number];
  if (a1 !== b1) return a1 > b1;
  if (a2 !== b2) return a2 > b2;
  return a3 > b3;
}

/**
 * 0765: Build the canonical platform skill name (`owner/repo/skill`) from a
 * parsed lockfile source descriptor. Returns null when the source isn't a
 * GitHub-shaped record we can address on the platform.
 */
export function canonicalNameFromParsedSource(
  parsed: { type: string; owner?: string | null; repo?: string | null },
  skill: string,
): string | null {
  if (
    (parsed.type === "github" ||
      parsed.type === "github-plugin" ||
      parsed.type === "marketplace") &&
    parsed.owner &&
    parsed.repo
  ) {
    return `${parsed.owner}/${parsed.repo}/${skill}`;
  }
  return null;
}

/** Agent fields the update loop needs to find a skill's folders. */
type UpdateAgent = { localSkillsDir: string } &
  Partial<Pick<AgentDefinition, "id" | "globalSkillsDir" | "readsSharedSkills">>;

/**
 * 1792: whether the shared `.agents/skills` copy belongs to this entry in this
 * scope. An entry without recorded agents (older locks) stands for every
 * detected agent, so it keeps the shared copy as before. An entry with
 * recorded agents owns it only when one of its agents reads the shared folder
 * in this scope: the rule `add` uses to pick the install folder (0894).
 */
export function entryUsesSharedSkills(
  entry: Pick<SkillLockEntry, "agents">,
  entryTargets: UpdateAgent[],
  global: boolean,
): boolean {
  if (!Array.isArray(entry.agents) || entry.agents.length === 0) return true;
  return entryTargets.some((a) => a.readsSharedSkills?.[global ? "global" : "project"] === true);
}

/**
 * Every folder a skill lives in for one scope: each agent's skills dir plus,
 * unless `shared` is false, the shared `.agents/skills` copy (0894: agents
 * that read the shared folder have no link of their own). Project scope
 * resolves under `root`; global scope uses each agent's global dir and
 * ~/.agents/skills.
 */
export function skillInstallDirs(
  agents: UpdateAgent[],
  root: string,
  name: string,
  global = false,
  shared = true,
): string[] {
  return skillsDirs(agents, root, global, shared).map((dir) => join(dir, name));
}

/** The skills folders behind skillInstallDirs. */
function skillsDirs(agents: UpdateAgent[], root: string, global: boolean, shared: boolean): string[] {
  if (!global) {
    const dirs = new Set([...agents.map((a) => a.localSkillsDir), ...(shared ? [".agents/skills"] : [])]);
    return [...dirs].map((dir) => join(root, dir));
  }
  const dirs = new Set<string>();
  for (const a of agents) {
    if (!a.globalSkillsDir) continue;
    dirs.add(join(resolveAgentGlobalSkillsDir({ id: a.id ?? "", globalSkillsDir: a.globalSkillsDir }, resolveTilde)));
  }
  if (shared) dirs.add(join(os.homedir(), ".agents", "skills"));
  return [...dirs];
}

function shellArg(value: string): string {
  return /^[\w@%+=:,./~-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * The `vskill install ...` command that refreshes a plugin entry of either
 * scope, or null when the entry is a single skill. The update loop rewrites
 * one skill folder per entry, so for a plugin it would write the plugin's
 * skills, joined into one SKILL.md, as a folder named after the plugin in
 * every agent's skills dir; a `local:` entry would be refreshed from the
 * SpecWeave plugin cache whatever folder it came from.
 */
export function pluginReinstallCommand(name: string, entry: SkillLockEntry, global: boolean): string | null {
  const parsed = parseSource(entry.source ?? "");
  const scope = global ? " --global" : "";
  switch (parsed.type) {
    case "marketplace":
      return `vskill install ${parsed.owner}/${parsed.repo}/${parsed.pluginName}${scope}`;
    case "github-plugin":
      return `vskill install ${parsed.owner}/${parsed.repo} --plugin ${parsed.pluginName}${scope}`;
    case "local":
      return `vskill install --plugin-dir ${isAbsolute(parsed.baseName) ? shellArg(parsed.baseName) : "<folder>"} --plugin ${shellArg(name)}${scope}`;
    default:
      return entry.pluginDir || entry.marketplace ? `vskill install ${shellArg(entry.source || name)}${scope}` : null;
  }
}

/**
 * Whether a user-level skill is installed on this machine: a SKILL.md in
 * ~/.agents/skills or any detected agent's user-level dir, or its recorded
 * install path. A lock entry with none of these was removed by hand or is a
 * leftover (often in the older ~/vskill.lock); `update` leaves it alone
 * instead of installing it again. `vskill doctor --global` lists them.
 */
function userLevelSkillOnDisk(agents: UpdateAgent[], name: string, entry: SkillLockEntry): boolean {
  if (entry.installedPath && existsSync(entry.installedPath)) return true;
  // 1792: only the folders of the agents the entry was installed for.
  const targets = entryAgents(entry, agents as (UpdateAgent & { id: string })[]);
  return skillInstallDirs(targets, os.homedir(), name, true, entryUsesSharedSkills(entry, targets, true))
    .some((dir) => existsSync(join(dir, "SKILL.md")));
}

/**
 * The lock to write back after an update run: the lock as it is on disk now,
 * with only the entries this run rewrote replaced. The fetches take a while,
 * and another process (the Studio, a second terminal) may have installed or
 * removed skills in the same lock meanwhile; writing the copy read at the
 * start would undo that.
 */
function lockToWrite(
  dir: string,
  lock: VskillLock,
  before: Map<string, SkillLockEntry | undefined>,
): VskillLock {
  let current: VskillLock | null = null;
  try {
    current = readLockfile(dir);
  } catch {
    current = null;
  }
  if (!current || current === lock || !current.skills) return lock;
  for (const [name, entry] of before) {
    if (lock.skills[name] !== entry && lock.skills[name]) current.skills[name] = lock.skills[name];
  }
  return current;
}

/**
 * 0765: Sync each agent's on-disk SKILL.md frontmatter to `newVersion`.
 * installSymlink writes the upstream content as-is, so when upstream's
 * SKILL.md frontmatter version differs from the resolved newVersion (e.g.
 * platform bumped logical version on a content-identical re-publish, or the
 * upstream simply forgot to update its own frontmatter), the file ends up
 * stale. Without this sync, the Studio header chip and Versions tab show
 * the old version after update — exactly the bug 0765 fixes.
 *
 * Pure-ish helper: takes the agents list + projectRoot + name + newVersion
 * and writes only when the on-disk version actually differs. `global` syncs
 * the user-level folders instead of the project's. Only real folders of this
 * scope are touched (installedSkillDirs), and only a regular SKILL.md.
 */
export function syncFrontmatterVersionAfterUpdate(
  agents: UpdateAgent[],
  projectRoot: string,
  name: string,
  newVersion: string,
  global = false,
  shared = true,
): void {
  for (const dir of installedSkillDirs(skillsDirs(agents, projectRoot, global, shared), name, { global, projectRoot })) {
    const skillMdPath = join(dir, "SKILL.md");
    if (!lstatOrNull(skillMdPath)?.isFile()) continue;
    let onDisk: string | null;
    try {
      onDisk = decodeStrictUtf8(readFileSync(skillMdPath));
    } catch {
      continue;
    }
    if (onDisk === null) continue;
    const onDiskVersion = extractFrontmatterVersion(onDisk);
    if (onDiskVersion === newVersion) continue;
    try {
      writeFileInside(dir, skillMdPath, setFrontmatterVersion(onDisk, newVersion), "utf8");
    } catch {
      // Non-fatal — keep going.
    }
  }
}
import {
  bold,
  green,
  red,
  yellow,
  dim,
  cyan,
  spinner,
} from "../utils/output.js";

interface BundleUpdateArgs {
  name: string;
  entry: SkillLockEntry;
  /** SKILL.md as fetched. */
  content: string;
  /** SKILL.md identity sha (computeSha of content). */
  sha: string;
  /** The map-mode sha an older update wrote; accepted on compare and healed. */
  legacySha?: string | null;
  sourceCommitSha?: string;
  bundle: FetchedBundle;
  parsed: ReturnType<typeof parseSource>;
  privateSource: boolean;
  entryTargets: AgentDefinition[];
  /** Every detected agent. */
  known: AgentDefinition[];
  /** Files other entries recorded in the same folder (lockfile/folder-owners.ts). */
  otherFiles: string[] | undefined;
  projectRoot: string;
  global: boolean;
  usesShared: boolean;
  /** Another entry also names this folder, so what is on disk may be its copy. */
  sharedFolder: boolean;
  /** The pin the fetch followed (see install-trust.ts resolveEntryPin). */
  pin: EntryPin;
  allowUnverified?: boolean;
  yes?: boolean;
  /** The write failed after it changed the skill's folder. */
  onHalfWritten: (files: readonly string[]) => void;
}

/**
 * The platform gate install runs, for a changed GitHub bundle that passed the
 * scan: a CRITICAL provider finding refuses it (update's --force only lifts
 * pins, never this), and a skill the platform cannot vouch for, or a commit
 * its verdict does not cover, goes through the unverified decision. Returns
 * null, with the exit code set, when the update must not be written; else
 * whether the new folder is approved, for the lock tier.
 */
async function platformAllowsUpdate(args: BundleUpdateArgs, gate: ReturnType<typeof gateBundle>): Promise<{ approved: boolean } | null> {
  const parsed = args.parsed;
  const github = parsed.type === "github";
  // 1996: a source without a verdict (plugin, local) goes through the
  // unverified decision too; only an inert bundle passes with no question.
  const gateArgs = {
    owner: parsed.type === "github" ? parsed.owner : "local",
    repo: parsed.type === "github" ? parsed.repo : "source",
    skillName: args.name,
    ...(github ? {} : { label: args.name }),
    privateRepo: github ? args.privateSource : true,
    force: false,
    allowUnverified: !!args.allowUnverified,
    yes: !!args.yes,
  };
  const raw: PlatformVerdict = github
    ? await platformSecurityVerdict(gateArgs)
    : { state: "unverified", why: "this source has no verified-skill.com verdict" };
  const verdict = withCoverage(raw, uncoveredCommit(args.pin, args.sourceCommitSha));
  if (verdict.state === "blocked") {
    raiseExitCode(1);
    return null;
  }
  const settleOpts = {
    executables: args.bundle.executables,
    treeHash: args.bundle.treeHash,
    treeHashGap: args.bundle.treeHashGap,
    lookup: args.pin.lookup,
    platformOk: platformClean(raw),
  };
  const settled = await settleBundle(gateArgs, verdict, gate, settleOpts);
  if (settled === "blocked") {
    // One line naming the skill and the flag: Studio runs `vskill update
    // <name>` without a terminal and shows this line (classifyUpdateRun).
    console.log(
      red(
        `  Refusing to update ${args.name}: unverified by verified-skill.com and not inert (more than markdown files, or scan findings); ` +
          `rerun with --allow-unverified to update on the local scan alone.`,
      ),
    );
    raiseExitCode(UNVERIFIED_EXIT_CODE);
    return null;
  }
  return { approved: approvedTree(gate, settleOpts) !== null };
}

/**
 * The lock tier of an unchanged skill, from the version list the pin already
 * read: a folder approved since the install becomes VERIFIED, and one no
 * listed version approves any more becomes UNSCANNED. Without a list, or
 * without a Git tree to compare, the recorded tier stays. The tier is never
 * raised while the copy on disk may be another one (a stale copy, a folder
 * shared with another entry, a recorded file the approved folder does not
 * have), while the local scan blocks the bundle, or without a clean security
 * answer.
 */
async function unchangedTier(args: BundleUpdateArgs): Promise<string> {
  const { entry, bundle, pin } = args;
  if (args.privateSource || !pin.lookup?.ok || !bundle.treeHash) return entry.tier;
  const canonical = canonicalNameFromParsedSource(args.parsed, args.name);
  // Whether the list approves this folder; raising the tier has more conditions below.
  const decided = await decideRegistryTier(canonical, args.content, { treeHash: bundle.treeHash, lookup: pin.lookup, approved: true });
  if (isApprovedTier(decided.tier) === isApprovedTier(entry.tier)) return entry.tier;
  if (isApprovedTier(decided.tier)) {
    if (entry.stale || args.sharedFolder) return entry.tier;
    // An entry without a bundle hash is unchanged by SKILL.md alone; it may
    // record scripts from an older version that no approval covers.
    if (!entry.files || entry.files.some((f) => !bundle.fileList.includes(f))) return entry.tier;
    const gate = gateBundle({ "SKILL.md": args.content, ...bundle.files }, { executables: bundle.executables });
    if (gate.blocking.length > 0) return entry.tier;
    const security = canonical ? await checkPlatformSecurity(canonical) : null;
    if (!security || !securityReportPassed(security)) return entry.tier;
  }
  printTierDecision(args.name, decided);
  return decided.tier;
}

/**
 * Update one entry from its whole fetched bundle. Unchanged means the bundle
 * hash equals the lock's `bundleSha` (an entry written before bundle hashes
 * existed is unchanged only when SKILL.md matches and the folder holds
 * nothing else; otherwise it is rescanned and rewritten once). A changed
 * bundle is scanned file by file and refused when anything blocks: there is
 * no override here (`--force` on update only lifts pins); reinstall with
 * `vskill install --force` to take a blocked version. Returns the new entry,
 * or null when the lock entry stays as it is.
 */
async function updateFromBundle(args: BundleUpdateArgs): Promise<{ entry: SkillLockEntry; updated: boolean } | null> {
  const { name, entry, content, bundle } = args;
  const onlySkillMd = Object.keys(bundle.files).length === 0;
  const skillMdSame = args.sha === entry.sha || (!!args.legacySha && args.legacySha === entry.sha);
  const unchanged = entry.bundleSha
    ? entry.bundleSha === bundle.bundleSha
    : skillMdSame && onlySkillMd;
  const refresh = unchanged && hasStaleCopy(entry, args.entryTargets);
  if (refresh) console.log(`${bold(name)}: ${dim("writing the recorded version over an earlier or replaced copy")}`);
  if (unchanged && !refresh) {
    const commitMoved = !!args.sourceCommitSha && args.sourceCommitSha !== entry.sourceCommitSha;
    console.log(dim(`${name}: already up to date`));
    const tier = await unchangedTier(args);
    if (entry.bundleSha === bundle.bundleSha && entry.sha === args.sha && !commitMoved && tier === entry.tier) return null;
    return { entry: { ...entry, sha: args.sha, bundleSha: bundle.bundleSha, tier, ...commitField(args.sourceCommitSha) }, updated: false };
  }

  if (refresh) {
    // Said above.
  } else if (!entry.bundleSha && skillMdSame) {
    console.log(`${bold(name)}: ${dim("recording the whole skill folder (one-time rescan of every bundled file)")}`);
  } else {
    console.log(
      `${bold(name)}: ${dim((entry.bundleSha ?? entry.sha ?? "unknown").replace(/^v1:/, "").slice(0, 8))} -> ` +
        green(bundle.bundleSha.replace(/^v1:/, "").slice(0, 8)),
    );
  }

  const gate = gateBundle({ "SKILL.md": content, ...bundle.files }, { executables: bundle.executables });
  const color = gate.verdict === "PASS" ? green : gate.verdict === "CONCERNS" ? yellow : red;
  console.log(`  Scan: ${color(gate.verdict)} (${gate.score}/100, ${gate.scan.files.length} files)`);
  if (gate.blocking.length > 0) {
    console.log(red(`  Refusing to update ${name}: blocking findings in ${gate.blocking.length} bundled file(s):`));
    console.log(red(blockingSummary(gate)));
    console.log(dim("  The installed copy was left as it is. `vskill install --force` takes this version anyway (not recommended)."));
    raiseExitCode(1);
    return null;
  }
  const allowed = await platformAllowsUpdate(args, gate);
  if (!allowed) {
    console.log(dim(`  Not updating ${name}; the installed copy was left as it is.`));
    return null;
  }
  for (const p of gate.agentRulesFiles) console.log(yellow(`  Not installed: ${p} (agent rules file)`));

  const agentFiles = withoutAgentRulesFiles(bundle.files);
  const newFileKeys = bundle.fileList.filter((p) => !isAgentRulesFile(p)).sort();
  try {
    watchWrite(name, skillsDirs(args.entryTargets, args.projectRoot, args.global, true), () => installSymlink(
      name,
      content,
      args.entryTargets,
      { global: args.global, projectRoot: args.projectRoot },
      Object.keys(agentFiles).length > 0 ? agentFiles : undefined,
      {
        executables: new Set(bundle.executables.filter((p) => !isAgentRulesFile(p))),
        anyPath: true,
        previousFiles: args.otherFiles ?? recordedFiles(entry),
      },
    ), () => args.onHalfWritten(newFileKeys));
  } catch (err) {
    console.log(yellow(`  ${name}: `) + dim(`could not write the update (${(err as Error).message})`));
    raiseExitCode(1);
    return null;
  }

  const newVersion = resolveVersion({
    frontmatterVersion: extractFrontmatterVersion(content),
    currentVersion: entry.version,
    // A changed bundle is a new version even when SKILL.md is the same; the
    // one-time rescan of an entry without a bundle hash is not.
    hashChanged: !refresh && (args.sha !== entry.sha || !!entry.bundleSha),
    isFirstInstall: false,
  });
  syncFrontmatterVersionAfterUpdate(args.entryTargets, args.projectRoot, name, newVersion, args.global, args.usesShared);

  const canonical = args.privateSource ? null : canonicalNameFromParsedSource(args.parsed, name);
  const tier = await decideRegistryTier(canonical, content, {
    privateRepo: args.privateSource,
    treeHash: bundle.treeHash,
    lookup: args.pin.lookup,
    approved: allowed.approved,
  });
  printTierDecision(name, tier);
  const versionDeclared = entry.versionDeclared !== false || !!extractFrontmatterVersion(content);
  return {
    entry: recordTargets(name, entry, args.entryTargets, args.known, withVersionDeclared({
      ...entry,
      version: newVersion,
      sha: args.sha,
      bundleSha: bundle.bundleSha,
      tier: tier.tier,
      installedAt: new Date().toISOString(),
      files: newFileKeys,
      ...commitField(args.sourceCommitSha),
    }, versionDeclared)),
    updated: true,
  };
}

/** The updated entry; agents this run did not write keep an earlier copy, and it says so (withAgents). */
function recordTargets(name: string, entry: SkillLockEntry, targets: AgentDefinition[], known: AgentDefinition[], next: SkillLockEntry): SkillLockEntry {
  const note = earlierCopiesNote(name, next, agentIds(targets), entry, known);
  if (note) console.log(yellow(`  ${note}`));
  return withAgents(next, agentIds(targets), entry, known);
}

/** Why an entry's source gave nothing; the installed copy stays as it is. */
function missingFromSource(name: string, entry: SkillLockEntry, parsed: ReturnType<typeof parseSource>): string {
  if (parsed.type === "github") {
    const where = entry.sourceSkillPath ? `no longer at ${entry.sourceSkillPath}` : "not found";
    return `${where} in ${parsed.owner}/${parsed.repo}; the installed copy was left as it is. ` +
      `If it moved, reinstall it from its new folder with vskill install; if it was removed, vskill remove ${name}`;
  }
  if (parsed.type === "unknown") {
    return `the lockfile names no usable source (${JSON.stringify(entry.source ?? "")}); reinstall it with vskill install <source>`;
  }
  return `could not be read from its source ${entry.source}; the installed copy was left as it is`;
}

/** 0932: `{ sourceCommitSha }` when the fetch named a commit, else nothing. */
function commitField(sha: string | undefined): { sourceCommitSha?: string } {
  return sha ? { sourceCommitSha: sha } : {};
}

interface UpdateOptions {
  all?: boolean;
  force?: boolean;
  agent?: string | string[];
  /** Update user-level installs (~/.agents/vskill.lock) instead of the project's. */
  global?: boolean;
  /** --allow-unverified: update when the platform cannot vouch for the new version (local scan only). */
  allowUnverified?: boolean;
  /** -y / --yes: never prompt. */
  yes?: boolean;
}

export async function updateCommand(
  skill: string | undefined,
  opts: UpdateOptions
): Promise<void> {
  const resolution = resolveLockTargets({ global: opts.global, read: readLockfile });
  const targets = resolution.targets;
  if (targets.length === 0) {
    if (resolution.scope === "global") {
      console.error(
        yellow(`No user-level vskill.lock found (${resolution.displayPath}). Run `) +
          cyan("vskill install <source> --global") +
          yellow(" first.")
      );
    } else {
      console.error(
        yellow("No vskill.lock found. Run ") +
          cyan("vskill install") +
          yellow(" first, or ") +
          cyan("vskill update --global") +
          yellow(" for user-level skills.")
      );
    }
    process.exit(1);
    return; // unreachable but satisfies TS
  }
  if (resolution.fellBackToGlobal) {
    console.log(dim(`No project vskill.lock here; updating user-level skills from ${resolution.displayPath}`));
  }

  const skillNames = targets.flatMap((t) => t.names);
  if (skillNames.length === 0) {
    console.log(dim("No skills installed. Nothing to update."));
    return;
  }

  // Determine which skills to update
  if (skill && !targets.some((t) => t.names.includes(skill))) {
    console.error(red(`Skill "${skill}" is not installed.`));
    if (resolution.scope === "project") {
      console.error(dim(`For a user-level skill run ${cyan(`vskill update ${skill} --global`)}.`));
    }
    process.exit(1);
    return;
  }
  // Default: update all installed skills (--all is now implicit)

  let agents = await detectInstalledAgents();
  if (agents.length === 0) {
    console.error(red("No agents detected. Cannot update."));
    process.exit(1);
    return;
  }
  // Every detected agent, before --agent narrows the list: a user-level
  // skill installed for any of them counts as on disk.
  const detectedAgents = agents;
  // Apply --agent filter (same as install command)
  try {
    agents = filterAgents(agents, opts.agent);
  } catch (e) {
    console.error(red((e as Error).message));
    process.exit(1);
    return;
  }

  let updated = 0;
  for (const target of targets) {
    const toUpdate = skill ? target.names.filter((n) => n === skill) : target.names;
    if (toUpdate.length === 0) continue;
    updated += await updateTarget(target, toUpdate, agents, opts, detectedAgents);
  }

  console.log(
    `\n${updated > 0 ? green(`${updated} skill${updated === 1 ? "" : "s"} updated`) : dim("No updates available")}`
  );
  // Skills GitHub could not confirm public (rate limit, outage) missed the
  // registry fallback this run; never let that pass silently.
  const skipNote = unconfirmedSkipNote();
  if (skipNote) console.error(yellow(skipNote));
}

/**
 * Update the given entries of one lockfile and write it back once. Project
 * targets install under the lock's directory; global targets install into
 * each agent's user-level skills dir and ~/.agents/skills.
 */
/**
 * 1486: print the deprecation the skill declares, with its replacement.
 * Notices only: a deprecated skill is still updated as usual and never
 * removed. `content` is what was just fetched; without it the installed copy
 * and the source's current SKILL.md are read (the source wins).
 */
export async function printUpdateDeprecations(
  name: string,
  entry: SkillLockEntry,
  content?: string,
  lockDir: string = process.cwd(),
): Promise<void> {
  try {
    const leaf = name.slice(name.lastIndexOf("/") + 1);
    const found = content !== undefined
      ? [readDeprecation(content)].flatMap((d) => (d ? [{ skill: leaf, deprecation: d }] : []))
      : await collectDeprecations([{ name, entry, lockDir }], { upstream: true });
    for (const f of found) console.log(deprecationNotice(f.skill, f.deprecation));
  } catch {
    // A notice must never break an update.
  }
}

async function updateTarget(
  target: LockTarget,
  toUpdate: string[],
  agents: AgentDefinition[],
  opts: UpdateOptions,
  detectedAgents: AgentDefinition[] = agents,
): Promise<number> {
  const lock = target.lock;
  const global = target.scope === "global";
  // Project scope installs where the lock lives; global scope ignores the root.
  const projectRoot = global ? os.homedir() : target.dir;
  // Entries as read, to tell which ones this run rewrote (see lockToWrite).
  const before = new Map(Object.entries(lock.skills));
  let updated = 0;
  let staleListSaid = false;

  for (const name of toUpdate) {
    const entry = lock.skills[name];

    // 1996: the lockfile comes with the project and its keys become folder
    // names below; one that is not a skill name is never acted on.
    try {
      safeSkillName(name);
    } catch (err) {
      console.error(red(`  ${(err as Error).message}`));
      raiseExitCode(1);
      continue;
    }

    // The check install makes before it fetches, ahead of every skip: a pin,
    // a plugin or an unchanged copy does not make a blocked skill safe, and
    // neither --force nor --allow-unverified lifts it. The files and the lock
    // entry stay. A hosted-private skill is not named to the public API: it is
    // looked up in the downloaded list, here when pinned, else in its update.
    const hostedPrivate = entry.sourceType === "hosted-private" || entry.source?.startsWith("hosted-private:") || !!entry.hostedPrivate;
    const safety = hostedPrivate ? null : await checkEntrySafety(name, entry);
    if (safety?.blocked) {
      console.log(red(blockedUpdateMessage(name, safety, global)));
      raiseExitCode(1);
      continue;
    }
    const unchecked = !!safety && !blocklistAnswered(safety);
    if (unchecked && (safety?.ownSource || (entry.pinnedVersion && !opts.force) || pluginReinstallCommand(name, entry, global))) {
      // Nothing is written for a pin or a plugin; a private or local source
      // does not depend on the platform.
      console.log(yellow(`${name}: ${UNCHECKED}`));
    }
    const staleList = safety && !staleListSaid ? staleListNote(safety) : null;
    if (staleList) {
      staleListSaid = true;
      console.log(yellow(staleList));
    }

    if (hostedPrivate && entry.pinnedVersion && !opts.force) {
      try {
        const { blockedPinnedPrivateSkill } = await import("./install-private.js");
        const blocked = await blockedPinnedPrivateSkill(name, entry);
        if (blocked) {
          console.log(red(blockedUpdateMessage(name, blocked, global)));
          raiseExitCode(1);
          continue;
        }
      } catch (error) {
        console.error(`Private blocklist check failed for ${name}: ${(error as Error).message}`);
        raiseExitCode(1);
        continue;
      }
    }

    // Skip pinned skills unless --force is used
    if (entry.pinnedVersion && !opts.force) {
      console.log(dim(`${name}: pinned at ${entry.pinnedVersion} — skipping`));
      await printUpdateDeprecations(name, entry, undefined, target.dir);
      continue;
    }

    if (hostedPrivate) {
      try {
        const { updateHostedPrivateSkill } = await import("./install-private.js");
        const next = await updateHostedPrivateSkill(name, entry, agents, projectRoot, { allowUnverified: opts.allowUnverified, yes: opts.yes });
        lock.skills[name] = next;
        if (next !== entry) {
          updated++;
          console.log(`${name}: ${entry.version} -> ${next.version} (private)`);
        } else console.log(dim(`${name}: already up to date (private)`));
      } catch (error) {
        console.error(`Private update failed for ${name}: ${(error as Error).message}`);
        raiseExitCode(exitCodeOf(error)); // 3 for an unverified refusal
      }
      continue;
    }

    // A plugin entry of either scope (marketplace, --plugin or --plugin-dir
    // install) stands for several skill folders; this loop rewrites one
    // folder per entry. See pluginReinstallCommand.
    const reinstall = pluginReinstallCommand(name, entry, global);
    if (reinstall) {
      console.log(dim(`${name}: plugin — update it with ${cyan(reinstall)}; skipping`));
      await printUpdateDeprecations(name, entry, undefined, target.dir);
      continue;
    }
    // An entry whose recorded agents are none of the detected ones falls
    // through to the "none of them is selected" skip below.
    if (global && entryAgents(entry, detectedAgents).length > 0 && !userLevelSkillOnDisk(detectedAgents, name, entry)) {
      console.log(dim(`${name}: in ${join(target.dir, "vskill.lock")} but not on disk — skipping; reinstall it with ${cyan("vskill install")} or remove the entry`));
      continue;
    }
    // 1792: an entry that records its agents is updated for those only
    // (e.g. a `--agent claude-code` install stays Claude Code only).
    const entryTargets = entryAgents(entry, agents);
    if (entryTargets.length === 0) {
      console.log(dim(`${name}: installed for ${(entry.agents ?? []).join(", ")}; none of them is selected here, skipping`));
      continue;
    }
    // An unanswered blocklist is not "not blocked": nothing new is written
    // over a working copy from a public source until it can be read.
    if (unchecked && !safety?.ownSource) {
      console.log(red(`Refusing to update ${name}: ${UNCHECKED}. The installed copy was left as it is; try again later.`));
      raiseExitCode(1);
      continue;
    }
    // 1792: the shared .agents/skills copy is the entry's only when one of
    // its agents reads it; a Claude Code only entry leaves it alone.
    const usesShared = entryUsesSharedSkills(entry, entryTargets, global);

    // 1996: a folder an entry of another source also names holds one of the
    // two; neither is written over the other.
    const owners: FolderOwner[] = folderOwners(lock.skills, name, [{ name }], {
      bases: () => skillsDirs(entryTargets, projectRoot, global, usesShared),
      baseOf: (id) => {
        const agent = detectedAgents.find((a) => a.id === id);
        return agent ? skillsDirs([agent], projectRoot, global, agent.readsSharedSkills?.[global ? "global" : "project"] === true).at(-1) ?? null : null;
      },
      shared: join(projectRoot, ".agents", "skills"),
    });
    const foreign = foreignOwner(owners, entry.source);
    if (foreign) {
      console.log(
        yellow(`  ${name}: `) +
          dim(`${foreign.path} also belongs to ${foreign.key}, installed from ${foreign.entry.source}, so it was left as it is. Remove one of the two with vskill remove, then install the other again.`),
      );
      raiseExitCode(1);
      continue;
    }
    const otherFiles = owners.length > 0 ? earlierFiles(lock.skills, name, name, owners) : undefined;
    const release = (next: SkillLockEntry): void => {
      const note = releasedNote(name, releaseOwners(lock.skills, owners.map((o) => ({
        ...o, written: { name, bundleSha: next.bundleSha, files: next.files, approved: isApprovedTier(next.tier) },
      }))), owners);
      if (note) console.log(yellow(`  ${note}`));
    };

    const onHalfWritten = (files: readonly string[]): void => {
      const note = halfWrittenNote(name, releaseHalfWritten(lock.skills, name, owners, files));
      if (note) console.log(yellow(`  ${note}`));
    };
    // 1996: a plugin of the same repository may hold an approved copy in this
    // folder; it is kept under the same rule as the entry's own.
    const holder = approvedHolder(lock.skills, name, entry.source, owners);
    const held = holder && holder.key !== name ? { ...entry, tier: holder.tier, bundleSha: holder.bundleSha, key: holder.key } : entry;

    const parsed = parseSource(entry.source ?? "");
    const spin = spinner(`Checking ${name}`);

    try {
      // Private repos — and GitHub repos not confirmed public — are never
      // looked up on the registry: their names must not leave the machine,
      // and a public skill with the same name must not replace them.
      const privateSource = await isPrivateSource(entry);

      // The install pin: a public GitHub skill moves to its newest approved
      // version's commit, not the branch head, unless the entry reads a ref
      // the user chose.
      const pin: EntryPin = parsed.type === "github"
        ? await resolveEntryPin(parsed.owner, parsed.repo, name, held, privateSource)
        : { approved: null, explicit: false };

      // 1996: only the source the lock names. A skill that is gone there, or
      // an entry that names none, is never replaced by a registry skill that
      // happens to have the same name.
      const result = await fetchFromSource(parsed, name, entry, { pinCommit: pin.approved?.gitSha ?? undefined });

      spin.stop();
      if (pin.approved && result?.pinned && result.sourceCommitSha !== entry.sourceCommitSha) {
        printDefaultPin(name, pin.approved);
      }

      if (!result) {
        console.log(
          yellow(`  ${name}: `) +
            dim(missingFromSource(name, entry, parsed))
        );
        raiseExitCode(1);
        await printUpdateDeprecations(name, entry, undefined, target.dir);
        continue;
      }

      // The record names the skill's repository, which the check above did
      // not know, and its trust tier: install refuses T0 too.
      if (parsed.type === "registry") {
        const record = await checkRegistryRecord(parsed.skillName, result);
        if (record.blocked || !blocklistAnswered(record)) {
          console.log(red(record.blocked
            ? blockedUpdateMessage(name, record, global)
            : `Refusing to update ${name}: ${UNCHECKED}. The installed copy was left as it is; try again later.`));
          raiseExitCode(1);
          continue;
        }
      }

      await printUpdateDeprecations(name, entry, result.content);

      // The whole skill folder (GitHub single-skill entries): its hash says
      // whether ANY bundled file changed, not only SKILL.md, and the update
      // scans every file of it before writing. See updateFromBundle.
      let bundle: FetchedBundle | null = null;
      try {
        bundle = await fetchGitHubSourceBundle(parsed, entry, result);
      } catch (err) {
        console.log(yellow(`  ${name}: `) + dim(`could not read the whole skill folder (${(err as Error).message}); not updated`));
        raiseExitCode(1);
        continue;
      }
      if (bundle?.degraded) {
        console.log(yellow(`  ${name}: `) + dim(`could not read the whole skill folder (${bundle.degraded}); not updated`));
        raiseExitCode(1);
        continue;
      }
      if (bundle) {
        const next = await updateFromBundle({
          name, entry, content: result.content, sha: result.sha, sourceCommitSha: result.sourceCommitSha,
          legacySha: result.files ? computeSha(result.files) : null,
          bundle, parsed, privateSource, entryTargets, known: detectedAgents, otherFiles, projectRoot, global, usesShared,
          sharedFolder: owners.length > 0,
          pin, allowUnverified: opts.allowUnverified, yes: opts.yes, onHalfWritten,
        });
        if (next) {
          lock.skills[name] = next.entry;
          if (next.updated) {
            updated++;
            release(next.entry);
          }
        }
        continue;
      }

      // 4. SHA comparison — skip if unchanged
      // 0765: BUT the platform may have published a newer logical version
      // (content-identical re-publish, version bump only) that the source
      // fetch above doesn't see (GitHub HEAD lags the platform, or the
      // platform tracks a separate version timeline). Before bailing as
      // "up to date", do one cheap platform lookup using the canonical
      // owner/repo/skill name. If the platform reports a strictly greater
      // version, this is a metadata-only bump — content already matches
      // (SHA equal), so we sync frontmatter + lockfile to the new version
      // and skip the install rewrite entirely.
      // F4: older vskill versions wrote the files-map sha into the lockfile
      // on update, while install always writes the content-string sha. Accept
      // the legacy map-mode sha on compare (and heal it to canonical below)
      // so unchanged skills don't phantom-update.
      const legacySha = result.files ? computeSha(result.files) : null;
      const sameSkillMd = result.sha === entry.sha || legacySha === entry.sha;
      if (sameSkillMd && !hasStaleCopy(entry, entryTargets)) {
        const canonical = privateSource ? null : canonicalNameFromParsedSource(parsed, name);
        let platformResult: Awaited<ReturnType<typeof getSkill>> | null = null;
        if (canonical) {
          try {
            platformResult = await getSkill(canonical);
          } catch {
            platformResult = null;
          }
        }

        if (platformResult && isVersionGreater(platformResult.version, entry.version)) {
          syncFrontmatterVersionAfterUpdate(entryTargets, projectRoot, name, platformResult.version, global, usesShared);
          // 1792: a platform version is declared; clears a placeholder mark.
          lock.skills[name] = withVersionDeclared({
            ...entry,
            version: platformResult.version,
            // Canonical (string-mode) sha — heals legacy map-mode entries.
            sha: result.sha,
            tier: tierAfterMetadataBump(entry.tier, platformResult.tier),
            installedAt: new Date().toISOString(),
            ...commitField(result.sourceCommitSha),
          }, true);
          console.log(
            `${bold(name)}: ${dim(entry.version)} -> ${green(platformResult.version)} ${dim("(metadata-only bump)")}`,
          );
          updated++;
          continue;
        }
        // Heal a legacy map-mode sha to the canonical install identity
        // without reporting an update (content is unchanged).
        // 0932: also move a stale sourceCommitSha to the commit just read,
        // so the lock names the commit its (unchanged) content came from.
        const commitMoved = !!result.sourceCommitSha && result.sourceCommitSha !== entry.sourceCommitSha;
        if (entry.sha !== result.sha || commitMoved) {
          lock.skills[name] = { ...entry, sha: result.sha, ...commitField(result.sourceCommitSha) };
        }
        console.log(dim(`${name}: already up to date`));
        continue;
      }

      console.log(
        `${bold(name)}: ${dim(entry.sha?.slice(0, 8) || "unknown")} -> ${green(result.sha?.slice(0, 8) || "new")}`
      );

      // 5. Security scan
      const scanResult = runTier1Scan(result.content);
      const verdictColor =
        scanResult.verdict === "PASS"
          ? green
          : scanResult.verdict === "CONCERNS"
            ? yellow
            : red;
      console.log(
        `  Scan: ${verdictColor(scanResult.verdict)} (${scanResult.score}/100)`
      );

      // 1996: SKILL.md and any other file the fetcher returned (registry,
      // plugin, local) go through the install gate before anything is
      // written. A hard-fail finding refuses. Other HIGH or CRITICAL findings
      // need a verdict for a Git tree, which none of these sources carries
      // (inline registry content included, as on install): unless the
      // bundle is inert it is unverified, and needs --allow-unverified when
      // the run cannot ask.
      const extraFiles = Object.fromEntries(
        Object.entries(result.files ?? {}).filter(([p]) => p !== "SKILL.md"),
      );
      const gate = gateBundle({ ...extraFiles, "SKILL.md": result.content });
      const skillMdHardFail = hardFailIds(scanResult.findings);
      if (skillMdHardFail.length > 0 && gate.blocking.length === 0) {
        console.log(red(`  Refusing to update ${name}: scan FAILED (${skillMdHardFail.join(", ")})`));
        raiseExitCode(1);
        continue;
      }
      if (gate.blocking.length > 0) {
        console.log(red(`  Refusing to update ${name}: blocking findings in ${gate.blocking.length} file(s):`));
        console.log(red(blockingSummary(gate)));
        raiseExitCode(1);
        continue;
      }
      {
        const decision = await decideUnverifiedInstall(
          { owner: "local", repo: "source", skillName: name, label: name, privateRepo: true, force: false, allowUnverified: !!opts.allowUnverified, yes: !!opts.yes },
          parsed.type === "registry"
            ? "inline registry content is not tied to a verified Git tree"
            : "this source has no verified-skill.com verdict",
          bundleFacts(gate),
        );
        if (decision === "blocked") {
          console.log(red(`  Refusing to update ${name}: unverified and not inert; rerun with --allow-unverified to update on the local scan alone.`));
          raiseExitCode(UNVERIFIED_EXIT_CODE);
          continue;
        }
      }

      // 6. Resolve version
      const newVersion = resolveVersion({
        serverVersion: parsed.type === "registry" ? result.version : undefined,
        frontmatterVersion: extractFrontmatterVersion(result.content),
        currentVersion: entry.version,
        hashChanged: !sameSkillMd,
        isFirstInstall: false,
      });

      // 7. Determine new file manifest
      // 0894: installs record the whole skill folder in `files`. A fetcher
      // that returns only SKILL.md says nothing about the rest of the folder,
      // so those files are kept (never deleted as "ghosts").
      const fetchedBundle = !!result.files &&
        Object.keys(result.files).some((k) => k !== "SKILL.md");
      const newFileKeys = fetchedBundle
        ? Object.keys(result.files!).sort()
        : [...new Set(["SKILL.md", ...(entry.files ?? [])])].sort();

      // 8. Install via canonical installer, then ghost file cleanup
      // Extract agentFiles (non-SKILL.md files) from the files map
      let agentFiles: Record<string, string> | undefined;
      if (result.files) {
        const extra: Record<string, string> = {};
        for (const [relPath, fileContent] of Object.entries(result.files)) {
          if (relPath !== "SKILL.md" && !isAgentRulesFile(relPath)) {
            extra[relPath] = fileContent;
          }
        }
        if (Object.keys(extra).length > 0) {
          agentFiles = extra;
        }
      }

      try {
        watchWrite(name, skillsDirs(entryTargets, projectRoot, global, true), () => installSymlink(
          name,
          result.content,
          entryTargets,
          { global, projectRoot },
          agentFiles,
        ), () => onHalfWritten(newFileKeys));
      } catch (err) {
        // Keep the old version in the lock: recording the new sha for files that were
        // never written would report the skill as up to date next run.
        console.log(yellow(`  ${name}: `) + dim(`could not write the update (${(err as Error).message})`));
        raiseExitCode(1);
        continue;
      }

      // Files the old version recorded and the new one no longer has, in every
      // agent folder plus the canonical .agents/skills copy. After the
      // install, so a refused write loses nothing.
      const recorded = otherFiles ?? recordedFiles(entry);
      if (recorded) {
        const keep = new Set(newFileKeys);
        for (const dir of installedSkillDirs(skillsDirs(entryTargets, projectRoot, global, usesShared), name, { global, projectRoot })) {
          try {
            removeStaleFiles(dir, recorded, keep);
          } catch {
            // Non-fatal: the new version is installed.
          }
        }
      }

      // Defense-in-depth: enforce SKILL.md naming after update. Project
      // scope only: the user-level dirs hold skills vskill did not install.
      if (!global) {
        for (const agent of entryTargets) {
          const agentBase = join(projectRoot, agent.localSkillsDir);
          ensureSkillMdNaming(agentBase, { caseOnly: true, root: projectRoot });
        }
      }

      // 0765: sync each agent's SKILL.md frontmatter to the resolved
      // newVersion. installSymlink writes upstream content as-is, so when
      // upstream's frontmatter version doesn't match newVersion (e.g.
      // upstream HEAD is at 1.0.2 frontmatter but we resolved 1.0.3 from
      // the platform), the file stays stale and the Studio header keeps
      // showing the old version after update.
      syncFrontmatterVersionAfterUpdate(entryTargets, projectRoot, name, newVersion, global, usesShared);

      // 9. Update lockfile entry — preserve source and all existing fields.
      // 1792: only an entry marked as placeholder is re-checked; others keep
      // their shape (no field is added).
      const versionDeclared = entry.versionDeclared !== false ||
        !!extractFrontmatterVersion(result.content) || (parsed.type === "registry" && !!result.version);
      const { bundleSha: _staleBundleSha, ...entryWithoutBundle } = entry;
      lock.skills[name] = recordTargets(name, entry, entryTargets, detectedAgents, withVersionDeclared({
        // The bundle hash, if any, described the old files; only a fetcher
        // that returned the whole bundle may record a new one.
        ...entryWithoutBundle,
        version: newVersion,
        sha: result.sha,
        // 1996: none of these sources carries an exact-tree verdict.
        tier: tierWithoutTreeVerdict(result.tier),
        installedAt: new Date().toISOString(),
        files: newFileKeys,
        // 0932: the commit the new content came from (was left stale).
        ...commitField(result.sourceCommitSha),
      }, versionDeclared));
      release(lock.skills[name]);

      updated++;
    } catch (err) {
      spin.stop();
      console.log(
        yellow(`  ${name}: `) +
          dim(`update failed (${(err as Error).message})`)
      );
      raiseExitCode(1);
    }
  }

  writeLockfile(lockToWrite(target.dir, lock, before), target.dir);
  return updated;
}
