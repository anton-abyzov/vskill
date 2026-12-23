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
// ---------------------------------------------------------------------------

import {
  decideUnverifiedInstall,
  platformSkillName,
  type PlatformSecurityGateArgs,
  type PlatformSecurityGateResult,
  type PlatformVerdict,
} from "../lib/platform-security.js";
import { latestApprovedVersion, lookupRegistryVersions, type RegistryLookup, type RegistryVersion } from "../lib/registry-version.js";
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
