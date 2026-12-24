// ---------------------------------------------------------------------------
// Blocklist module — malicious skills registry client with local cache
// ---------------------------------------------------------------------------

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import type { BlocklistEntry, BlocklistCache, BlocklistChecked, InstallSafetyResult } from "./types.js";
import { isKnownPrivateRepo } from "../lib/repo-visibility.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const CACHE_DIR = join(homedir(), ".vskill");
const CACHE_FILE = join(CACHE_DIR, "blocklist.json");
const STALE_THRESHOLD_MS = 60 * 60 * 1000; // 1 hour
const SYNC_TIMEOUT_MS = 30_000; // the whole list, about 5 MB
const DEFAULT_API_URL = "https://verified-skill.com";

function getApiBaseUrl(): string {
  return process.env.VSKILL_API_URL || DEFAULT_API_URL;
}

// ---------------------------------------------------------------------------
// Cache operations
// ---------------------------------------------------------------------------

/**
 * Read the cached blocklist from disk.
 * Returns null if the cache file does not exist, is corrupted or holds no list.
 */
export function getCachedBlocklist(): BlocklistCache | null {
  if (!existsSync(CACHE_FILE)) return null;

  try {
    const raw = readFileSync(CACHE_FILE, "utf-8");
    const cache = JSON.parse(raw) as BlocklistCache | null;
    return Array.isArray(cache?.entries) ? cache : null;
  } catch {
    return null;
  }
}

/**
 * Check whether the cached blocklist is older than the stale threshold (1 hour).
 */
export function isBlocklistStale(cache: BlocklistCache): boolean {
  const fetchedAt = new Date(cache.fetchedAt).getTime();
  if (isNaN(fetchedAt)) return true;
  return Date.now() - fetchedAt > STALE_THRESHOLD_MS;
}

// ---------------------------------------------------------------------------
// API operations
// ---------------------------------------------------------------------------

/**
 * Fetch the full blocklist from the API and write it to the local cache.
 * Throws when the API does not answer in time or answers without a list; the
 * cached copy is then left as it is.
 */
export async function syncBlocklist(): Promise<BlocklistCache> {
  const url = `${getApiBaseUrl()}/api/v1/blocklist`;

  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`Blocklist API error: ${res.status}`);
  }

  const data = await res.json() as {
    entries: BlocklistEntry[];
    count: number;
    lastUpdated: string;
  } | null;
  if (!data || !Array.isArray(data.entries)) {
    throw new Error("Blocklist API error: the answer holds no list");
  }

  const etag = res.headers.get("etag") || undefined;

  const cache: BlocklistCache = {
    entries: data.entries,
    count: data.count,
    lastUpdated: data.lastUpdated,
    fetchedAt: new Date().toISOString(),
    etag,
  };

  try {
    // Ensure cache directory exists
    if (!existsSync(CACHE_DIR)) {
      mkdirSync(CACHE_DIR, { recursive: true });
    }
    writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), "utf-8");
  } catch {
    // A read-only home directory: the list just fetched still answers this run.
  }

  return cache;
}

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

// The same scope rules as verified-skill.com (lib/blocklist-scope.ts there):
//   - a repository or owner block (sourceRegistry "repo-block" /
//     "owner-block") applies to every skill of that repository or owner;
//   - an entry with a sourceUrl applies only to that repository, and only to
//     the skill with that bare or owner/repo/skill name;
//   - an entry without a sourceUrl applies to that exact name only.
// A content-hash match applies wherever the content comes from.

const REPO_BLOCK_REGISTRY = "repo-block";
const OWNER_BLOCK_REGISTRY = "owner-block";
const SEGMENT_RE = /^[a-z0-9_.-]+$/;

function cleanSegment(s: string | undefined): string | null {
  if (!s) return null;
  const v = s.toLowerCase().replace(/\.git$/, "");
  return v && v !== "." && v !== ".." && SEGMENT_RE.test(v) ? v : null;
}

/** "owner/repo" in lower case for a GitHub URL or an "owner/repo" string; null otherwise. */
export function blocklistRepoKey(value: string | null | undefined): string | null {
  if (!value) return null;
  let v = value.trim();
  if (!v) return null;
  const url = v.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/(.*)$/i);
  if (url) v = url[1];
  else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return null;
  const parts = v.split(/[/?#]/).filter((p) => p.length > 0);
  if (parts.length < 2) return null;
  if (!url && parts.length !== 2) return null;
  const owner = cleanSegment(parts[0]);
  const repo = cleanSegment(parts[1]);
  return owner && repo ? `${owner}/${repo}` : null;
}

function ownerOf(value: string | null | undefined): string | null {
  if (!value) return null;
  let v = value.trim();
  const url = v.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/(.*)$/i);
  if (url) v = url[1];
  else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return null;
  return cleanSegment(v.split(/[/?#]/).filter((p) => p.length > 0)[0]);
}

function scopeOf(entry: BlocklistEntry): { kind: "repo" | "owner"; key: string } | null {
  if (entry.sourceRegistry === REPO_BLOCK_REGISTRY) {
    const key = entry.skillName.startsWith("repo:")
      ? blocklistRepoKey(entry.skillName.slice("repo:".length))
      : blocklistRepoKey(entry.sourceUrl);
    return key ? { kind: "repo", key } : null;
  }
  if (entry.sourceRegistry === OWNER_BLOCK_REGISTRY) {
    const key = entry.skillName.startsWith("owner:") ? ownerOf(entry.skillName.slice("owner:".length)) : ownerOf(entry.sourceUrl);
    return key ? { kind: "owner", key } : null;
  }
  return null;
}

/**
 * Whether `entry` applies to `skillName` from `repoUrl`. Without `repoUrl`
 * an "owner/repo/skill" name names its repository; a bare name with no
 * repository matches only name-wide entries.
 */
export function blocklistEntryApplies(entry: BlocklistEntry, skillName: string, repoUrl?: string): boolean {
  const parts = skillName.split("/");
  const repo = blocklistRepoKey(repoUrl) ?? (parts.length === 3 ? blocklistRepoKey(`${parts[0]}/${parts[1]}`) : null);
  const bare = parts.length === 3 ? parts[2] : skillName;
  const scope = scopeOf(entry);
  if (scope) {
    if (!repo) return false;
    return scope.kind === "repo" ? repo === scope.key : repo.split("/")[0] === scope.key;
  }
  if (entry.sourceRegistry === REPO_BLOCK_REGISTRY || entry.sourceRegistry === OWNER_BLOCK_REGISTRY) return false;
  // The exact name given, or this repository's owner/repo/skill name.
  const sameName = (name: string): boolean =>
    name === skillName || (repo !== null && name.toLowerCase() === `${repo}/${bare.toLowerCase()}`);
  if (!entry.sourceUrl) return sameName(entry.skillName);
  const entryRepo = blocklistRepoKey(entry.sourceUrl);
  if (!entryRepo || entryRepo !== repo) return false;
  return sameName(entry.skillName) || entry.skillName === bare;
}

/**
 * Repository-scoped entries for a bare skill name in the local cache (no
 * network): where a name is blocked when no repository was given.
 */
export function repoScopedEntriesNamed(skillName: string): BlocklistEntry[] {
  const cache = getCachedBlocklist();
  if (!cache) return [];
  return cache.entries.filter(
    (e) => !!e.sourceUrl && e.sourceRegistry !== REPO_BLOCK_REGISTRY && e.sourceRegistry !== OWNER_BLOCK_REGISTRY && e.skillName === skillName,
  );
}

/**
 * Find a matching entry in the blocklist: one that applies to this skill
 * from this repository, or one with the same content hash.
 */
function findEntry(
  entries: BlocklistEntry[],
  skillName: string,
  contentHash?: string,
  repoUrl?: string,
): BlocklistEntry | null {
  for (const entry of entries) {
    if (blocklistEntryApplies(entry, skillName, repoUrl)) return entry;
    if (contentHash && entry.contentHash && entry.contentHash === contentHash) {
      return entry;
    }
  }
  return null;
}

/**
 * Check whether a skill is on the blocklist.
 *
 * 1. Check local cache first.
 * 2. If cache is stale, attempt to refresh from the API.
 * 3. If the API is unreachable, fall back to the stale cache.
 * 4. Returns the matching BlocklistEntry or null if not blocked.
 *
 * `repoUrl` scopes the match: a repository-scoped entry affects only its
 * own repository, and without `repoUrl` only name-wide entries match.
 */
export async function checkBlocklist(
  skillName: string,
  contentHash?: string,
  repoUrl?: string,
): Promise<BlocklistEntry | null> {
  return (await lookUpBlocklist(skillName, contentHash, repoUrl)).entry;
}

/** checkBlocklist, saying also where the answer came from ("none": there was no list to look in). */
async function lookUpBlocklist(
  skillName: string,
  contentHash?: string,
  repoUrl?: string,
): Promise<{ entry: BlocklistEntry | null; checked: BlocklistChecked; staleCacheFrom?: string }> {
  const cache = getCachedBlocklist();

  if (cache && !isBlocklistStale(cache)) {
    return { entry: findEntry(cache.entries, skillName, contentHash, repoUrl), checked: "cache" };
  }

  // Cache is stale or missing — try to refresh
  let fresh: BlocklistCache;
  try {
    fresh = await syncBlocklist();
  } catch {
    // API unreachable — fall back to stale cache if available
    if (!cache) return { entry: null, checked: "none" };
    return {
      entry: findEntry(cache.entries, skillName, contentHash, repoUrl),
      checked: "cache",
      staleCacheFrom: String(cache.fetchedAt),
    };
  }

  return { entry: findEntry(fresh.entries, skillName, contentHash, repoUrl), checked: "live" };
}

/**
 * Install safety from the local blocklist cache only. The skill name never
 * leaves the machine (a stale cache is refreshed with the anonymous full
 * `GET /api/v1/blocklist`). Used for skills from private or unconfirmed
 * sources; `repoUrl` scopes the match the way the platform does.
 */
export async function checkLocalInstallSafety(
  skillName: string,
  contentHash?: string,
  repoUrl?: string,
): Promise<InstallSafetyResult> {
  const { entry, ...how } = await lookUpBlocklist(skillName, contentHash, repoUrl);
  return { blocked: !!entry, entry: entry ?? undefined, rejected: false, ...how };
}

/**
 * Check install safety via the platform API (blocklist + rejection status).
 *
 * Makes a single HTTP call to GET /api/v1/blocklist/check?name=X.
 * Falls back to local checkBlocklist() when the API is unreachable
 * (graceful degradation: rejected=false).
 *
 * When repoUrl is provided and the API returns a rejection from a different
 * repo, the rejection is ignored (name-only matching can produce false
 * positives across unrelated repos).
 *
 * A repo already seen as private is never sent to the platform: the check
 * uses the local blocklist cache only, so neither the skill name nor the
 * repo URL leaves the machine. Callers resolve visibility first (see
 * checkRepoInstallSafety in entry-safety.ts).
 */
export async function checkInstallSafety(
  skillName: string,
  contentHash?: string,
  repoUrl?: string,
): Promise<InstallSafetyResult> {
  if (repoUrl && isKnownPrivateRepo(repoUrl)) {
    return checkLocalInstallSafety(skillName, contentHash, repoUrl);
  }
  try {
    let url = `${getApiBaseUrl()}/api/v1/blocklist/check?name=${encodeURIComponent(skillName)}`;
    if (repoUrl) {
      url += `&repoUrl=${encodeURIComponent(repoUrl)}`;
    }
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) {
      // API error — fall back to local blocklist check
      return checkLocalInstallSafety(skillName, contentHash, repoUrl);
    }

    const answer = (await res.json()) as Omit<InstallSafetyResult, "checked"> | null;
    // An answer that does not say whether the skill is blocked is no answer.
    if (typeof answer?.blocked !== "boolean") {
      return checkLocalInstallSafety(skillName, contentHash, repoUrl);
    }
    const data: InstallSafetyResult = { ...answer, checked: "live" };

    // Ignore rejections from a different repo (API matches by name only,
    // so a rejection of "skills" from repo A should not block repo B).
    if (data.rejected && repoUrl && data.rejection?.repoUrl) {
      const normalise = (u: string) => u.replace(/\/+$/, "").toLowerCase();
      if (normalise(data.rejection.repoUrl) !== normalise(repoUrl)) {
        data.rejected = false;
        data.rejection = undefined;
      }
    }

    return data;
  } catch {
    // Network error — fall back to local blocklist check
    return checkLocalInstallSafety(skillName, contentHash, repoUrl);
  }
}
