// ---------------------------------------------------------------------------
// 0932: resolve a published registry version of a public skill.
//
// verified-skill.com stores, per published version, the commit it scanned
// (gitSha) and the SKILL.md content hash. `vskill install owner/repo/skill@1.2.3`
// (or `--version 1.2.3`) installs the content of that commit instead of the
// repo's current HEAD, and `vskill pin` validates against the same list.
//
// Per version the registry also serves `bundleHash`, the Git tree SHA of the
// skill folder at that commit (`git-tree:<sha>`), or null for older rows.
// Without an explicit version, an install of a public skill reads the newest
// approved version's commit (latestApprovedVersion) rather than HEAD.
// ---------------------------------------------------------------------------

import { getVersions, type SkillVersionEntry } from "../api/client.js";
import { getBranchHeadSha } from "../discovery/github-tree.js";
import { GitHubReadError } from "./github-read.js";
import { dim, red } from "../utils/output.js";

export interface RegistryVersion {
  version: string;
  gitSha: string | null;
  contentHash: string | null;
  /** `git-tree:<sha>` of the skill folder at `gitSha`; null for rows from before it. */
  bundleHash?: string | null;
  certTier: string;
  createdAt: string;
}

export class RegistryVersionError extends Error {
  readonly available: string[];
  readonly code: "unknown_version" | "no_commit" | "unavailable";
  constructor(message: string, code: RegistryVersionError["code"], available: string[] = []) {
    super(message);
    this.name = "RegistryVersionError";
    this.code = code;
    this.available = available;
  }
}

const FULL_COMMIT = /^[0-9a-f]{40}$/i;
const SEMVERISH = /^v?\d+(\.\d+){0,2}([-+][0-9A-Za-z.-]+)?$/;

/**
 * Split a trailing `@version` off an `owner/repo/skill@version` source.
 * Only a three-part, non-URL source with a version-like suffix is split, so
 * scoped names and URLs pass through unchanged.
 */
export function splitVersionSuffix(source: string): { source: string; version?: string } {
  if (source.includes("://")) return { source };
  const at = source.lastIndexOf("@");
  if (at <= 0) return { source };
  const base = source.slice(0, at);
  const version = source.slice(at + 1);
  if (base.split("/").length !== 3 || !SEMVERISH.test(version)) return { source };
  return { source: base, version: version.replace(/^v/, "") };
}

function toRegistryVersion(v: SkillVersionEntry): RegistryVersion {
  return {
    version: v.version,
    gitSha: v.gitSha && /^[0-9a-f]{7,40}$/i.test(v.gitSha) ? v.gitSha : null,
    contentHash: v.contentHash ?? null,
    bundleHash: v.bundleHash ?? null,
    certTier: v.certTier,
    createdAt: v.createdAt,
  };
}

/** Every published version of `owner/repo/skill`, newest first. Throws when the registry is unreachable. */
export async function listRegistryVersions(fullName: string): Promise<RegistryVersion[]> {
  const versions = await getVersions(fullName, { limit: 100 });
  return versions.filter((v) => v.version).map(toRegistryVersion);
}

/** The registry's answer for one skill, fetched once and shared by the pin and the tier. */
export type RegistryLookup =
  | { ok: true; versions: RegistryVersion[] }
  /** 404: not published; other statuses or none: unreachable. */
  | { ok: false; status?: number };

/** listRegistryVersions that never throws. */
export async function lookupRegistryVersions(fullName: string): Promise<RegistryLookup> {
  try {
    return { ok: true, versions: await listRegistryVersions(fullName) };
  } catch (err) {
    const status = (err as { status?: number }).status;
    return typeof status === "number" ? { ok: false, status } : { ok: false };
  }
}

/**
 * The version a default install reads: the newest published version, when it
 * is approved and records the full commit it was scanned at. Null otherwise.
 * 1996: null with versions listed is not "nothing approved"; an older version
 * is not read in its place (install-trust.ts approvedVersionUnknown).
 */
export function latestApprovedVersion(versions: readonly RegistryVersion[]): RegistryVersion | null {
  const newest = versions[0];
  return newest?.gitSha && FULL_COMMIT.test(newest.gitSha) && ["VERIFIED", "CERTIFIED"].includes(newest.certTier) ? newest : null;
}

/**
 * Resolve `version` of `owner/repo/skill` to the commit the registry scanned.
 * Throws RegistryVersionError for an unknown version (with the available
 * versions), a version without a recorded commit, or an unreachable registry.
 */
export async function resolveRegistryVersion(
  owner: string,
  repo: string,
  skill: string,
  version: string,
): Promise<RegistryVersion> {
  const fullName = `${owner}/${repo}/${skill}`;
  let versions: RegistryVersion[];
  try {
    versions = await listRegistryVersions(fullName);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 404) {
      throw new RegistryVersionError(`${fullName} is not published on verified-skill.com.`, "unknown_version");
    }
    throw new RegistryVersionError(
      `Could not reach verified-skill.com to resolve ${fullName}@${version}: ${(err as Error).message}`,
      "unavailable",
    );
  }
  const wanted = version.replace(/^v/, "");
  const match = versions.find((v) => v.version === wanted);
  const available = versions.map((v) => v.version);
  if (!match) {
    throw new RegistryVersionError(`Version ${wanted} of ${fullName} is not published.`, "unknown_version", available);
  }
  if (!match.gitSha) {
    throw new RegistryVersionError(
      `Version ${wanted} of ${fullName} has no recorded commit on verified-skill.com, so it cannot be installed exactly.`,
      "no_commit",
      available,
    );
  }
  return match;
}

/**
 * resolveRegistryVersion for a CLI command: prints the reason (and the
 * available versions) and exits 1 when the version cannot be installed.
 */
export async function resolveRegistryVersionOrExit(
  owner: string,
  repo: string,
  skill: string,
  version: string,
): Promise<RegistryVersion> {
  try {
    return await resolveRegistryVersion(owner, repo, skill, version);
  } catch (err) {
    if (!(err instanceof RegistryVersionError)) throw err;
    console.error(red(err.message));
    if (err.available.length > 0) {
      console.error(dim(`Available versions: ${err.available.join(", ")}`));
    }
    return process.exit(1);
  }
}

/**
 * 1996: the full commit of a resolved version. A row may record a short sha,
 * which a branch or tag can also be named: GitHub resolves it, and an answer
 * that is another commit, or none, throws.
 */
export async function versionCommit(owner: string, repo: string, picked: RegistryVersion): Promise<string> {
  const recorded = picked.gitSha!.toLowerCase();
  if (FULL_COMMIT.test(recorded)) return recorded;
  const commit = (await getBranchHeadSha(owner, repo, recorded))?.toLowerCase();
  if (commit && FULL_COMMIT.test(commit) && commit.startsWith(recorded)) return commit;
  throw new GitHubReadError(`Could not resolve ${recorded}, the commit of version ${picked.version}, to one commit of ${owner}/${repo}`);
}

/** The command that installs `fullName` at `version`. */
export function pinnedInstallCommand(fullName: string, version: string): string {
  return `vskill install ${fullName}@${version}`;
}
