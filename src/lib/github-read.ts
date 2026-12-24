// ---------------------------------------------------------------------------
// 1996: the one way install and update read a skill, a command, an agent file,
// a manifest or a folder listing from GitHub. Only HTTP 404 means "not there"
// (null). Any other status, a network error or a body of the wrong shape
// throws, so a failed download is never taken for a missing file and nothing
// is installed from a partial or a different source.
// ---------------------------------------------------------------------------

import { githubFetch } from "./github-fetch.js";
import { responseText } from "../shared/strict-text.js";

/** GitHub could not be read, which says nothing about whether the file exists. */
export class GitHubReadError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "GitHubReadError";
  }
}

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

/** The error for a response that is neither a success nor a 404. */
export function gitHubReadError(res: Pick<Response, "status" | "headers">, what: string): GitHubReadError {
  const { status } = res;
  const retry = "Set GITHUB_TOKEN or run `vskill auth login`, then retry.";
  if (status === 429 || (status === 403 && res.headers?.get?.("x-ratelimit-remaining") === "0")) {
    return new GitHubReadError(`Could not read ${what}: GitHub rate limit reached (HTTP ${status}). ${retry}`, status);
  }
  if (status === 403) {
    return new GitHubReadError(`Could not read ${what}: GitHub refused the request, a rate limit or no access (HTTP 403). ${retry}`, status);
  }
  return new GitHubReadError(`Could not read ${what} (HTTP ${status}).`, status);
}

/** The successful response, or null on HTTP 404. Throws GitHubReadError otherwise. */
export async function fetchOrAbsent(
  url: string,
  what: string,
  init?: RequestInit,
  fetchImpl: FetchImpl = githubFetch,
): Promise<Response | null> {
  let res: Response;
  try {
    res = await (init ? fetchImpl(url, init) : fetchImpl(url));
  } catch (err) {
    const status = (err as { status?: unknown } | null)?.status;
    throw new GitHubReadError(
      `Could not read ${what}: ${err instanceof Error ? err.message : String(err)}`,
      typeof status === "number" ? status : undefined,
    );
  }
  if (res.ok) return res;
  if (res.status === 404) return null;
  throw gitHubReadError(res, what);
}

/** A text file (strict UTF-8, NotTextError otherwise), or null on HTTP 404. */
export async function readTextOrAbsent(url: string, what: string): Promise<string | null> {
  const res = await fetchOrAbsent(url, what);
  if (!res) return null;
  try {
    return await responseText(res);
  } catch (err) {
    if ((err as Error | null)?.name === "NotTextError") throw err;
    throw new GitHubReadError(`Could not read ${what}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** A repository path (or ref) as URL path segments: `#`, `?`, `%` and spaces are encoded. */
function urlPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** The raw URL of one file at `ref`. */
export function rawFileUrl(owner: string, repo: string, ref: string, path: string): string {
  return `https://raw.githubusercontent.com/${owner}/${repo}/${urlPath(ref)}/${urlPath(path)}`;
}

/** The Contents API URL of a file or folder, at `ref` when given. */
export function contentsApiUrl(owner: string, repo: string, path: string, ref?: string): string {
  return `https://api.github.com/repos/${owner}/${repo}/contents/${urlPath(path)}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`;
}

export interface GitHubFolderEntry {
  name: string;
  type: string;
  /** Git object id: the blob id of a file. */
  sha?: string;
}

/** The Contents API lists at most this many entries of a folder and does not say when it left some out. */
export const CONTENTS_LISTING_CAP = 1000;

/** A Contents API folder listing, or null on HTTP 404. A listing at the cap may be cut short, so it throws. */
export async function listFolderOrAbsent(url: string, what: string): Promise<GitHubFolderEntry[] | null> {
  const res = await fetchOrAbsent(url, what, { headers: { "User-Agent": "vskill-cli" } });
  if (!res) return null;
  const data = (await res.json().catch(() => null)) as unknown;
  if (!Array.isArray(data)) throw new GitHubReadError(`Could not read ${what}: GitHub returned no folder listing.`);
  if (data.length >= CONTENTS_LISTING_CAP) {
    throw new GitHubReadError(`Could not read ${what}: GitHub lists at most ${CONTENTS_LISTING_CAP} entries of a folder, so some may be missing.`);
  }
  return data as GitHubFolderEntry[];
}
