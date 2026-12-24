// ---------------------------------------------------------------------------
// 0932: the lock `tier` of an installed skill comes from the registry.
//
// A skill is VERIFIED only when the whole installed folder is a version
// verified-skill.com approved: the Git tree SHA of the fetched skill folder
// at the installed commit equals the version's `bundleHash`
// (`git-tree:<sha>`). A tree SHA is content-addressed, so it identifies the
// version at whatever ref the install read. The lockfile's own bundle hash
// (`v1:<sha256>`) is a different algorithm and is never compared with it.
//
// A SKILL.md content-hash match alone is not enough. When the matching
// version has no bundle hash (rows from before it), or the install could not
// tie its files to one tree (a folder at the repository root, a branch ref, a
// degraded fetch, a local folder, registry-inline content), the skill is
// UNSCANNED with the reason "bundle_unverified", and the install says which.
// An install whose tree is approved is UNSCANNED too when it was forced, or
// when the platform's security answer was not clean: the caller passes what
// its gate settled (`approved`), and a missing answer counts as no.
// Anything else (content newer than the last publish, a skill the registry
// never saw, a private repo, an unreachable registry) is UNSCANNED too.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { lookupRegistryVersions, type RegistryLookup, type RegistryVersion } from "./registry-version.js";
import { isGitTreeHash } from "./git-object-hash.js";
import { dim, yellow } from "../utils/output.js";

export type RegistryTier = "VERIFIED" | "UNSCANNED";

/** Why a SKILL.md match did not make the bundle VERIFIED. */
export type BundleCheck =
  /** The matching version carries no bundle hash (a row from before bundle hashes). */
  | "no_registry_hash"
  /** The install could not tie its files to one Git tree. */
  | "not_checked";

export interface RegistryTierDecision {
  tier: RegistryTier;
  /** Registry version that matched the installed content. */
  matchedVersion?: string;
  /** Newest version the registry has, when it answered. */
  latestVersion?: string;
  /** Why the skill is not VERIFIED. */
  reason?:
    | "private"
    | "not_published"
    | "content_differs"
    | "unreachable"
    | "no_identity"
    /** SKILL.md matched a version, but the bundle could not be compared (see bundleCheck). */
    | "bundle_unverified"
    /** SKILL.md matched a version, but the folder's tree differs from every approved bundle. */
    | "bundle_differs"
    /** The folder is an approved bundle, but the install gate did not approve it (forced, or no clean security answer). */
    | "not_settled";
  /** With bundle_unverified: what was missing. */
  bundleCheck?: BundleCheck;
  /** Files besides SKILL.md that no registry hash covered (plugin extras such as commands). */
  uncheckedFiles?: number;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Same rule as the platform's canonicalContentHash (lib/integrity/canonical-hash.ts). */
export function stripTopLevelVersion(content: string): string {
  const fmRe = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/;
  const match = content.match(fmRe);
  if (!match) return content;
  const stripped = match[1].replace(/^version\s*:\s*[^\n]*\r?\n?/m, "");
  if (stripped === match[1]) return content;
  return content.replace(fmRe, `---\n${stripped}\n---\n`);
}

/** Every hash the registry may have recorded for this SKILL.md. */
export function skillContentHashes(content: string): Set<string> {
  const lf = content.replace(/\r\n/g, "\n");
  return new Set([sha256Hex(content), sha256Hex(lf), sha256Hex(stripTopLevelVersion(lf))]);
}

function normaliseHash(hash: string | null): string | null {
  if (!hash) return null;
  const h = hash.trim().toLowerCase().replace(/^sha256[:-]/, "");
  return /^[0-9a-f]{64}$/.test(h) ? h : null;
}

export interface BundleIdentity {
  /**
   * `git-tree:<sha>` of the installed skill folder at the installed commit
   * (bundleTreeHash); absent when the install cannot be tied to one tree.
   */
  treeHash?: string | null;
}

const APPROVED_TREE_TIERS: ReadonlySet<string> = new Set(["VERIFIED", "CERTIFIED"]);

/** Match installed content against already-fetched registry versions. */
export function matchRegistryVersion(
  versions: RegistryVersion[],
  content: string,
  bundle: BundleIdentity = {},
): RegistryTierDecision {
  const latestVersion = versions[0]?.version;
  if (versions.length === 0) return { tier: "UNSCANNED", reason: "not_published" };
  const treeHash = isGitTreeHash(bundle.treeHash) ? bundle.treeHash.toLowerCase() : null;
  if (treeHash) {
    // Only an approved version's tree is a verified verdict (install-trust.ts verifiedTreeVersion).
    const byTree = versions.find((v) =>
      APPROVED_TREE_TIERS.has(v.certTier) && isGitTreeHash(v.bundleHash) && v.bundleHash.toLowerCase() === treeHash);
    if (byTree) return { tier: "VERIFIED", matchedVersion: byTree.version, latestVersion };
  }
  const hashes = skillContentHashes(content);
  const match = versions.find((v) => {
    const h = normaliseHash(v.contentHash);
    return h !== null && hashes.has(h);
  });
  if (!match) return { tier: "UNSCANNED", latestVersion, reason: "content_differs" };
  const matched = { matchedVersion: match.version, latestVersion };
  if (!isGitTreeHash(match.bundleHash)) {
    return { tier: "UNSCANNED", ...matched, reason: "bundle_unverified", bundleCheck: "no_registry_hash" };
  }
  if (!treeHash) return { tier: "UNSCANNED", ...matched, reason: "bundle_unverified", bundleCheck: "not_checked" };
  return { tier: "UNSCANNED", ...matched, reason: "bundle_differs" };
}

export interface DecideTierOptions extends BundleIdentity {
  /** A private (or unconfirmed) repo: never asks the registry. */
  privateRepo?: boolean;
  /** The registry's answer when the install already asked (the default pin does). */
  lookup?: RegistryLookup;
  /**
   * The install gate approved this exact folder (install-trust.ts
   * approvedTree). Without it the tier is never VERIFIED.
   */
  approved?: boolean;
}

/**
 * Decide the lock tier for `fullName` (owner/repo/skill, or a registry name)
 * given the SKILL.md content that was installed. Never throws.
 */
export async function decideRegistryTier(
  fullName: string | null,
  content: string,
  opts: DecideTierOptions = {},
): Promise<RegistryTierDecision> {
  if (opts.privateRepo) return { tier: "UNSCANNED", reason: "private" };
  if (!fullName) return { tier: "UNSCANNED", reason: "no_identity" };
  const lookup = opts.lookup ?? (await lookupRegistryVersions(fullName));
  if (!lookup.ok) return { tier: "UNSCANNED", reason: lookup.status === 404 ? "not_published" : "unreachable" };
  const decision = matchRegistryVersion(lookup.versions, content, opts);
  if (decision.tier === "VERIFIED" && opts.approved !== true) return { ...decision, tier: "UNSCANNED", reason: "not_settled" };
  return decision;
}

export interface DecidePluginTierOptions {
  privateRepo?: boolean;
  /** Installed files no skill folder covers (a plugin's commands). */
  extraFiles?: number;
}

/**
 * Several skills installed under one lock entry (a plugin): VERIFIED only
 * when the install gate approved every skill folder as an approved bundle and
 * nothing else was installed beside them.
 */
export async function decideRegistryTierForSkills(
  ownerRepo: string | null,
  skills: Array<{ name: string; content: string } & Pick<DecideTierOptions, "treeHash" | "lookup" | "approved">>,
  opts: DecidePluginTierOptions = {},
): Promise<RegistryTierDecision> {
  if (skills.length === 0) return { tier: "UNSCANNED", reason: "no_identity" };
  let first: RegistryTierDecision | null = null;
  for (const s of skills) {
    const d = await decideRegistryTier(ownerRepo ? `${ownerRepo}/${s.name}` : null, s.content, {
      privateRepo: opts.privateRepo,
      treeHash: s.treeHash,
      lookup: s.lookup,
      approved: s.approved,
    });
    if (d.tier !== "VERIFIED") return d;
    first ??= d;
  }
  const extra = Math.max(0, opts.extraFiles ?? 0);
  if (extra > 0) {
    return { ...first!, tier: "UNSCANNED", reason: "bundle_unverified", bundleCheck: "not_checked", uncheckedFiles: extra };
  }
  return first!;
}

/** SKILL.md bodies of a local plugin folder (`skills/<name>/SKILL.md`, or a root SKILL.md). */
export function readPluginDirSkills(pluginDir: string): Array<{ name: string; content: string }> {
  const out: Array<{ name: string; content: string }> = [];
  try {
    const skillsDir = join(pluginDir, "skills");
    if (existsSync(skillsDir)) {
      for (const d of readdirSync(skillsDir, { withFileTypes: true }) ?? []) {
        const file = join(skillsDir, d.name, "SKILL.md");
        if (d.isDirectory() && existsSync(file)) out.push({ name: d.name, content: readFileSync(file, "utf8") });
      }
    }
    const root = join(pluginDir, "SKILL.md");
    if (out.length === 0 && existsSync(root)) {
      out.push({ name: pluginDir.split(/[\\/]/).filter(Boolean).pop() ?? "skill", content: readFileSync(root, "utf8") });
    }
  } catch {
    // unreadable folder: no registry identity, recorded as UNSCANNED
  }
  return out;
}

/** One line describing an UNSCANNED decision, or null for VERIFIED / private skills. */
export function tierNote(name: string, d: RegistryTierDecision): string | null {
  if (d.tier === "VERIFIED" || d.reason === "private" || d.reason === "no_identity") return null;
  if (d.reason === "unreachable") {
    return `verified-skill.com could not be reached, so ${name} is recorded as UNSCANNED.`;
  }
  if (d.reason === "not_published") {
    return `${name} is not published on verified-skill.com; recorded as UNSCANNED.`;
  }
  if (d.reason === "bundle_unverified") {
    const why = d.uncheckedFiles
      ? `${d.uncheckedFiles} installed file(s) outside the skill folders have no registry hash`
      : d.bundleCheck === "no_registry_hash"
        ? "that version has no bundle hash on verified-skill.com"
        : "the installed folder could not be compared with the approved bundle";
    return `${name}: SKILL.md matches verified-skill.com version ${d.matchedVersion}, but ${why}; only the local scan checked the other files. Recorded as UNSCANNED.`;
  }
  if (d.reason === "not_settled") {
    return (
      `${name}: the skill folder matches verified-skill.com version ${d.matchedVersion}, but the install was forced or its ` +
      "security answer was not clean; recorded as UNSCANNED."
    );
  }
  if (d.reason === "bundle_differs") {
    return (
      `${name}: SKILL.md matches verified-skill.com version ${d.matchedVersion}, but the skill folder differs from ` +
      "every approved bundle; recorded as UNSCANNED."
    );
  }
  return (
    `${name} does not match a published version` +
    (d.latestVersion ? ` (latest on verified-skill.com: ${d.latestVersion})` : "") +
    "; recorded as UNSCANNED."
  );
}

export function printTierDecision(name: string, d: RegistryTierDecision): void {
  if (d.tier === "VERIFIED") {
    console.log(dim(`  Skill folder matches the approved bundle of verified-skill.com version ${d.matchedVersion}: VERIFIED`));
    return;
  }
  const note = tierNote(name, d);
  if (note) console.log(yellow(`  ${note}`));
}

const TREE_VERDICT_TIERS: ReadonlySet<string> = new Set(["VERIFIED", "CERTIFIED"]);

/**
 * 1996: the lock tier for content written with no verdict for its exact Git
 * tree (inline registry content, plugin and local sources): never VERIFIED
 * or CERTIFIED, whatever the registry lists for the name.
 */
export function tierWithoutTreeVerdict(tier: string | null | undefined): string {
  return !tier || TREE_VERDICT_TIERS.has(tier.toUpperCase()) ? "UNSCANNED" : tier;
}

/**
 * 1996: the lock tier after a metadata-only bump (same content): a
 * name-level registry tier may lower the recorded tier, never raise it to
 * VERIFIED or CERTIFIED.
 */
export function tierAfterMetadataBump(entryTier: string, registryTier: string | null | undefined): string {
  return registryTier && !TREE_VERDICT_TIERS.has(registryTier.toUpperCase()) ? registryTier : entryTier;
}
