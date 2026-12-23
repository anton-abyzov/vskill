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
// Coverage: the platform's security verdict is per skill name. When the
// registry lists scanned versions and the commit read is none of them (the
// approved commit is gone, or a ref the user gave), that verdict does not
// cover the files installed, so the install is treated as unverified.
//
// Unverified decision: after the whole-bundle scan, a skill the platform has
// no verdict for goes through decideUnverifiedInstall with the facts the
// local scan established (lib/platform-security.ts).
//
// `update` and `outdated` follow the same pin for a lock entry
// (resolveEntryPin): the approved version's commit, unless the entry reads a
// ref the user chose (`sourceRefExplicit`; for older entries, a recorded
// branch other than the default branch).
// ---------------------------------------------------------------------------

import {
  decideUnverifiedInstall,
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
import { isGitTreeHash } from "../lib/git-object-hash.js";
import type { SkillLockEntry } from "../lockfile/types.js";
import { dim, green } from "../utils/output.js";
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

/**
 * True when a lock entry reads a ref the user chose. Entries written before
 * `sourceRefExplicit` existed count as explicit when their recorded branch is
 * not the repository's default branch (or the default branch is unknown).
 */
export async function entryHasExplicitRef(
  owner: string,
  repo: string,
  entry: Pick<SkillLockEntry, "sourceRefExplicit" | "sourceBranch">,
): Promise<boolean> {
  if (typeof entry.sourceRefExplicit === "boolean") return entry.sourceRefExplicit;
  if (!entry.sourceBranch) return false;
  try {
    return entry.sourceBranch !== (await getDefaultBranch(owner, repo));
  } catch {
    return true;
  }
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
 */
export async function resolveEntryPin(
  owner: string,
  repo: string,
  skillName: string,
  entry: Pick<SkillLockEntry, "sourceRefExplicit" | "sourceBranch">,
  privateRepo: boolean,
): Promise<EntryPin> {
  if (privateRepo) return { approved: null, explicit: false };
  const pin = await resolveDefaultPin(owner, repo, skillName, false);
  const explicit = await entryHasExplicitRef(owner, repo, entry);
  return { ...pin, approved: explicit ? null : pin.approved, explicit };
}

export function printDefaultPin(name: string, approved: RegistryVersion): void {
  console.log(dim(`  Reading verified-skill.com version ${approved.version} of ${name} (commit ${approved.gitSha!.slice(0, 12)}).`));
}

export function printApprovedCommitMissing(approved: RegistryVersion): void {
  console.log(
    dim(
      `  The approved commit ${approved.gitSha!.slice(0, 12)} (version ${approved.version}) has no SKILL.md at this path; ` +
        "reading the default branch instead.",
    ),
  );
}

/**
 * Null when the commit read is a version the registry scanned, or the
 * registry lists no versions; otherwise why the platform verdict does not
 * cover it.
 */
export function uncoveredCommit(pin: DefaultPin, readCommit: string | null | undefined): string | null {
  if (!pin.lookup?.ok || pin.lookup.versions.length === 0) return null;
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
 * The last step of the install gate, once the bundle has been scanned and its
 * hard-fail findings refused (bundle-gate.ts).
 *
 * Review findings (HIGH or CRITICAL outside the hard-fail set) do not refuse
 * by themselves. When verified-skill.com approved exactly this Git tree and
 * its security answer is clean, the install goes ahead with a verdict line.
 * Otherwise the bundle is unverified content with scripts: a prompt listing
 * the findings at a terminal, and in a non-interactive run a refusal (exit
 * UNVERIFIED_EXIT_CODE) unless --allow-unverified. --force overrides hard-fail
 * findings only (bundle-gate.ts) and never stands in for --allow-unverified.
 *
 * Without review findings this is settleUnverified.
 */
export async function settleBundle(
  args: PlatformSecurityGateArgs,
  verdict: PlatformVerdict,
  gate: BundleGateResult,
  opts: SettleBundleOptions = {},
): Promise<PlatformSecurityGateResult> {
  if (verdict.state === "blocked") return "blocked";
  const review = gate?.review ?? [];
  if (review.length === 0) return settleUnverified(args, verdict, gate, opts.executables);
  const approved = opts.platformOk ? verifiedTreeVersion(opts.lookup, opts.treeHash) : null;
  if (approved) {
    console.log(
      green(
        `  verified-skill.com verdict: version ${approved.version} approved for this exact folder ` +
          `(${approved.bundleHash!.slice(0, 21)}); installing with the findings above listed.`,
      ),
    );
    return "ok";
  }
  if (args.force) {
    console.log(dim("  --force overrides hard-fail findings only; these findings still need a verdict or --allow-unverified."));
  }
  const why = verdict.state === "unverified"
    ? verdict.why
    : opts.treeHash
      ? "verified-skill.com has no approved version with this exact folder"
      : opts.treeHashGap
        ? `this install cannot be tied to one Git tree: ${opts.treeHashGap}, so no verified-skill.com verdict covers it`
        : "this install cannot be tied to one Git tree, so no verified-skill.com verdict covers it";
  return decideUnverifiedInstall(args, why, bundleFacts(gate, opts.executables ?? []));
}

/**
 * The platform step for a bundle without review findings, once it has been
 * scanned. "ok" for a verdict that was not unverified.
 */
export async function settleUnverified(
  args: PlatformSecurityGateArgs,
  verdict: PlatformVerdict,
  gate: BundleGateResult,
  executables: readonly string[] = [],
): Promise<PlatformSecurityGateResult> {
  if (verdict.state !== "unverified") return "ok";
  return decideUnverifiedInstall(args, verdict.why, bundleFacts(gate, executables));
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
    const lookup = privateRepo ? undefined : await lookupRegistryVersions(platformSkillName(owner, repo, s.name));
    if (raw.state === "ok" && verifiedTreeVersion(lookup, s.treeHash)) verifiedTree.add(s.name);
    // As on a single skill install: a name-level verdict does not cover a commit the registry never scanned.
    const verdict = readCommit === undefined ? raw : withCoverage(raw, uncoveredCommit({ lookup, approved: null }, readCommit));
    const settled = await settleBundle(args, verdict, s.gate, {
      executables: s.executables, treeHash: s.treeHash, treeHashGap: s.treeHashGap, lookup, platformOk: raw.state === "ok",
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
