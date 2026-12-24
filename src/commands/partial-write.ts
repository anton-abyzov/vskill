// ---------------------------------------------------------------------------
// 1996: a single-skill install or update that fails while it writes. What is
// on disk is then neither the old version nor the new one, so the entries
// that name the folder are recorded UNSCANNED and stale: `update` writes the
// skill again instead of saying it is up to date. A write refused before it
// changed anything leaves the lockfile as it is.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { readLockfile, writeLockfile } from "../lockfile/index.js";
import { releaseHalfWritten, type FolderOwner } from "../lockfile/folder-owners.js";
import { yellow } from "../utils/output.js";

/** What is at `path`, as text that changes when its content does. Links are read, not followed. */
function stateOf(path: string): string {
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(path);
  } catch {
    return "absent";
  }
  try {
    if (st!.isSymbolicLink()) return `link ${readlinkSync(path)}`;
    if (st!.isDirectory()) return `dir ${JSON.stringify(readdirSync(path).sort().map((name) => [name, stateOf(join(path, name))]))}`;
    if (st!.isFile()) return `file ${st!.mode} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
  } catch {
    // Not readable: its size and times have to do.
  }
  return `other ${st?.size} ${st?.mtimeMs}`;
}

/**
 * Run `write`. When it throws after it changed one of the folders of `name`
 * in `bases`, call `onPartial`, then throw the same error.
 */
export function watchWrite<T>(name: string, bases: readonly string[], write: () => T, onPartial: () => void): T {
  const now = (): string => JSON.stringify([...new Set(bases)].map((base) => stateOf(join(base, name))));
  const before = now();
  try {
    return write();
  } catch (err) {
    if ((err as { partial?: unknown } | null)?.partial === true || now() !== before) onPartial();
    throw err;
  }
}

/** What to tell the user about a half-written skill, or null when no entry was changed. */
export function halfWrittenNote(name: string, changed: readonly string[]): string | null {
  return changed.length === 0 ? null
    : `${name} failed after it changed skill folders of ${changed.join(", ")}, recorded as UNSCANNED now. Install or update it again to go back.`;
}

/** Record in the lockfile of `lockDir` that the folder of `name` was left half written. */
export function recordHalfWritten(lockDir: string, name: string, owners: readonly FolderOwner[], files: readonly string[] | undefined): void {
  const lock = readLockfile(lockDir);
  if (!lock?.skills) return;
  const note = halfWrittenNote(name, releaseHalfWritten(lock.skills, name, owners, files));
  if (!note) return;
  writeLockfile(lock, lockDir);
  console.log(yellow(`  ${note}`));
}
