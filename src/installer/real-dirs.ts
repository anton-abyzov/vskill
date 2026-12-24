// ---------------------------------------------------------------------------
// 1996: every folder between an install root and the file written under it
// must be a real folder. lstat, unlink, rm, mkdir and write all resolve a
// symbolic link in a parent component, so one linked folder anywhere below
// the root would move the write, or a recursive delete, outside it.
// ---------------------------------------------------------------------------

import { lstatSync, mkdirSync, unlinkSync, writeFileSync, type WriteFileOptions } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { assertInside, UnsafePathError } from "./safe-segment.js";

/** lstat, or null when nothing is at `p`. */
export function lstatOrNull(p: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(p);
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

/** Components of `dir` below `root`, after checking `dir` is inside `root`. */
function stepsBelow(root: string, dir: string): string[] {
  assertInside(root, dir, "file");
  const rel = relative(resolve(root), resolve(dir));
  return rel ? rel.split(sep).filter(Boolean) : [];
}

/** What the caller was about to do, for the refusal message. */
export type DirAction = "install" | "remove";

function refuse(path: string, linked: boolean, action: DirAction = "install"): never {
  const what = `${path}: it is ${linked ? "a symbolic link" : "not a folder"}. `;
  throw new UnsafePathError(
    action === "remove"
      ? `Refusing to remove anything through ${what}Nothing was removed there; delete the link, or the skill behind it, yourself.`
      : `Refusing to install through ${what}Remove it and install again.`,
  );
}

/**
 * Throws UnsafePathError when an existing component of `dir` below `root`
 * (root itself excluded, `dir` included) is a symbolic link or not a folder.
 * Creates and changes nothing.
 */
export function assertRealDirs(root: string, dir: string, action: DirAction = "install"): void {
  let cur = resolve(root);
  for (const part of stepsBelow(root, dir)) {
    cur = join(cur, part);
    const st = lstatOrNull(cur);
    if (!st) return;
    if (st.isSymbolicLink() || !st.isDirectory()) refuse(cur, st.isSymbolicLink(), action);
  }
}

/**
 * assertRealDirs, creating each missing component as a real folder, one at a
 * time. `root` is created when missing; the caller checks `root` itself.
 */
export function ensureRealDirs(root: string, dir: string): void {
  const steps = stepsBelow(root, dir);
  mkdirSync(resolve(root), { recursive: true });
  let cur = resolve(root);
  for (const part of steps) {
    cur = join(cur, part);
    let st = lstatOrNull(cur);
    if (!st) {
      try {
        mkdirSync(cur);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      st = lstatSync(cur);
    }
    if (st.isSymbolicLink() || !st.isDirectory()) refuse(cur, st.isSymbolicLink());
  }
}

/**
 * Write `file` (strictly inside `root`) as a regular file: its folders are
 * made real (ensureRealDirs), and a symbolic link or a hard link at `file`
 * is removed first, never written through. A folder at `file` is refused.
 */
export function writeFileInside(root: string, file: string, content: string | Uint8Array, options?: WriteFileOptions): void {
  assertInside(root, file, "file");
  if (resolve(root) === resolve(file)) throw new UnsafePathError(`Refusing to replace ${root} with a file.`);
  ensureRealDirs(root, dirname(file));
  const st = lstatOrNull(file);
  if (st?.isDirectory()) throw new UnsafePathError(`Refusing to write ${file}: a folder is there.`);
  if (st?.isSymbolicLink() || (st?.isFile() && st.nlink > 1)) unlinkSync(file);
  writeFileSync(file, content, options);
}

/** Throws UnsafePathError when `file` exists and is a link (symbolic or hard) or not a regular file. */
export function assertPlainFile(file: string): void {
  const st = lstatOrNull(file);
  if (!st) return;
  if (st.isSymbolicLink() || !st.isFile() || st.nlink > 1) {
    throw new UnsafePathError(`Refusing to change ${file}: it is ${st.isFile() || st.isSymbolicLink() ? "a link" : "not a file"}.`);
  }
}
