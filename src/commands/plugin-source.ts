// ---------------------------------------------------------------------------
// 1996: reading a plugin's listed files, and keeping its installed folders
// equal to what was read. A file GitHub lists is never dropped because its
// download answered 404, and a file the last install wrote that the plugin no
// longer has does not stay behind a VERIFIED label.
// ---------------------------------------------------------------------------

import { readdirSync, realpathSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { removeStaleFiles } from "../installer/installed-files.js";
import { lstatOrNull } from "../installer/real-dirs.js";
import { gitBlobSha, isFullSha } from "../lib/git-object-hash.js";
import { contentsApiUrl, GitHubReadError, listFolderOrAbsent, rawFileUrl, readTextOrAbsent, type GitHubFolderEntry } from "../lib/github-read.js";
import { yellow } from "../utils/output.js";

/** Throws when marketplace.json is not whole JSON: which plugins the repository offers is then unknown. */
export function assertManifest(content: string, owner: string, repo: string): void {
  try {
    JSON.parse(content);
  } catch {
    throw new GitHubReadError(
      `Could not read .claude-plugin/marketplace.json of ${owner}/${repo}: it is not valid JSON. ` +
        "To install one skill, give the GitHub URL of its folder.",
    );
  }
}

/**
 * The SKILL.md of a skill folder the plugin lists, or null, with a warning,
 * when the folder really holds none.
 */
export async function readListedSkillMd(owner: string, repo: string, ref: string, dir: string): Promise<string | null> {
  const path = `${dir}/SKILL.md`;
  const content = await readTextOrAbsent(rawFileUrl(owner, repo, ref, path), path);
  if (content !== null) return content;
  const listed = await listFolderOrAbsent(contentsApiUrl(owner, repo, dir, ref), dir);
  if (!listed || listed.some((e) => e.name === "SKILL.md")) {
    throw new GitHubReadError(`Could not read ${path}: GitHub lists it but answered HTTP 404.`, 404);
  }
  console.log(yellow(`  Not installed: ${dir} (it holds no SKILL.md)`));
  return null;
}

/** The plugin's command files; anything else named `*.md` in the folder is named and left out. */
export function commandFiles<T extends { name: string; type?: string }>(listed: readonly T[], dir: string): T[] {
  return listed.filter((e) => e.name.endsWith(".md")).filter((e) => {
    if (e.type === undefined || e.type === "file") return true;
    console.log(yellow(`  Not installed: ${dir}/${e.name} (${e.type === "dir" ? "a folder" : e.type}, not a file)`));
    return false;
  });
}

/** One command file GitHub lists. A 404, or content that is not the listed file, throws. */
export async function readListedCommand(owner: string, repo: string, ref: string, dir: string, entry: Pick<GitHubFolderEntry, "name" | "sha">): Promise<string> {
  const path = `${dir}/${entry.name}`;
  const content = await readTextOrAbsent(rawFileUrl(owner, repo, ref, path), path);
  if (content === null) throw new GitHubReadError(`Could not read ${path}: GitHub lists it but answered HTTP 404.`, 404);
  if (isFullSha(entry.sha) && gitBlobSha(content) !== entry.sha.toLowerCase()) {
    throw new GitHubReadError(`Could not read ${path}: what was downloaded is not the file GitHub lists.`);
  }
  return content;
}

/**
 * Remove `stale`, files the last install recorded under `dir` that the new
 * version does not have, and the folders this empties. Call it before the new
 * files are written. A first-level folder that is a link is left alone; `dir`
 * itself may be one only at user level, where the skills folder is the user's.
 */
export function removeDroppedFiles(dir: string, stale: readonly string[], userLevel = false): void {
  if (stale.length === 0) return;
  if (userLevel && lstatOrNull(dir)?.isSymbolicLink()) {
    try {
      dir = realpathSync(dir);
    } catch {
      return; // a link to nothing holds nothing
    }
  }
  if (!lstatOrNull(dir)?.isDirectory()) return;
  const own = stale.filter((f) => !lstatOrNull(join(dir, f.split("/")[0]))?.isSymbolicLink());
  removeStaleFiles(dir, own, new Set());
  // removeStaleFiles keeps the SKILL.md of the folder it is given.
  if (own.includes("SKILL.md") && lstatOrNull(join(dir, "SKILL.md"))?.isFile()) unlinkSync(join(dir, "SKILL.md"));
}

/** Files under `dir` (links included, never followed) that `installed` does not name. */
export function filesBeside(dir: string, installed: ReadonlySet<string>, prefix = ""): string[] {
  if (!lstatOrNull(dir)?.isDirectory()) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const rel = `${prefix}${e.name}`;
    if (e.isDirectory()) return filesBeside(join(dir, e.name), installed, `${rel}/`);
    return installed.has(rel) || e.name === ".DS_Store" ? [] : [rel];
  });
}

/** The warning for files of unknown origin that keep a plugin from being VERIFIED. */
export function filesBesideNote(name: string, files: readonly string[]): string {
  return (
    `  ${name}: ${files.length} file(s) no approved install recorded are in its folders, so it is recorded as UNSCANNED: ` +
    `${files.slice(0, 5).join(", ")}${files.length > 5 ? ", ..." : ""}. Delete them and install again.`
  );
}
