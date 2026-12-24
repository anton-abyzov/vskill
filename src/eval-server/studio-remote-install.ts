// ---------------------------------------------------------------------------
// 1996: the Studio's install of `owner/repo/skill[@version]`. It reads one
// commit (the requested or newest approved version's; the default branch's
// head only when verified-skill.com lists no version at all), takes
// the whole skill folder there, and goes through the CLI's own steps:
// blocklist, security verdict, bundle scan, the exact-tree or inert rule
// (install-trust.ts settleBundle), the shared writers and the lock entry of
// commands/add-lockfile.ts. Any read that fails, and any answer that does not
// name one commit and one path of that repository, refuses the install with
// nothing written. Nobody can be asked from here, so an unverified skill that
// is not inert is refused with the terminal command that asks.
// ---------------------------------------------------------------------------

import { getSkill } from "../api/client.js";
import { getAgent } from "../agents/agents-registry.js";
import { checkInstallSafety } from "../blocklist/blocklist.js";
import { prepareGitHubSkillBundle } from "../commands/add-github-bundle.js";
import { buildGitHubInstallLockEntry } from "../commands/add-lockfile.js";
import { approvedCommitMissing, approvedTree, approvedVersionUnknown, isApprovedTier, noLongerListed, resolveDefaultPin, settleBundle, uncoveredCommit, withCoverage } from "../commands/install-trust.js";
import { getBranchHeadSha, getDefaultBranch } from "../discovery/github-tree.js";
import { textOnlyStandardBundle } from "../installer/bundle-files.js";
import {
  installSkillForAgent,
  installSkillToAgents,
  parseSkillForInstall,
  usesTransformer,
  type AgentInstallResult,
  type MultiInstallResult,
} from "../installer/multi-install.js";
import { safeRepoPath, safeSegment } from "../installer/safe-segment.js";
import { rawFileUrl, readTextOrAbsent } from "../lib/github-read.js";
import { platformClean, platformSecurityVerdict } from "../lib/platform-security.js";
import { isPrivateOrUnknownRepo, parseGitHubRepoRef } from "../lib/private-source.js";
import { decideRegistryTier } from "../lib/registry-tier.js";
import type { RegistryVersion } from "../lib/registry-version.js";
import { ensureLockfile, readLockfile, writeLockfile } from "../lockfile/lockfile.js";
import { withAgents } from "../lockfile/entry-agents.js";
import { recordHalfWritten, watchWrite } from "../commands/partial-write.js";
import {
  approvedHolder, earlierFiles, folderOwners, foreignOwner, foreignOwnerMessage, releaseHalfWritten, releaseOwners, type FolderOwner, type WrittenFolder,
} from "../lockfile/folder-owners.js";
import type { SkillLockEntry } from "../lockfile/types.js";
import { resolveCanonicalSkillsDir, resolveEffectiveSkillsDir } from "../installer/canonical.js";
import { computeSha } from "../updater/source-fetcher.js";
import { extractFrontmatterVersion, resolveLockVersion, setFrontmatterVersion } from "../utils/version.js";

export interface RemoteInstallRequest {
  /** `owner/repo/skill`, with an optional `@version`. */
  identifier: string;
  agentIds: string[];
  scope: "project" | "user";
  projectRoot: string;
  /** Folder of the lockfile this scope writes. */
  lockDir: string;
}

const FULL_SHA = /^[0-9a-f]{40}$/i;

function splitIdentifier(identifier: string): { name: string; version?: string } {
  const at = identifier.lastIndexOf("@");
  return at > identifier.lastIndexOf("/")
    ? { name: identifier.slice(0, at), version: identifier.slice(at + 1).replace(/^v/, "") }
    : { name: identifier };
}

/** True for `owner/repo/skill[@version]`: a skill of a GitHub repository. */
export function isRemoteSkillIdentifier(identifier: string): boolean {
  return splitIdentifier(identifier).name.split("/").length === 3;
}

/** The version to install: the one asked for, or the newest approved one with a commit; null when none is listed. */
function selectVersion(name: string, wanted: string | undefined, versions: readonly RegistryVersion[], approved: RegistryVersion | null): RegistryVersion | null {
  if (wanted === undefined) return approved;
  const match = versions.find((v) => v.version === wanted);
  if (!match) throw new Error(`Version ${wanted} of ${name} is not published on verified-skill.com. Nothing was installed.`);
  if (!match.gitSha) throw new Error(`Version ${wanted} of ${name} has no recorded commit, so it cannot be installed exactly. Nothing was installed.`);
  return match;
}

/** The skills folders a Studio install for `agentIds` can write, the shared one included. */
function studioBases(agentIds: readonly string[], at: { global: boolean; projectRoot: string }): string[] {
  const agents = agentIds.flatMap((id) => getAgent(id) ?? []);
  return [...agents.map((agent) => resolveEffectiveSkillsDir(agent, at)), resolveCanonicalSkillsDir(at)];
}

/** 1996: other lock entries that hold the folder a Studio install writes for `agentIds`. */
export function studioFolderOwners(
  skills: Record<string, SkillLockEntry> | undefined, folder: WrittenFolder, to: { agentIds: readonly string[]; scope: "project" | "user"; projectRoot: string },
): FolderOwner[] {
  const at = { global: to.scope === "user", projectRoot: to.projectRoot };
  const baseOf = (id: string): string | null => {
    const agent = getAgent(id);
    return agent ? resolveEffectiveSkillsDir(agent, at) : null;
  };
  const shared = resolveCanonicalSkillsDir(at);
  return folderOwners(skills, folder.name, [folder], {
    bases: () => {
      const inFolders = to.agentIds.filter((id) => {
        const agent = getAgent(id);
        return !!agent && agent.installMode !== "clipboard" && !usesTransformer(agent, to.scope);
      });
      return [...inFolders.flatMap((id) => baseOf(id) ?? []), ...(inFolders.some((id) => id !== "claude-code") ? [shared] : [])];
    },
    baseOf,
    shared,
  });
}

/** Read, check and install one remote skill. Throws, with nothing written, when any step refuses. */
export async function installRemoteSkill(req: RemoteInstallRequest): Promise<MultiInstallResult> {
  const { name, version: wanted } = splitIdentifier(req.identifier);
  const [owner, repo, skillName] = name.split("/").map((part) => safeSegment(part, "skill identifier"));

  // A repository GitHub does not confirm is public is never named to verified-skill.com.
  if (await isPrivateOrUnknownRepo(owner, repo)) {
    throw new Error(`GitHub does not confirm that ${owner}/${repo} is a public repository. Install it from a terminal: vskill install ${name}`);
  }
  const safety = await checkInstallSafety(skillName, undefined, `https://github.com/${owner}/${repo}`);
  if (safety.blocked) throw new Error(`${name} is on the blocklist${safety.entry?.reason ? `: ${safety.entry.reason}` : ""}. Nothing was installed.`);

  // 1996: a copy recorded VERIFIED, by the skill's own entry or by a plugin of
  // the same repository, is not replaced once the registry lists the skill no more.
  const locked = readLockfile(req.lockDir)?.skills;
  const installed = approvedHolder(locked, skillName, `github:${owner}/${repo}`, studioFolderOwners(locked, { name: skillName }, req));
  const record = await getSkill(name).catch((err: Error & { status?: number }) => {
    const delisted = noLongerListed(owner, repo, skillName, { ok: false, status: err.status }, installed);
    if (delisted) throw new Error(delisted);
    throw new Error(`Could not look up ${name} on verified-skill.com: ${err.message}`);
  });
  const recorded = parseGitHubRepoRef(record.repoUrl);
  if (!recorded || `${recorded.owner}/${recorded.repo}`.toLowerCase() !== `${owner}/${repo}`.toLowerCase()) {
    throw new Error(`verified-skill.com does not list ${name} in the repository ${owner}/${repo}. Nothing was installed.`);
  }
  const path = safeRepoPath(record.skillPath);
  if (!path || path.split("/").pop() !== "SKILL.md") {
    throw new Error(`verified-skill.com lists no usable folder for ${name}. Nothing was installed.`);
  }

  // One commit for SKILL.md, the bundle and the lock.
  const pin = await resolveDefaultPin(owner, repo, skillName, false);
  const delisted = noLongerListed(owner, repo, skillName, pin.lookup, installed);
  if (delisted) throw new Error(delisted);
  // A version the user named needs the list, not the newest one.
  const unknown = wanted !== undefined && pin.lookup?.ok ? null : approvedVersionUnknown(owner, repo, skillName, false, pin, installed);
  if (unknown) throw new Error(`${unknown}. Nothing was installed; try again later.`);
  const selected = selectVersion(name, wanted, pin.lookup?.ok ? pin.lookup.versions : [], pin.approved);
  const branch = await getDefaultBranch(owner, repo);
  const asked = selected?.gitSha ?? branch;
  const commit = FULL_SHA.test(asked) ? asked.toLowerCase() : await getBranchHeadSha(owner, repo, asked);
  if (!commit || !FULL_SHA.test(commit) || (selected && !commit.toLowerCase().startsWith(asked.toLowerCase()))) {
    throw new Error(`Could not resolve ${asked} of ${owner}/${repo} to a commit. Nothing was installed; try again later.`);
  }
  const skillMd = await readTextOrAbsent(rawFileUrl(owner, repo, commit, path), path);
  if (skillMd === null) {
    throw new Error(selected ? approvedCommitMissing(owner, repo, selected, path) : `${path} is not in ${owner}/${repo}. Nothing was installed.`);
  }

  const gateArgs = { owner, repo, skillName, privateRepo: false, force: false, allowUnverified: false, yes: true };
  const platform = await platformSecurityVerdict(gateArgs);
  if (platform.state === "blocked") throw new Error(`verified-skill.com reports CRITICAL findings in ${name}. Nothing was installed.`);
  const prepared = await prepareGitHubSkillBundle({ owner, repo, ref: commit, skillMdPath: path, skillMd, label: skillName });
  if (!prepared.ok) throw new Error(prepared.message);
  if (prepared.bundle.degraded) throw new Error(`${prepared.bundle.degraded}, so it cannot be installed whole. Nothing was installed.`);
  const settleOpts = {
    executables: prepared.bundle.executables,
    treeHash: prepared.treeHash,
    treeHashGap: prepared.treeHashGap,
    lookup: pin.lookup,
    platformOk: platformClean(platform),
  };
  const settled = await settleBundle(gateArgs, withCoverage(platform, uncoveredCommit(pin, commit)), prepared.gate, settleOpts);
  if (settled === "blocked") {
    throw new Error(
      `${name} is unverified and not inert (more than markdown files, or scan findings). Nothing was installed. ` +
        `To install it on the local scan alone, run in a terminal: vskill install ${req.identifier} --allow-unverified`,
    );
  }

  return writeRemoteSkill(req, { owner, repo, skillName, path, branch, commit, skillMd, prepared, pin, selected, pinned: wanted !== undefined, approved: approvedTree(prepared.gate, settleOpts) !== null });
}

interface CheckedSkill {
  owner: string;
  repo: string;
  skillName: string;
  path: string;
  branch: string;
  commit: string;
  skillMd: string;
  prepared: Extract<Awaited<ReturnType<typeof prepareGitHubSkillBundle>>, { ok: true }>;
  pin: Awaited<ReturnType<typeof resolveDefaultPin>>;
  selected: RegistryVersion | null;
  /** The user named the version. */
  pinned: boolean;
  /** The gate approved this exact folder (install-trust.ts approvedTree). */
  approved: boolean;
}

async function writeRemoteSkill(req: RemoteInstallRequest, s: CheckedSkill): Promise<MultiInstallResult> {
  const { bundle } = s.prepared;
  const declaredVersion = extractFrontmatterVersion(s.skillMd);
  let content = s.skillMd;
  if (s.pinned && s.selected && declaredVersion !== s.selected.version) {
    try {
      content = setFrontmatterVersion(content, s.selected.version);
    } catch {
      // A frontmatter the narrow writer will not edit keeps its own version.
    }
  }
  const lockBefore = readLockfile(req.lockDir);
  const owners = studioFolderOwners(lockBefore?.skills, { name: s.skillName, bundleSha: s.prepared.bundleSha, files: bundle.fileList }, req);
  const foreign = foreignOwner(owners, `github:${s.owner}/${s.repo}`);
  if (foreign) throw new Error(foreignOwnerMessage(s.skillName, foreign));
  const previousFiles = earlierFiles(lockBefore?.skills, s.skillName, s.skillName, owners);
  const bases = studioBases(req.agentIds, { global: req.scope === "user", projectRoot: req.projectRoot });
  let halfWritten = false;
  const agents = req.agentIds.map((agentId): AgentInstallResult => {
    const agent = getAgent(agentId);
    if (!agent) return { agentId, status: "error", detail: `unknown agent: ${agentId}` };
    try {
      if (agent.installMode === "clipboard") {
        return installSkillForAgent(agent, parseSkillForInstall(content, s.skillName, textOnlyStandardBundle(bundle.files)), req.scope, req.projectRoot);
      }
      const written = watchWrite(s.skillName, bases, () => installSkillToAgents({
        skillName: s.skillName,
        rawContent: content,
        agents: [agent],
        scope: req.scope,
        projectRoot: req.projectRoot,
        bundleFiles: bundle.files,
        bundleExecutables: bundle.executables,
        previousFiles,
      }), () => { halfWritten = true; });
      return { agentId, status: "installed", detail: written.join(", ") };
    } catch (err) {
      return { agentId, status: "error", detail: err instanceof Error ? err.message : String(err) };
    }
  });

  const count = (status: AgentInstallResult["status"]): number => agents.filter((a) => a.status === status).length;
  const installed = agents.filter((a) => a.status === "installed").map((a) => a.agentId);
  if (installed.length > 0) {
    const { version, declared } = resolveLockVersion(s.skillMd, s.pinned || !declaredVersion ? s.selected?.version : undefined);
    const tier = await decideRegistryTier(`${s.owner}/${s.repo}/${s.skillName}`, s.skillMd, {
      treeHash: s.prepared.treeHash, lookup: s.pin.lookup, approved: s.approved,
    });
    const lock = ensureLockfile(req.lockDir);
    const entry = buildGitHubInstallLockEntry({
      version,
      versionDeclared: declared,
      sha: computeSha(s.skillMd),
      owner: s.owner,
      repo: s.repo,
      sourceSkillPath: s.path,
      branch: s.branch,
      commitSha: s.commit,
      pluginName: s.path.match(/^plugins\/([^/]+)\/skills\/[^/]+\/SKILL\.md$/)?.[1] ?? null,
      global: req.scope === "user",
      files: bundle.fileList,
      tier: tier.tier,
      bundleSha: s.prepared.bundleSha,
    });
    if (s.pinned && s.selected) entry.pinnedVersion = s.selected.version;
    lock.skills[s.skillName] = withAgents(entry, installed, lock.skills[s.skillName]);
    releaseOwners(lock.skills, owners.map((o) => ({ ...o, written: { ...o.written, approved: isApprovedTier(tier.tier) } })));
    // The agent that failed may be one the earlier entry, or another owner of the folder, names.
    if (halfWritten && (lockBefore?.skills?.[s.skillName] || owners.length > 0)) releaseHalfWritten(lock.skills, s.skillName, owners, bundle.fileList);
    lock.agents = [...new Set([...(lock.agents || []), ...installed])];
    writeLockfile(lock, req.lockDir);
  } else if (halfWritten) {
    recordHalfWritten(req.lockDir, s.skillName, owners, bundle.fileList);
  }
  return {
    skill: s.skillName,
    scope: req.scope,
    agents,
    installedCount: count("installed"),
    exportedCount: count("exported"),
    errorCount: count("error"),
  };
}
