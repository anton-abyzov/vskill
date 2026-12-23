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
  platformSkillName,
  type PlatformSecurityGateArgs,
  type PlatformSecurityGateResult,
  type PlatformVerdict,
} from "../lib/platform-security.js";
import { latestApprovedVersion, lookupRegistryVersions, type RegistryLookup, type RegistryVersion } from "../lib/registry-version.js";
import { getDefaultBranch } from "../discovery/github-tree.js";
import type { SkillLockEntry } from "../lockfile/types.js";
import { dim } from "../utils/output.js";
import { bundleFacts, type BundleGateResult } from "./bundle-gate.js";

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

/**
 * The last step of the platform gate, once the bundle has been scanned.
 * "ok" for a verdict that was not unverified.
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
