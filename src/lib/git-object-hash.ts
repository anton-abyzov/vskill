// ---------------------------------------------------------------------------
// Git object ids for a skill folder.
//
// verified-skill.com identifies an approved bundle by the Git tree SHA of the
// skill folder at the scanned commit, written as `git-tree:<40 hex>`. That is
// a different value from the lockfile's own bundle hash (`v1:<sha256>`,
// lockfile/bundle-hash.ts); the two are never compared with each other.
//
// Installs read the folder's tree SHA from the git-trees listing they already
// fetch, and check every downloaded file against its blob id here, so the
// tree SHA describes the bytes that were actually installed.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";

export const GIT_TREE_PREFIX = "git-tree:";

const SHA1_HEX = /^[0-9a-f]{40}$/i;

/** True for a `git-tree:<40 hex>` bundle hash. */
export function isGitTreeHash(value: string | null | undefined): value is string {
  return typeof value === "string" && value.startsWith(GIT_TREE_PREFIX) && SHA1_HEX.test(value.slice(GIT_TREE_PREFIX.length));
}

/** True for a 40-hex Git object id (commit, tree or blob). */
export function isFullSha(value: string | null | undefined): value is string {
  return typeof value === "string" && SHA1_HEX.test(value);
}

/** `git-tree:<sha>` for a raw tree SHA; null for anything else. */
export function toGitTreeHash(treeSha: string | null | undefined): string | null {
  return isFullSha(treeSha) ? GIT_TREE_PREFIX + treeSha.toLowerCase() : null;
}

function toBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === "string" ? new TextEncoder().encode(content) : content;
}

function objectSha(type: "blob" | "tree", body: Uint8Array): Buffer {
  return createHash("sha1").update(`${type} ${body.byteLength}\0`).update(body).digest();
}

/** The Git blob id of a file's bytes (`git hash-object`). */
export function gitBlobSha(content: string | Uint8Array): string {
  return objectSha("blob", toBytes(content)).toString("hex");
}

interface TreeNode {
  files: Map<string, { bytes: Uint8Array; executable: boolean }>;
  dirs: Map<string, TreeNode>;
}

function newNode(): TreeNode {
  return { files: new Map(), dirs: new Map() };
}

function treeOf(node: TreeNode): Buffer {
  const entries: Array<{ sortKey: string; head: string; sha: Buffer }> = [];
  for (const [name, f] of node.files) {
    entries.push({ sortKey: name, head: `${f.executable ? "100755" : "100644"} ${name}\0`, sha: objectSha("blob", f.bytes) });
  }
  for (const [name, child] of node.dirs) {
    // Git orders a directory as if its name ended with "/".
    entries.push({ sortKey: `${name}/`, head: `40000 ${name}\0`, sha: treeOf(child) });
  }
  entries.sort((a, b) => Buffer.compare(Buffer.from(a.sortKey), Buffer.from(b.sortKey)));
  const body = Buffer.concat(entries.flatMap((e) => [Buffer.from(e.head), e.sha]));
  return objectSha("tree", body);
}

/**
 * The Git tree SHA of a folder holding `files` (relative paths with "/"),
 * as `git write-tree` would give for those files with modes 100644, or
 * 100755 for paths in `executables`. Empty folders do not exist in Git.
 */
export function computeGitTreeSha(
  files: Record<string, string | Uint8Array>,
  executables: Iterable<string> = [],
): string {
  const exec = new Set(executables);
  const root = newNode();
  for (const [path, content] of Object.entries(files)) {
    const parts = path.split("/").filter((p) => p !== "");
    if (parts.length === 0) continue;
    let node = root;
    for (const dir of parts.slice(0, -1)) {
      let next = node.dirs.get(dir);
      if (!next) {
        next = newNode();
        node.dirs.set(dir, next);
      }
      node = next;
    }
    node.files.set(parts[parts.length - 1], { bytes: toBytes(content), executable: exec.has(path) });
  }
  return treeOf(root).toString("hex");
}
