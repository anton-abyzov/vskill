// ---------------------------------------------------------------------------
// Source-aware skill fetcher for vskill update command.
// Routes fetch to the correct origin based on ParsedSource type.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { getDefaultBranch } from "../discovery/github-tree.js";
import { getPluginSource, getPluginVersion } from "../marketplace/index.js";
import { getSkill } from "../api/client.js";
import { findCoreSkillsDir, listCoreSkills } from "../core-skills/sync.js";
import type { ParsedSource } from "../resolvers/source-resolver.js";
import type { SkillLockEntry } from "../lockfile/types.js";
import { extractFrontmatterVersion } from "../utils/version.js";
import { githubFetch } from "../lib/github-fetch.js";
import { bundleTreeHash, fetchGitHubSkillBundle, treeHashGap as treeHashGapOf } from "../discovery/github-skill-bundle.js";
import { fetchOrAbsent, GitHubReadError, readTextOrAbsent } from "../lib/github-read.js";
import { strictText } from "../shared/strict-text.js";
import { computeBundleSha } from "../lockfile/bundle-hash.js";

export interface FetchResult {
  /** Skill content. For plugin-dir sources: combined content of all skills. */
  content: string;
  version: string;
  /**
   * Installed-skill identity sha. Single-skill sources MUST hash the SKILL.md
   * content string — the same identity `vskill add` writes to the lockfile —
   * or unchanged skills phantom-update. Multi-file plugin/local sources hash
   * the files map.
   */
  sha: string;
  tier: string;
  /** Path-to-content map of all files in this skill. */
  files?: Record<string, string>;
  /**
   * 0932: the commit the GitHub branch pointed at when it was read, so
   * `update` can refresh the lock's `sourceCommitSha`. Absent when GitHub
   * could not say (rate limit, network) or for non-GitHub sources.
   */
  sourceCommitSha?: string;
  /** Repo-relative path of the SKILL.md that was read (GitHub sources). */
  skillMdPath?: string;
  /**
   * Set when a pin commit was asked for: true when SKILL.md was read at it,
   * false when that commit has no SKILL.md at the path and the branch was read.
   */
  pinned?: boolean;
}

/** Options for a GitHub fetch. */
export interface SourceFetchOptions {
  /**
   * Full commit sha to read instead of the branch: the approved version's
   * commit (see commands/install-trust.ts resolveEntryPin). When SKILL.md is
   * not at that commit, the branch is read and `pinned` is false.
   */
  pinCommit?: string;
}

/** The whole skill folder an update would install, for the bundle hash and scan. */
export interface FetchedBundle {
  /** Every file except SKILL.md, keyed by path relative to the skill folder. */
  files: Record<string, string | Uint8Array>;
  executables: string[];
  /** Sorted relative paths, SKILL.md included. */
  fileList: string[];
  /** computeBundleSha over SKILL.md (as fetched) plus `files`; the hash install records. */
  bundleSha: string;
  /** Set when only part of the folder could be read; the hash then says nothing. */
  degraded?: string;
  /** `git-tree:<sha>` of the folder when it can be compared with the registry (see bundleTreeHash). */
  treeHash?: string;
  /** Why there is no treeHash (github-skill-bundle.ts treeHashGap). */
  treeHashGap?: string;
}

// githubFetch carries the same token resolution as install (VSKILL_GITHUB_TOKEN,
// `vskill auth login`, GITHUB_TOKEN/GH_TOKEN, `gh auth token`) and serves
// private-repo files through the Contents API, so update works wherever
// install did. Reads go through lib/github-read.ts: null is HTTP 404 only.

const headCommitCache = new Map<string, Promise<string | null>>();

/** @internal Reset cache — for testing only */
export function _resetHeadCommitCache(): void {
  headCommitCache.clear();
}

/**
 * 0932: the commit sha a branch points at, via one cheap REST call
 * (`Accept: application/vnd.github.sha` returns the bare sha), cached per
 * repo and branch so updating many skills from one repo costs one call. A
 * full sha is returned as-is. Null when GitHub cannot say.
 */
export function resolveHeadCommit(owner: string, repo: string, ref: string): Promise<string | null> {
  if (/^[0-9a-f]{40}$/i.test(ref)) return Promise.resolve(ref.toLowerCase());
  const key = `${owner}/${repo}@${ref}`.toLowerCase();
  const cached = headCommitCache.get(key);
  if (cached) return cached;
  const pending = (async () => {
    try {
      const res = await githubFetch(
        `https://api.github.com/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`,
        { headers: { Accept: "application/vnd.github.sha" } },
      );
      if (!res?.ok) return null;
      const body = (await res.text()).trim();
      if (/^[0-9a-f]{40}$/i.test(body)) return body.toLowerCase();
      // A JSON body (some proxies ignore the sha media type).
      const sha = (JSON.parse(body) as { sha?: unknown }).sha;
      return typeof sha === "string" && /^[0-9a-f]{40}$/i.test(sha) ? sha.toLowerCase() : null;
    } catch {
      return null;
    }
  })();
  headCommitCache.set(key, pending);
  return pending;
}

export function normalizeContent(content: string): string {
  return content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
}

export function computeSha(content: string): string;
export function computeSha(files: Record<string, string>): string;
export function computeSha(input: string | Record<string, string>): string {
  const h = createHash("sha256");
  if (typeof input === "string") {
    h.update(normalizeContent(input));
  } else {
    const sorted = Object.keys(input).sort();
    for (const path of sorted) {
      h.update(`${path}\0${normalizeContent(input[path])}\n`);
    }
  }
  return h.digest("hex");
}

// ---------------------------------------------------------------------------
// Registry: delegate to getSkill()
// ---------------------------------------------------------------------------
async function fetchRegistry(skillName: string, entry: SkillLockEntry): Promise<FetchResult | null> {
  try {
    const remote = await getSkill(skillName);
    if (!remote.content) return null;
    const files: Record<string, string> = { "SKILL.md": remote.content };
    // String mode — must match the install-time lockfile sha (see FetchResult.sha).
    const sha = computeSha(remote.content);
    return {
      content: remote.content,
      version: remote.version || entry.version,
      sha,
      tier: remote.tier || entry.tier,
      files,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// GitHub flat: fetch SKILL.md from raw.githubusercontent.com
// ---------------------------------------------------------------------------
async function fetchGitHubFlat(
  owner: string,
  repo: string,
  skillName: string,
  entry: SkillLockEntry,
  opts: { resolveCommit?: boolean } & SourceFetchOptions = {},
): Promise<FetchResult | null> {
  // Honor the lockfile-recorded path first when present. Installs that record
  // a non-conventional path (e.g. `plugins/skills/skills/<name>/SKILL.md`)
  // would otherwise 404 on both fallback paths and the update would silently
  // claim "could not fetch update from any source".
  // 1996: the next path is tried only when GitHub says the file is not there
  // (404); any other failure throws, so another skill never takes its place.
  const candidates = [entry.sourceSkillPath, `skills/${skillName}/SKILL.md`, "SKILL.md"].filter((c): c is string => !!c);
  const readAt = async (ref: string): Promise<{ content: string; skillMdPath: string } | null> => {
    for (const candidate of candidates) {
      const content = await readTextOrAbsent(`https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${candidate}`, candidate);
      if (content === "") throw new GitHubReadError(`Could not read ${candidate}: it is empty.`);
      if (content !== null) return { content, skillMdPath: candidate };
    }
    return null;
  };

  const pin = opts.pinCommit && /^[0-9a-f]{40}$/i.test(opts.pinCommit) ? opts.pinCommit.toLowerCase() : null;
  if (pin) {
    const atPin = await readAt(pin);
    if (atPin) {
      return {
        content: atPin.content,
        version: extractFrontmatterVersion(atPin.content) || entry.version,
        sha: computeSha(atPin.content),
        tier: entry.tier,
        files: { "SKILL.md": atPin.content },
        sourceCommitSha: pin,
        skillMdPath: atPin.skillMdPath,
        pinned: true,
      };
    }
  }

  const branch = entry.sourceBranch || await getDefaultBranch(owner, repo);
  const read = await readAt(branch);
  if (!read) return null;
  const { content, skillMdPath } = read;

  const files: Record<string, string> = { "SKILL.md": content };
  const sourceCommitSha = opts.resolveCommit === false ? null : await resolveHeadCommit(owner, repo, branch);
  return {
    content,
    version: extractFrontmatterVersion(content) || entry.version,
    // String mode — must match the install-time lockfile sha (see FetchResult.sha).
    sha: computeSha(content),
    tier: entry.tier,
    files,
    ...(sourceCommitSha ? { sourceCommitSha } : {}),
    ...(skillMdPath ? { skillMdPath } : {}),
    ...(pin ? { pinned: false } : {}),
  };
}

/**
 * The whole folder of a single-skill GitHub entry, read at the commit the
 * fetch resolved (or its branch), so `update` and `outdated` can compare the
 * bundle hash and rescan every file. Null for other sources; an object with
 * `degraded` when the folder could only be read in part; throws when a file
 * could not be downloaded.
 */
export async function fetchGitHubSourceBundle(
  parsed: ParsedSource,
  entry: SkillLockEntry,
  fetched: Pick<FetchResult, "content" | "skillMdPath" | "sourceCommitSha">,
): Promise<FetchedBundle | null> {
  if (parsed.type !== "github" || !fetched.skillMdPath) return null;
  const ref = fetched.sourceCommitSha || entry.sourceBranch || (await getDefaultBranch(parsed.owner, parsed.repo));
  const bundle = await fetchGitHubSkillBundle({
    owner: parsed.owner,
    repo: parsed.repo,
    ref,
    skillMdPath: fetched.skillMdPath,
  });
  const treeHash = bundleTreeHash(bundle, fetched.content);
  const treeHashGap = treeHash ? null : treeHashGapOf(bundle, fetched.content);
  return {
    files: bundle.files,
    executables: bundle.executables,
    fileList: bundle.fileList,
    bundleSha: computeBundleSha({ "SKILL.md": fetched.content, ...bundle.files }),
    ...(bundle.degraded ? { degraded: bundle.degraded } : {}),
    ...(treeHash ? { treeHash } : {}),
    ...(treeHashGap ? { treeHashGap } : {}),
  };
}

// ---------------------------------------------------------------------------
// GitHub plugin / marketplace: re-fetch via marketplace.json + Trees API
// ---------------------------------------------------------------------------
async function fetchPlugin(
  owner: string,
  repo: string,
  pluginName: string,
  entry: SkillLockEntry,
): Promise<FetchResult | null> {
  const branch = entry.sourceBranch || await getDefaultBranch(owner, repo);
  const base = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}`;
  const apiBase = `https://api.github.com/repos/${owner}/${repo}`;

  // 1. Fetch marketplace.json
  const manifestContent = await readTextOrAbsent(`${base}/.claude-plugin/marketplace.json`, ".claude-plugin/marketplace.json");
  if (!manifestContent) return null;

  // 2. Resolve plugin source path (e.g. "./plugins/frontend")
  const pluginSourcePath = getPluginSource(pluginName, manifestContent);
  const version = getPluginVersion(pluginName, manifestContent) ?? entry.version;
  if (!pluginSourcePath) return null;

  // Normalise: "./plugins/frontend" → "plugins/frontend"; "./" → "" (repo root)
  const normalizedPath = pluginSourcePath
    .replace(/^\.\/?/, "")
    .replace(/\/+$/, "");

  // 3. Discover all skills under the plugin via Trees API
  const treeRes = await fetchOrAbsent(
    `${apiBase}/git/trees/${branch}?recursive=1`,
    `the file listing of ${owner}/${repo}`,
    { headers: { Accept: "application/vnd.github.v3+json" } },
  );
  if (!treeRes) return null;
  const listing = (await treeRes.json()) as { tree?: unknown; truncated?: unknown };
  if (listing?.truncated === true) throw new GitHubReadError(`Could not read the file listing of ${owner}/${repo}: GitHub truncated it.`);
  const tree = Array.isArray(listing?.tree) ? (listing.tree as Array<{ path: string; type: string }>) : [];

  // 4. Collect paths matching plugins/{name}/skills/*/SKILL.md
  const prefix = normalizedPath
    ? `${normalizedPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`
    : "";
  const skillPattern = new RegExp(`^${prefix}skills/([^/]+)/SKILL\\.md$`);
  const skillPaths = tree
    .filter((e) => e.type === "blob" && skillPattern.test(e.path))
    .map((e) => e.path);

  if (skillPaths.length === 0) return null;

  // 5. Fetch all skill files in parallel
  const fetched = await Promise.all(
    skillPaths.map(async (path) => {
      const content = await readTextOrAbsent(`${base}/${path}`, path);
      return { path, content };
    }),
  );

  const successful = fetched.filter((f) => f.content !== null) as Array<{ path: string; content: string }>;
  if (successful.length === 0) return null;

  // 6. Build files map and combine content (sorted by path for deterministic SHA)
  successful.sort((a, b) => a.path.localeCompare(b.path));
  const files: Record<string, string> = {};
  for (const f of successful) {
    files[f.path] = f.content;
  }
  const combined = successful.map((f) => f.content).join("\n");
  const sourceCommitSha = await resolveHeadCommit(owner, repo, branch);

  return {
    content: combined,
    version,
    sha: computeSha(files),
    tier: entry.tier,
    files,
    ...(sourceCommitSha ? { sourceCommitSha } : {}),
  };
}

// ---------------------------------------------------------------------------
// Local: fetch from specweave plugin cache
// ---------------------------------------------------------------------------
function fetchLocal(skillName: string, entry: SkillLockEntry): FetchResult | null {
  const coreDir = findCoreSkillsDir();
  if (!coreDir) return null;

  // The lockfile skill name (e.g. "sw") is a plugin-level entry.
  // Find all individual skills under the plugin's skills directory.
  const skillNames = listCoreSkills(coreDir);
  if (skillNames.length === 0) return null;

  const files: Record<string, string> = {};
  for (const name of skillNames) {
    const skillDir = join(coreDir, name);
    const skillMdPath = join(skillDir, "SKILL.md");
    if (!existsSync(skillMdPath)) continue;

    files[`${name}/SKILL.md`] = strictText(readFileSync(skillMdPath), skillMdPath);

    // Include agents/*.md if present
    const agentsDir = join(skillDir, "agents");
    if (existsSync(agentsDir) && statSync(agentsDir).isDirectory()) {
      for (const file of readdirSync(agentsDir)) {
        if (file.endsWith(".md")) {
          files[`${name}/agents/${file}`] = strictText(readFileSync(join(agentsDir, file)), file);
        }
      }
    }
  }

  if (Object.keys(files).length === 0) return null;

  const sha = computeSha(files);
  const combined = Object.values(files).join("\n");

  return {
    content: combined,
    version: entry.version,
    sha,
    tier: entry.tier,
    files,
  };
}

/**
 * 0932: the SKILL.md a single-skill GitHub entry would update to, read from
 * raw.githubusercontent.com only (no REST call), for `vskill outdated`.
 * Null for other source types or when the file cannot be read.
 */
export async function fetchGitHubSourceSkill(
  parsed: ParsedSource,
  skillName: string,
  entry: SkillLockEntry,
  opts: SourceFetchOptions = {},
): Promise<FetchResult | null> {
  if (parsed.type !== "github") return null;
  return fetchGitHubFlat(parsed.owner, parsed.repo, skillName, entry, { resolveCommit: false, ...opts });
}

// ---------------------------------------------------------------------------
// Main dispatch
// ---------------------------------------------------------------------------
export async function fetchFromSource(
  parsed: ParsedSource,
  skillName: string,
  entry: SkillLockEntry,
  opts: SourceFetchOptions = {},
): Promise<FetchResult | null> {
  switch (parsed.type) {
    case "registry":
      return fetchRegistry(parsed.skillName, entry);

    case "github":
      return fetchGitHubFlat(parsed.owner, parsed.repo, skillName, entry, opts);

    case "github-plugin":
      return fetchPlugin(parsed.owner, parsed.repo, parsed.pluginName, entry);

    case "marketplace":
      return fetchPlugin(parsed.owner, parsed.repo, parsed.pluginName, entry);

    case "local":
      return fetchLocal(skillName, entry);

    case "unknown":
      return null;
  }
}
