// ---------------------------------------------------------------------------
// 0894: fetch a GitHub skill's COMPLETE folder tree.
//
// Installs used to fetch SKILL.md plus the top level of five fixed folders,
// text extensions only, capped at 100 files, and dropped everything else
// silently (nested dirs, sub-agents/, NOTICE.md, fonts, audio). A skill whose
// SKILL.md says "run scripts/lib/x.mjs" and installs without it is broken.
//
// This lists the skill folder with ONE git-trees call (`<sha>:<dir>`,
// recursive), downloads every blob as bytes (Git LFS objects from the media
// host), keeps text as exact UTF-8 strings and binaries as raw bytes, and
// reports executable bits from the tree mode.
//
// A listing GitHub refuses (rate limit, outage, network) is a hard error, like
// a failed download. When the listing is truncated or the folder breaks a
// size limit, it degrades to the pre-0894 shape — SKILL.md plus the
// standard folders, capped — and says so in `degraded`. A download that fails
// mid-bundle is a hard error: an install never proceeds half-copied.
//
// The same listing carries the folder's Git tree SHA and each file's blob id.
// Every download is checked against its blob id; `treeSha` is reported only
// when the files were read at a commit and every installed file matched a
// blob id listed at that commit. It is the tree the platform hashes (its
// bundle hash): the skill folder, or the commit's root tree for a skill at
// the repository root. A degraded install (over a limit, or a truncated
// listing) still reports the folder's tree, read from the Git trees API, not
// from file contents: the installed files are then a subset of that tree.
// When no tree SHA can be given, `treeShaGap` says why (see treeHashGap).
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { githubFetch } from "../lib/github-fetch.js";
import { gitBlobSha, isFullSha, toGitTreeHash } from "../lib/git-object-hash.js";
import { fetchOrAbsent, GitHubReadError } from "../lib/github-read.js";
import { decodeStrictUtf8 } from "../shared/strict-text.js";

export type SkillBundleContent = string | Uint8Array;

export interface SkillBundleLimits {
  /** Most files a skill may carry (SKILL.md included). */
  maxFiles: number;
  /** Largest single file, in bytes. */
  maxFileBytes: number;
  /** Largest whole skill, in bytes. */
  maxTotalBytes: number;
}

export const DEFAULT_SKILL_BUNDLE_LIMITS: SkillBundleLimits = {
  maxFiles: 1000,
  maxFileBytes: 25 * 1024 * 1024,
  maxTotalBytes: 100 * 1024 * 1024,
};

/** Folders the degraded (pre-0894) install fetches for a skill in a subfolder. */
export const STANDARD_BUNDLE_DIRS = ["agents", "references", "scripts", "assets", "tests"] as const;

/**
 * Folders fetched for a skill whose SKILL.md sits at the repo root. There the
 * "skill folder" is the whole repository, so only the skill-authoring
 * convention folders travel with it (recursively) — not the repo's tests/.
 */
export const ROOT_SKILL_BUNDLE_DIRS = ["agents", "references", "scripts", "assets"] as const;

/** Caps of the degraded install (the pre-0894 behaviour). */
const DEGRADED_MAX_FILES = 100;
const DEGRADED_MAX_FILE_BYTES = 512 * 1024;

export interface GitHubSkillBundle {
  /** Every file except the top-level SKILL.md, keyed by path relative to the skill folder. */
  files: Record<string, SkillBundleContent>;
  /** Relative paths whose git mode is 100755. */
  executables: string[];
  /** Sorted relative paths of everything installed, SKILL.md included. */
  fileList: string[];
  /** Entries that cannot be installed as files (symlinks, submodules). */
  skipped: Array<{ path: string; reason: string }>;
  /** Bytes downloaded (SKILL.md excluded). */
  totalBytes: number;
  /**
   * Set when the complete folder could not be listed or broke a limit, and
   * only SKILL.md plus the standard folders (capped) were fetched.
   */
  degraded?: string;
  /**
   * Git tree SHA the platform's bundle hash names, when `ref` was a commit
   * SHA and every downloaded file matched a blob id listed at that commit:
   * the skill folder's tree, or the commit's root tree for a skill at the
   * repository root (whose installed files are then a subset of it, as for a
   * degraded bundle). Absent for a branch ref or when a file did not match.
   */
  treeSha?: string;
  /** Blob id of the folder's SKILL.md in that listing. */
  skillMdBlobSha?: string;
  /** Why `treeSha` is absent, for the unverified message. */
  treeShaGap?: string;
}

/** Hard failure: never install. */
export class SkillBundleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillBundleError";
  }
}

/** The complete folder is unavailable (listing or limits): degrade instead. */
class SkillBundleDegrade extends Error {}

export interface FetchSkillBundleArgs {
  owner: string;
  repo: string;
  /** Commit SHA (preferred) or branch the files are read from. */
  ref: string;
  /** Repo-relative path of the skill's SKILL.md. */
  skillMdPath: string;
  limits?: Partial<SkillBundleLimits>;
  /** Parallel downloads. */
  concurrency?: number;
  /** Injected for tests; defaults to the shared authenticated GitHub fetch. */
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
}

interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  size?: number;
  /** Git object id (blob id for files). */
  sha?: string;
}

interface TreeListing {
  entries: TreeEntry[];
  /** Tree SHA of the listed folder. */
  sha?: string;
}

type FetchImpl = NonNullable<FetchSkillBundleArgs["fetchImpl"]>;

/** Files that are never part of a skill even when committed by accident. */
const JUNK_FILES = new Set([".DS_Store", "Thumbs.db"]);

const LFS_HEADER = "version https://git-lfs.github.com/spec/v1";

function encodePath(path: string): string {
  return path.split("/").map((s) => encodeURIComponent(s)).join("/");
}

/**
 * List one folder of the repo recursively. Returns null when the folder does
 * not exist at that ref (HTTP 404). Paths come back relative to `dir`. Any
 * other failure throws GitHubReadError: it does not mean the folder is empty.
 */
async function listTree(
  fetchImpl: FetchImpl,
  owner: string,
  repo: string,
  ref: string,
  dir: string,
  recursive = true,
): Promise<TreeListing | null> {
  const treeish = encodeURIComponent(dir ? `${ref}:${dir}` : ref);
  const url = `https://api.github.com/repos/${owner}/${repo}/git/trees/${treeish}${recursive ? "?recursive=1" : ""}`;
  const what = `the file listing of ${dir || `${owner}/${repo}`}`;
  let res: Response | null;
  try {
    res = await fetchOrAbsent(url, what, { headers: { Accept: "application/vnd.github+json" } }, fetchImpl);
  } catch (err) {
    // The trees API can answer 422 for a folder the ref does not have. The
    // Contents API settles it: 404 is absent, anything else is a failure.
    if (!dir || !(err instanceof GitHubReadError) || err.status !== 422) throw err;
    if ((await fetchOrAbsent(contentsUrl(owner, repo, dir, ref), what, undefined, fetchImpl)) === null) return null;
    throw err;
  }
  if (!res) return null;
  const data = (await res.json()) as { sha?: unknown; tree?: TreeEntry[]; truncated?: boolean };
  if (!Array.isArray(data.tree)) {
    throw new SkillBundleDegrade(`GitHub returned no file listing for ${dir || "the skill folder"}`);
  }
  if (data.truncated) {
    throw new SkillBundleDegrade(`GitHub truncated the file listing for ${dir || "the skill folder"}`);
  }
  return { entries: data.tree, sha: typeof data.sha === "string" ? data.sha : undefined };
}

function contentsUrl(owner: string, repo: string, path: string, ref: string): string {
  return `https://api.github.com/repos/${owner}/${repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`;
}

/** Pre-0894 listing: the top level of each standard folder via the Contents API. A folder that is not there (404) adds nothing. */
async function listStandardFoldersViaContents(
  fetchImpl: FetchImpl,
  owner: string,
  repo: string,
  ref: string,
  skillDir: string,
  dirs: readonly string[],
): Promise<TreeEntry[]> {
  const out: TreeEntry[] = [];
  for (const dir of dirs) {
    const path = skillDir ? `${skillDir}/${dir}` : dir;
    const res = await fetchOrAbsent(
      contentsUrl(owner, repo, path, ref),
      `the file listing of ${path}`,
      { headers: { Accept: "application/vnd.github.v3+json" } },
      fetchImpl,
    );
    if (!res) continue;
    const entries = (await res.json()) as Array<{ name: string; type?: string; size?: number; sha?: string }>;
    if (!Array.isArray(entries)) continue; // a file has that name
    for (const e of entries) {
      if (e.type !== "file") continue;
      out.push({ path: `${dir}/${e.name}`, mode: "100644", type: "blob", size: e.size, sha: e.sha });
    }
  }
  return out;
}

/** Content that is valid UTF-8 without NUL bytes, BOM kept (decodeStrictUtf8). */
const decodeText = decodeStrictUtf8;

interface LfsPointer {
  oid: string;
  size: number;
}

/** Parse a Git LFS pointer file; null for anything else. */
export function parseLfsPointer(bytes: Uint8Array): LfsPointer | null {
  if (bytes.byteLength > 1024) return null;
  const text = new TextDecoder("utf-8").decode(bytes);
  if (!text.startsWith(LFS_HEADER)) return null;
  const oid = text.match(/^oid sha256:([0-9a-f]{64})$/m)?.[1];
  const size = text.match(/^size (\d+)$/m)?.[1];
  if (!oid || !size) return null;
  return { oid, size: Number(size) };
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/** Turn tree entries into installable blobs, recording what cannot be installed. */
function collectBlobs(
  entries: TreeEntry[],
  prefix: string,
  blobs: TreeEntry[],
  skipped: GitHubSkillBundle["skipped"],
): void {
  for (const e of entries) {
    const rel = prefix ? `${prefix}/${e.path}` : e.path;
    if (e.type === "tree") continue;
    if (e.type === "commit") {
      skipped.push({ path: rel, reason: "git submodule" });
      continue;
    }
    if (e.type !== "blob") continue;
    if (e.mode === "120000") {
      skipped.push({ path: rel, reason: "symbolic link" });
      continue;
    }
    const base = rel.split("/").pop()!;
    if (JUNK_FILES.has(base)) continue;
    if (rel === "SKILL.md") continue; // fetched and scanned by the caller
    blobs.push({ ...e, path: rel });
  }
}

/**
 * 0894: a bundled `skill.md` / `SKILL.MD`, or two paths differing only in
 * case, would overwrite the verified SKILL.md (or each other) on a
 * case-insensitive filesystem (macOS, Windows), as would two paths that
 * differ only in Unicode normal form. Refuse the skill outright.
 */
export function assertNoCaseCollisions(paths: string[]): void {
  const seen = new Map<string, string>([["skill.md", "SKILL.md"]]);
  for (const p of paths) {
    // 1996: NFC first, so composed and decomposed forms of one name collide too (APFS, HFS+).
    const key = p.normalize("NFC").toLowerCase();
    const prior = seen.get(key);
    if (prior !== undefined) {
      throw new SkillBundleError(
        prior === "SKILL.md"
          ? `Skill folder contains ${p}, which would overwrite SKILL.md on a case-insensitive filesystem. Nothing was installed.`
          : `Skill folder contains ${prior} and ${p}, which collide on a case-insensitive filesystem. Nothing was installed.`,
      );
    }
    seen.set(key, p);
  }
}

function checkLimits(blobs: TreeEntry[], limits: SkillBundleLimits, label: string): void {
  const fileCount = blobs.length + 1; // + SKILL.md
  if (fileCount > limits.maxFiles) {
    throw new SkillBundleDegrade(`${label} has ${fileCount} files, over the ${limits.maxFiles}-file install limit`);
  }
  const oversized = blobs.filter((b) => (b.size ?? 0) > limits.maxFileBytes);
  if (oversized.length > 0) {
    const list = oversized.slice(0, 5).map((b) => `${b.path} (${b.size} bytes)`).join(", ");
    throw new SkillBundleDegrade(
      `${label} has ${oversized.length} file(s) over the ${limits.maxFileBytes}-byte limit: ${list}`,
    );
  }
  const declaredTotal = blobs.reduce((n, b) => n + (b.size ?? 0), 0);
  if (declaredTotal > limits.maxTotalBytes) {
    throw new SkillBundleDegrade(`${label} is ${declaredTotal} bytes, over the ${limits.maxTotalBytes}-byte install limit`);
  }
}

/**
 * Fetch every file of the skill folder that holds `skillMdPath`.
 * Degrades (see `degraded`) when the listing is truncated or the folder breaks
 * a limit; throws GitHubReadError on a refused listing and SkillBundleError
 * on a case collision or a failed download.
 */
export async function fetchGitHubSkillBundle(args: FetchSkillBundleArgs): Promise<GitHubSkillBundle> {
  const { owner, repo, ref } = args;
  const fetchImpl = args.fetchImpl ?? githubFetch;
  const limits: SkillBundleLimits = { ...DEFAULT_SKILL_BUNDLE_LIMITS, ...args.limits };
  const skillDir = args.skillMdPath.replace(/\/?SKILL\.md$/, "");
  const label = `Skill ${skillDir || repo}`;
  const standardDirs: readonly string[] = skillDir ? STANDARD_BUNDLE_DIRS : ROOT_SKILL_BUNDLE_DIRS;

  // 1. Collect blob entries, relative to the skill folder.
  let blobs: TreeEntry[] = [];
  let skipped: GitHubSkillBundle["skipped"] = [];
  let listed: TreeEntry[] | null = null;
  let degraded: string | undefined;
  let folderTreeSha: string | undefined;
  let skillMdBlobSha: string | undefined;
  try {
    if (skillDir) {
      const listing = await listTree(fetchImpl, owner, repo, ref, skillDir);
      if (!listing) throw new SkillBundleDegrade(`folder ${skillDir} was not found at ${ref}`);
      folderTreeSha = listing.sha;
      skillMdBlobSha = listing.entries.find((e) => e.path === "SKILL.md" && e.type === "blob")?.sha;
      collectBlobs(listing.entries, "", blobs, skipped);
    } else {
      // A skill at the repository root bundles the repository: the platform
      // hashes the commit's root tree. One non-recursive listing reads it.
      if (isFullSha(ref)) {
        const root = await listTree(fetchImpl, owner, repo, ref, "", false).catch(() => null);
        folderTreeSha = root?.sha;
        skillMdBlobSha = root?.entries.find((e) => e.path === "SKILL.md" && e.type === "blob")?.sha;
      }
      for (const dir of standardDirs) {
        const listing = await listTree(fetchImpl, owner, repo, ref, dir);
        if (listing) collectBlobs(listing.entries, dir, blobs, skipped);
      }
    }
    listed = blobs;
    checkLimits(blobs, limits, label);
  } catch (err) {
    if (!(err instanceof SkillBundleDegrade)) throw err;
    degraded = err.message;
    // The folder's tree, read from the trees API when the recursive listing
    // gave none (truncated or failed): one non-recursive listing.
    if (!folderTreeSha && isFullSha(ref)) {
      const top = await listTree(fetchImpl, owner, repo, ref, skillDir, false).catch(() => null);
      folderTreeSha = top?.sha;
      skillMdBlobSha = top?.entries.find((e) => e.path === "SKILL.md" && e.type === "blob")?.sha;
    }
    // 2. Degraded install: SKILL.md plus the standard folders, capped.
    const candidates = listed
      ? listed.filter((b) => standardDirs.some((d) => b.path.startsWith(`${d}/`)))
      : await listStandardFoldersViaContents(fetchImpl, owner, repo, ref, skillDir, standardDirs);
    if (!listed) skipped = [];
    blobs = candidates
      .filter((b) => (b.size ?? 0) <= DEGRADED_MAX_FILE_BYTES)
      .sort((a, b) => a.path.localeCompare(b.path))
      .slice(0, DEGRADED_MAX_FILES);
  }

  assertNoCaseCollisions(blobs.map((b) => b.path));

  // 3. Download every blob as bytes. Any failure here is fatal.
  const files: Record<string, SkillBundleContent> = {};
  const failures: string[] = [];
  let totalBytes = 0;
  // Every file has a blob id in the listing and its bytes match it.
  let blobsMatch = true;
  const refPath = encodePath(ref);
  const prefix = skillDir ? `${skillDir}/` : "";
  const download = async (url: string): Promise<{ bytes: Uint8Array | null; error: string }> => {
    let lastError = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetchImpl(url);
        if (!res.ok) {
          lastError = `HTTP ${res.status}`;
          continue;
        }
        return { bytes: new Uint8Array(await res.arrayBuffer()), error: "" };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    return { bytes: null, error: lastError };
  };

  await mapLimit(blobs, args.concurrency ?? 8, async (b) => {
    const repoPath = encodePath(prefix + b.path);
    const got = await download(`https://raw.githubusercontent.com/${owner}/${repo}/${refPath}/${repoPath}`);
    let bytes = got.bytes;
    if (!bytes) {
      failures.push(`${b.path} (${got.error})`);
      return;
    }
    if (typeof b.size === "number" && bytes.byteLength !== b.size) {
      failures.push(`${b.path} (expected ${b.size} bytes, got ${bytes.byteLength})`);
      return;
    }
    // Checked on the bytes Git stores (an LFS pointer, not the media object).
    if (!b.sha || gitBlobSha(bytes) !== b.sha.toLowerCase()) blobsMatch = false;
    // Git LFS: the blob is a ~130-byte pointer; the real object lives on the media host.
    const pointer = parseLfsPointer(bytes);
    if (pointer) {
      // A degraded install keeps the pre-0894 512 KB cap for LFS objects too.
      const maxFile = degraded ? Math.min(DEGRADED_MAX_FILE_BYTES, limits.maxFileBytes) : limits.maxFileBytes;
      if (pointer.size > maxFile) {
        failures.push(`${b.path} (Git LFS object of ${pointer.size} bytes is over the ${maxFile}-byte limit)`);
        return;
      }
      const lfs = await download(`https://media.githubusercontent.com/media/${owner}/${repo}/${refPath}/${repoPath}`);
      if (!lfs.bytes) {
        failures.push(`${b.path} (Git LFS object: ${lfs.error})`);
        return;
      }
      const sha = createHash("sha256").update(lfs.bytes).digest("hex");
      if (lfs.bytes.byteLength !== pointer.size || sha !== pointer.oid) {
        failures.push(`${b.path} (Git LFS object does not match its pointer)`);
        return;
      }
      bytes = lfs.bytes;
    }
    totalBytes += bytes.byteLength;
    files[b.path] = decodeText(bytes) ?? bytes;
  });

  if (failures.length > 0) {
    failures.sort();
    throw new SkillBundleError(
      `Could not download ${failures.length} of ${blobs.length} skill file(s): ${failures.slice(0, 5).join(", ")}` +
        `${failures.length > 5 ? ", ..." : ""}. Nothing was installed.`,
    );
  }

  // Git LFS objects are only sized once downloaded.
  if (!degraded && totalBytes > limits.maxTotalBytes) {
    throw new SkillBundleError(
      `${label} is ${totalBytes} bytes with its Git LFS objects, over the ${limits.maxTotalBytes}-byte install limit. Nothing was installed.`,
    );
  }

  const executables = blobs.filter((b) => b.mode === "100755").map((b) => b.path).sort();
  const fileList = ["SKILL.md", ...Object.keys(files)].sort();
  const bundle: GitHubSkillBundle = { files, executables, fileList, skipped, totalBytes };
  if (degraded) bundle.degraded = degraded;
  if (!isFullSha(ref)) {
    bundle.treeShaGap = `the files were read from ${ref}, a branch or tag, not a commit`;
  } else if (!blobsMatch) {
    bundle.treeShaGap = "a downloaded file did not match the blob id GitHub listed for it";
  } else if (!isFullSha(folderTreeSha)) {
    bundle.treeShaGap = `GitHub did not return the ${skillDir ? "folder's" : "repository's root"} tree at that commit`;
  } else {
    bundle.treeSha = folderTreeSha.toLowerCase();
    if (isFullSha(skillMdBlobSha)) bundle.skillMdBlobSha = skillMdBlobSha.toLowerCase();
  }
  return bundle;
}

/**
 * `git-tree:<sha>` of the installed skill folder, comparable with the
 * registry's bundle hash: only when the bundle reported a tree SHA and the
 * SKILL.md being installed is the one in that tree. Null otherwise.
 */
export function bundleTreeHash(
  bundle: Pick<GitHubSkillBundle, "treeSha" | "skillMdBlobSha">,
  skillMd: string | undefined,
): string | null {
  return treeHashGap(bundle, skillMd) === null ? toGitTreeHash(bundle.treeSha!) : null;
}

/** Why bundleTreeHash gives no hash for this bundle and SKILL.md; null when it gives one. */
export function treeHashGap(
  bundle: Pick<GitHubSkillBundle, "treeSha" | "skillMdBlobSha" | "treeShaGap">,
  skillMd: string | undefined,
): string | null {
  if (!bundle.treeSha) return bundle.treeShaGap ?? "the folder's Git tree is unknown";
  if (!bundle.skillMdBlobSha) return "GitHub listed no SKILL.md blob id in that tree";
  if (skillMd === undefined) return "no SKILL.md was read";
  if (gitBlobSha(skillMd) !== bundle.skillMdBlobSha) return "the SKILL.md being installed is not the one in that tree";
  return null;
}
