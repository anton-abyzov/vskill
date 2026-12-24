// ---------------------------------------------------------------------------
// 1996: deletes and rewrites of an installed skill's own files. Every caller
// names a skills folder, a skill name (often a raw lockfile key) and a scope;
// the name must be a safe skill name, and in project scope every folder from
// the project root down must be real. The user-level folders belong to the
// user, who may keep ~/.cursor or ~/.claude/skills as a link.
// ---------------------------------------------------------------------------

import { existsSync, lstatSync, readdirSync, realpathSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import os from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { resolveBundleTarget } from "./bundle-files.js";
import { assertRealDirs, lstatOrNull } from "./real-dirs.js";
import { skillDirIn, UnsafePathError } from "./safe-segment.js";

export interface SkillsScope {
  global: boolean;
  projectRoot: string;
}

/** Project scope: refuse a skills folder reached through a link anywhere below the project root. */
export function assertSkillsRoot(skillsDir: string, scope: SkillsScope): void {
  if (!scope.global) assertRealDirs(scope.projectRoot, skillsDir);
}

/** The folder of skill `name` in `skillsDir`, after checking every folder above it. */
function checkedSkillDir(skillsDir: string, name: string, scope: SkillsScope): string {
  const dir = skillDirIn(skillsDir, name);
  assertRealDirs(scope.global ? skillsDir : scope.projectRoot, dirname(dir));
  return dir;
}

/** True for anything at `p`, including a link whose target is gone. */
function present(p: string): boolean {
  if (existsSync(p)) return true;
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Delete skill `name` from `skillsDir`; false when nothing is there. A link
 * at the skill folder itself is unlinked, never followed. Throws
 * UnsafePathError for an unsafe name or a linked folder above the skill.
 */
export function removeSkillFolder(skillsDir: string, name: string, scope: SkillsScope): boolean {
  if (!present(skillDirIn(skillsDir, name))) return false;
  rmSync(checkedSkillDir(skillsDir, name, scope), { recursive: true, force: true });
  return true;
}

/**
 * The real folders holding skill `name` under `skillsDirs`. An agent's link
 * to the shared `.agents/skills/<name>` of the same scope stands for that
 * shared folder; any other link, and any folder behind one, belongs to
 * someone else and is left out.
 */
export function installedSkillDirs(skillsDirs: readonly string[], name: string, scope: SkillsScope): string[] {
  const sharedRoot = join(scope.global ? os.homedir() : scope.projectRoot, ".agents", "skills");
  const out = new Set<string>();
  for (const skillsDir of skillsDirs) {
    try {
      const dir = checkedSkillDir(skillsDir, name, scope);
      const st = lstatOrNull(dir);
      if (st?.isDirectory()) out.add(dir);
      if (!st?.isSymbolicLink()) continue;
      const shared = checkedSkillDir(sharedRoot, name, scope);
      if (lstatOrNull(shared)?.isDirectory() && realpathSync(dir) === realpathSync(shared)) out.add(shared);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!(error instanceof UnsafePathError) && code !== "ENOENT" && code !== "ELOOP") throw error;
    }
  }
  return [...out];
}

/** Remove now-empty folders from `dir` up to (not including) `root`. */
function pruneEmptyDirs(dir: string, root: string): void {
  let cur = dir;
  while (cur !== root && relative(root, cur) && !relative(root, cur).startsWith("..")) {
    try {
      const st = lstatOrNull(cur);
      if (!st?.isDirectory() || st.isSymbolicLink() || readdirSync(cur).length > 0) return;
      rmdirSync(cur);
    } catch {
      return;
    }
    cur = dirname(cur);
  }
}

/**
 * Remove the files a previous install recorded in `targetDir` (a real skill
 * folder) that `keep` does not name. SKILL.md is never removed. A linked
 * folder on the way is unlinked, never followed; an unsafe path is skipped.
 */
export function removeStaleFiles(targetDir: string, recorded: readonly string[], keep: ReadonlySet<string>): void {
  for (const rel of recorded) {
    if (rel === "SKILL.md" || keep.has(rel)) continue;
    let target: string;
    try {
      target = resolveBundleTarget(targetDir, rel, { anyPath: true });
    } catch {
      continue; // never act on an unsafe recorded path
    }
    // Never lstat/unlink a stale leaf through a symlinked ancestor. Drop
    // only the in-skill link; its destination belongs to someone else.
    let parent = targetDir;
    let safe = true;
    for (const part of relative(targetDir, dirname(target)).split(sep).filter(Boolean)) {
      parent = join(parent, part);
      const parentStat = lstatOrNull(parent);
      if (parentStat?.isSymbolicLink()) { unlinkSync(parent); safe = false; break; }
      if (!parentStat?.isDirectory()) { safe = false; break; }
    }
    if (!safe) continue;
    const st = lstatOrNull(target);
    if (st && !st.isDirectory()) {
      unlinkSync(target);
      pruneEmptyDirs(dirname(target), targetDir);
    }
  }
}
