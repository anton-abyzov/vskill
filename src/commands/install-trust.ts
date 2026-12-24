// ---------------------------------------------------------------------------
// What a GitHub install reads and when the platform's silence may block it.
//
// Default pin: a public skill the registry has approved installs the commit
// of its newest approved version (gitSha), not the default branch HEAD. The
// registry answer is fetched once and reused for the lock tier. An explicit
// version or ref the user gave always wins; the tier then says whether that
// folder matches an approved bundle. Private and unconfirmed repositories
// never ask the registry, so their name does not leave the machine.
//
// Coverage: the platform's security verdict is per skill name, so on its
// own it never lets anything install. When the registry lists scanned
// versions and the commit read is none of them, when the version lookup
// failed, or when it lists none, the install is treated as unverified.
//
// The rule (settleBundle): a bundle installs with no question only when
// verified-skill.com approved this exact Git tree and the local scan has no
// hard-fail finding, or when the local scan finds it positively inert
// (scanner/inert.ts). Everything else goes through decideUnverifiedInstall
// (lib/platform-security.ts): a prompt at a terminal, else exit 3 unless
// --allow-unverified. --force lifts hard-fail findings only.
//
// `update` and `outdated` follow the same pin for a lock entry
// (resolveEntryPin): the approved version's commit, unless the entry reads a
// ref the user chose (`sourceRefExplicit`; for older entries, a recorded
// branch other than the default branch).
//
// 1996: a lookup that failed is not "no approved version". `update` then
// fails the entry, and `add` refuses to replace a copy recorded VERIFIED. A
// first `add` reads the branch, as unverified content (settleBundle). The same
// holds when versions are listed but the newest names no full commit, and when
// the registry no longer lists a skill whose installed copy it approved
// (noLongerListed); there `add --allow-unverified` takes the branch. The copy
// counts whichever entry holds it: the skill's own, or a plugin of the same
// repository (lockfile/folder-owners.ts approvedHolder).
// ---------------------------------------------------------------------------

import {
  decideUnverifiedInstall,
  platformClean,
  platformSecurityVerdict,
  platformSkillName,
  UNVERIFIED_EXIT_CODE,
  type PlatformSecurityGateArgs,
  type PlatformSecurityGateResult,
  type PlatformVerdict,
  type UnverifiedBundleFacts,
} from "../lib/platform-security.js";
import { latestApprovedVersion, lookupRegistryVersions, type RegistryLookup, type RegistryVersion } from "../lib/registry-version.js";
import { getDefaultBranch } from "../discovery/github-tree.js";
import { GitHubReadError } from "../lib/github-read.js";
import { getRepoVisibility } from "../lib/repo-visibility.js";
import { repoUnansweredReason } from "../lib/private-source.js";
import { isGitTreeHash } from "../lib/git-object-hash.js";
import { sameOrigin, type HeldCopy } from "../lockfile/folder-owners.js";
import type { SkillLockEntry } from "../lockfile/types.js";
import { dim, green, yellow } from "../utils/output.js";
import { skillFolderUrl } from "./name-collisions.js";
import { bundleFacts, type BlockingFile, type BundleGateResult } from "./bundle-gate.js";

export interface DefaultPin {
  /** The registry's answer, for the lock tier; undefined when it was not asked. */
  lookup?: RegistryLookup;
  /** Newest approved version with a full commit, when there is one. */
  approved: RegistryVersion | null;
}

/** Ask the registry which commit a default install of a public skill reads. */
export async function resolveDefaultPin(
  owner: string,
  repo: string,
  skillName: string,
  privateRepo: boolean,
): Promise<DefaultPin> {
  if (privateRepo) return { approved: null };
  const lookup = await lookupRegistryVersions(platformSkillName(owner, repo, skillName));
  return { lookup, approved: lookup.ok ? latestApprovedVersion(lookup.versions) : null };
}

/** The copy in place; `key` names the entry that holds it when it is not the skill's own. */
type InstalledCopy = Pick<HeldCopy, "tier" | "source" | "scope" | "key">;

/** True when `installed` is this repository's copy, recorded as approved. */
function approvedCopy(owner: string, repo: string, installed: InstalledCopy | undefined): boolean {
  return isApprovedTier(installed?.tier) && sameOrigin(installed!.source, `github:${owner}/${repo}`);
}

/**
 * Why a copy recorded as approved is not replaced once verified-skill.com
 * lists no version of its skill (a 404 or an empty list), and how to go on.
 * Null for a copy that was never approved: it follows its branch.
 */
export function noLongerListed(
  owner: string, repo: string, skillName: string, lookup: RegistryLookup | undefined, installed: InstalledCopy | undefined,
): string | null {
  if (!lookup || (lookup.ok ? lookup.versions.length > 0 : lookup.status !== 404) || !approvedCopy(owner, repo, installed)) return null;
  const level = installed!.scope === "user" ? " --global" : "";
  const holder = installed!.key ?? skillName;
  return (
    `verified-skill.com no longer lists ${owner}/${repo}/${skillName}, so nothing approves replacing the installed copy` +
    `${holder === skillName ? "" : ` (it belongs to ${holder})`}, and it was left as it is. ` +
    `Remove it with vskill remove ${holder}${level}, or take the unapproved branch with vskill install ${owner}/${repo}/${skillName}${level} --allow-unverified`
  );
}

/**
 * Why the approved version of a skill is not known: verified-skill.com did
 * not answer (a 404 is an answer, except over an approved copy: see
 * noLongerListed), its newest version names no full commit, or GitHub did not say whether the repository is public, so nobody was
 * asked. Null when it is known, or when the repository is private. A
 * repository that is private or gone now, but whose installed copy was
 * approved, is unknown too: that copy was public when it was installed.
 */
export function approvedVersionUnknown(
  owner: string, repo: string, skillName: string, privateRepo: boolean, pin: DefaultPin, installed?: InstalledCopy,
): string | null {
  const delisted = noLongerListed(owner, repo, skillName, pin.lookup, installed);
  if (delisted) return delisted;
  if (pin.lookup?.ok && pin.lookup.versions.length > 0 && !pin.approved) {
    return (
      `verified-skill.com lists ${pin.lookup.versions[0].version} as the newest version of ${owner}/${repo}/${skillName} ` +
      "without an approved full commit, so its approved version is unknown"
    );
  }
  if (pin.lookup && !pin.lookup.ok && pin.lookup.status !== 404) {
    const status = pin.lookup.status ? ` (HTTP ${pin.lookup.status})` : "";
    return `Could not list the versions of ${owner}/${repo}/${skillName} on verified-skill.com${status}, so its approved version is unknown`;
  }
  const unanswered = privateRepo ? repoUnansweredReason(owner, repo) : null;
  if (unanswered) return `${unanswered} and did not confirm that ${owner}/${repo} is public, so the approved version of ${skillName} is unknown`;
  return privateRepo && approvedCopy(owner, repo, installed)
    ? `GitHub no longer shows ${owner}/${repo} as a public repository, so the approved version of ${skillName} is unknown`
    : null;
}

/**
 * `add` with the approved version unknown: the refusal when that would
 * replace a copy of this skill recorded VERIFIED, else null after saying that
 * the branch is read. --allow-unverified is the user's consent only for a
 * skill the registry no longer lists; a failed lookup is no answer to accept.
 */
export function refuseOverVerified(
  owner: string, repo: string, skillName: string, privateRepo: boolean, pin: DefaultPin, installed: InstalledCopy | undefined, allowUnverified: boolean,
): string | null {
  const delisted = noLongerListed(owner, repo, skillName, pin.lookup, installed);
  if (delisted && !allowUnverified) return `${delisted}.`;
  if (delisted) {
    console.log(yellow(`  verified-skill.com no longer lists ${owner}/${repo}/${skillName}. --allow-unverified: replacing the approved copy with the branch as unverified content.`));
    return null;
  }
  const unknown = approvedVersionUnknown(owner, repo, skillName, privateRepo, pin, installed);
  if (!unknown) return null;
  if (approvedCopy(owner, repo, installed)) {
    return `${unknown}. The installed copy is an approved one and was left as it is. Try again later, or give the GitHub URL of the skill's folder on a branch to take that branch as it is.`;
  }
  console.log(yellow(`  ${unknown}. Reading the branch as unverified content.`));
  return null;
}

/**
 * True when a lock entry reads a ref the user chose. Entries written before
 * `sourceRefExplicit` existed count as explicit when their recorded branch is
 * not the repository's default branch. "HEAD" is what an install records when
 * GitHub did not name the default branch. Throws when GitHub does not name it
 * now: a recorded default branch must not pass for the user's choice.
 */
export async function entryHasExplicitRef(
  owner: string,
  repo: string,
  entry: Pick<SkillLockEntry, "sourceRefExplicit" | "sourceBranch">,
): Promise<boolean> {
  if (typeof entry.sourceRefExplicit === "boolean") return entry.sourceRefExplicit;
  if (!entry.sourceBranch || entry.sourceBranch === "HEAD") return false;
  const defaultBranch = await getDefaultBranch(owner, repo);
  if (defaultBranch === "HEAD") throw new GitHubReadError(`Could not read the default branch of ${owner}/${repo} from GitHub`);
  return entry.sourceBranch !== defaultBranch;
}

export interface EntryPin extends DefaultPin {
  /** The entry reads a ref the user chose; `approved` is then null. */
  explicit: boolean;
}

/**
 * The pin `update` and `outdated` follow for a GitHub lock entry, the same
 * rule as a default install: the newest approved version's commit, unless
 * the entry reads an explicit ref. The registry answer is kept for the
 * coverage check either way. Private and unconfirmed repositories never ask.
 * Throws when the approved version is unknown (approvedVersionUnknown): the
 * branch must not replace the installed copy because a lookup failed.
 */
export async function resolveEntryPin(
  owner: string,
  repo: string,
  skillName: string,
  entry: Pick<SkillLockEntry, "sourceRefExplicit" | "sourceBranch" | "sourcePrivate" | "tier" | "source" | "bundleSha"> & { key?: string },
  privateRepo: boolean,
): Promise<EntryPin> {
  const pin = await resolveDefaultPin(owner, repo, skillName, privateRepo);
  const explicit = privateRepo ? entry.sourceRefExplicit === true : await entryHasExplicitRef(owner, repo, entry);
  // Never approved, so its own repository is the only source. Older versions
  // recorded VERIFIED for a private skill too, but no bundle hash.
  const own = !isApprovedTier(entry.tier) ? entry.sourcePrivate === true
    : !entry.bundleSha && (entry.sourcePrivate === true || getRepoVisibility(`${owner}/${repo}`) === "private");
  const unknown = explicit || own ? null : approvedVersionUnknown(owner, repo, skillName, privateRepo, pin, entry);
  if (unknown) throw new GitHubReadError(unknown);
  return { ...pin, approved: explicit ? null : pin.approved, explicit };
}

export function printDefaultPin(name: string, approved: RegistryVersion): void {
  console.log(dim(`  Reading verified-skill.com version ${approved.version} of ${name} (commit ${approved.gitSha!.slice(0, 12)}).`));
}

/** 1996: the approved commit lacks the skill; the branch is not read in its place. */
export function approvedCommitMissing(owner: string, repo: string, approved: RegistryVersion, skillMdPath: string): string {
  return (
    `The approved commit ${approved.gitSha!.slice(0, 12)} (version ${approved.version}) has no ${skillMdPath}, and no other commit was read. ` +
    `To install the skill as it is on a branch, give its folder: ${skillFolderUrl(owner, repo, "<branch>", skillMdPath)}`
  );
}

/**
 * Null when the commit read is a version the registry scanned, or the
 * registry was not asked (a private repository); otherwise why the
 * platform verdict does not cover it. A failed lookup, or one that lists no
 * versions, is no verdict.
 */
export function uncoveredCommit(pin: DefaultPin, readCommit: string | null | undefined): string | null {
  if (!pin.lookup) return null;
  if (!pin.lookup.ok) return "verified-skill.com could not list the versions it scanned for this skill, so no verdict covers these files";
  if (pin.lookup.versions.length === 0) return "verified-skill.com lists no scanned version of this skill, so no verdict covers these files";
  const commit = readCommit?.toLowerCase() ?? "";
  const known = /^[0-9a-f]{40}$/.test(commit) &&
    pin.lookup.versions.some((v) => !!v.gitSha && commit.startsWith(v.gitSha.toLowerCase()));
  if (known) return null;
  const what = /^[0-9a-f]{40}$/.test(commit) ? `commit ${commit.slice(0, 12)}` : `${readCommit ?? "the default branch"}`;
  return `${what} is not a version verified-skill.com scanned for this skill, so its verdict does not cover these files`;
}

/** A platform "ok" that does not cover the commit read becomes unverified. */
export function withCoverage(verdict: PlatformVerdict, uncovered: string | null): PlatformVerdict {
  return verdict.state === "ok" && uncovered ? { state: "unverified", why: uncovered } : verdict;
}

/** Certification tiers the registry writes for a published (approved) version. */
const APPROVED_TIERS: ReadonlySet<string> = new Set(["VERIFIED", "CERTIFIED"]);
export const isApprovedTier = (tier: string | undefined): boolean => !!tier && APPROVED_TIERS.has(tier);

/**
 * The registry version whose approved bundle hash is exactly this folder's
 * Git tree, or null. A missing tree hash (root folder, branch ref, degraded
 * fetch, local folder) or a lookup that failed never matches.
 */
export function verifiedTreeVersion(
  lookup: RegistryLookup | undefined,
  treeHash: string | null | undefined,
): RegistryVersion | null {
  if (!lookup?.ok || !isGitTreeHash(treeHash)) return null;
  const tree = treeHash.toLowerCase();
  return lookup.versions.find((v) =>
    APPROVED_TIERS.has(v.certTier) && isGitTreeHash(v.bundleHash) && v.bundleHash.toLowerCase() === tree) ?? null;
}

export interface SettleBundleOptions {
  executables?: readonly string[];
  /** `git-tree:<sha>` of the folder that was scanned and will be installed. */
  treeHash?: string | null;
  /** The registry's answer for this skill (the pin's lookup). */
  lookup?: RegistryLookup;
  /** The security endpoint answered with a non-critical, completed scan (before the coverage check). */
  platformOk?: boolean;
  /** Why there is no tree hash, for the unverified message (github-skill-bundle.ts treeHashGap). */
  treeHashGap?: string | null;
}

/**
 * The approved version that covers this install, or null: its exact Git tree
 * is approved, the security answer was clean and not overridden, and --force
 * lifted no hard-fail finding. Only then may the lock tier be VERIFIED
 * (lib/registry-tier.ts `approved`), whatever else let the install go on.
 */
export function approvedTree(
  gate: BundleGateResult | undefined,
  opts: Pick<SettleBundleOptions, "treeHash" | "lookup" | "platformOk">,
): RegistryVersion | null {
  const hardFail = !!gate?.forced || (gate?.blocking ?? []).length > 0;
  return opts.platformOk && !hardFail ? verifiedTreeVersion(opts.lookup, opts.treeHash) : null;
}

/**
 * The last step of the install gate, once the bundle has been scanned and its
 * hard-fail findings refused (bundle-gate.ts).
 *
 * A bundle installs with no question in two cases only: verified-skill.com
 * approved exactly this Git tree (and its security answer is clean, not
 * overridden) while the local scan has no hard-fail finding; or the local
 * scan finds the bundle positively inert (bundleFacts). A name-level "ok",
 * a private repository, a failed registry lookup or a clean verdict for
 * another tree grants nothing. Everything else is unverified content: a
 * prompt listing the findings at a terminal, and in a non-interactive run a
 * refusal (exit UNVERIFIED_EXIT_CODE) unless --allow-unverified. --force
 * overrides hard-fail findings only (bundle-gate.ts); a forced gate is
 * never approved and never inert, so --force alone installs nothing here.
 */
export async function settleBundle(
  args: PlatformSecurityGateArgs,
  verdict: PlatformVerdict,
  gate: BundleGateResult,
  opts: SettleBundleOptions = {},
): Promise<PlatformSecurityGateResult> {
  if (verdict.state === "blocked") return "blocked";
  const hardFail = !!gate?.forced || (gate?.blocking ?? []).length > 0;
  const approved = approvedTree(gate, opts);
  if (approved) {
    const listed = (gate?.review ?? []).length > 0 ? "; installing with the findings above listed" : "";
    console.log(
      green(
        `  verified-skill.com verdict: version ${approved.version} approved for this exact folder ` +
          `(${approved.bundleHash!.slice(0, 21)})${listed}.`,
      ),
    );
    return "ok";
  }
  if (args.force) {
    console.log(dim("  --force overrides hard-fail findings only; this install still needs a verdict for this exact folder, or --allow-unverified."));
  }
  const why = verdict.state === "unverified"
    ? verdict.why
    : hardFail
      ? "--force lifted hard-fail findings, so no verified-skill.com verdict covers this install"
      : args.privateRepo
        ? "a private repository has no verified-skill.com verdict"
        : opts.treeHash
          ? "verified-skill.com has no approved version with this exact folder"
          : opts.treeHashGap
            ? `this install cannot be tied to one Git tree: ${opts.treeHashGap}, so no verified-skill.com verdict covers it`
            : "this install cannot be tied to one Git tree, so no verified-skill.com verdict covers it";
  return decideUnverifiedInstall(args, why, bundleFacts(gate, opts.executables ?? []));
}

/** An install refused with a specific exit code (1 for a refusal, 3 for unverified). */
export class InstallRefusal extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode: number) {
    super(message);
    this.name = "InstallRefusal";
    this.exitCode = exitCode;
  }
}

export interface PluginReviewSkill {
  name: string;
  gate: BundleGateResult;
  executables: readonly string[];
  treeHash: string | null;
  /** Why treeHash is null, for the unverified message. */
  treeHashGap?: string | null;
  /** The commit (or branch) this folder was read at, when it is not the plugin's. */
  readCommit?: string;
  /** The registry's answer the read followed; asked for here when absent. */
  lookup?: RegistryLookup;
}

/**
 * The settle step for GitHub plugin installs (`--repo --plugin` and
 * marketplace plugins): every skill folder goes through the same gate as a
 * single skill install (security answer, the approved Git tree, else the
 * unverified decision, where only an inert folder installs with no
 * question). The plugin's commands, which no registry hash covers, go
 * through the unverified decision unless they are inert. --force does not
 * skip either. Throws InstallRefusal. Returns the skills verified-skill.com
 * approved for their exact tree: only those may be labelled verified.
 */
export async function settlePluginReview(
  owner: string,
  repo: string,
  privateRepo: boolean,
  flags: { force?: boolean; allowUnverified?: boolean; yes?: boolean },
  skills: readonly PluginReviewSkill[],
  commandReview: readonly BlockingFile[],
  commandFacts?: UnverifiedBundleFacts,
  /** The commit (or branch) the skill folders were read at, for the coverage check. */
  readCommit?: string | null,
): Promise<Set<string>> {
  const base = { owner, repo, privateRepo, force: !!flags.force, allowUnverified: !!flags.allowUnverified, yes: !!flags.yes };
  const verifiedTree = new Set<string>();
  for (const s of skills) {
    const args = { ...base, skillName: s.name };
    const raw = await platformSecurityVerdict(args);
    if (raw.state === "blocked") {
      throw new InstallRefusal(`Refusing to install ${s.name}: verified-skill.com reports CRITICAL findings.`, 1);
    }
    const lookup = privateRepo ? undefined : s.lookup ?? (await lookupRegistryVersions(platformSkillName(owner, repo, s.name)));
    if (approvedTree(s.gate, { treeHash: s.treeHash, lookup, platformOk: platformClean(raw) })) verifiedTree.add(s.name);
    // As on a single skill install: a name-level verdict does not cover a commit the registry never scanned.
    const commit = s.readCommit ?? readCommit;
    const verdict = commit === undefined ? raw : withCoverage(raw, uncoveredCommit({ lookup, approved: null }, commit));
    const settled = await settleBundle(args, verdict, s.gate, {
      executables: s.executables, treeHash: s.treeHash, treeHashGap: s.treeHashGap, lookup, platformOk: platformClean(raw),
    });
    if (settled === "blocked") {
      throw new InstallRefusal(`Not installing the plugin: ${s.name} is unverified. Use --allow-unverified to install it on the local scan alone.`, UNVERIFIED_EXIT_CODE);
    }
  }
  if (commandReview.length === 0 && (!commandFacts || (commandFacts.docsOnly && commandFacts.clean))) return verifiedTree;
  const findings = commandReview.map((b) => `${b.path}: ${b.findings.slice(0, 4).join("; ")}`);
  const decision = await decideUnverifiedInstall(
    { ...base, skillName: "commands", label: `${owner}/${repo} plugin commands` },
    "plugin commands have no verified-skill.com verdict",
    { clean: false, docsOnly: false, reasons: commandFacts?.reasons ?? [], findings },
  );
  if (decision === "blocked") {
    throw new InstallRefusal("Not installing the plugin: its commands are unverified. Use --allow-unverified to install them on the local scan alone.", UNVERIFIED_EXIT_CODE);
  }
  return verifiedTree;
}
