// ---------------------------------------------------------------------------
// The one reader of a local skill or plugin folder. Its file map is what the
// install gate scans, what the bundle hash covers and, for `--plugin-dir`,
// the only source the copy writes from (copy-plugin-filtered.ts): a file
// this reader does not return is never written.
// ---------------------------------------------------------------------------

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type LocalBundleFiles = Record<string, string | Uint8Array>;

/** Files that a local copy never takes from a source folder. */
const LOCAL_SKIP_NAMES = new Set([".vskill-source.json", ".vskill-meta.json"]);

/** Version control folders: never read, so never scanned and never written. */
const VCS_DIR_NAMES = new Set([".git", ".hg", ".svn"]);

function decodeLocal(bytes: Buffer): string | Uint8Array {
  if (bytes.includes(0)) return new Uint8Array(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return new Uint8Array(bytes);
  }
}

export interface LocalBundle {
  files: LocalBundleFiles;
  executables: string[];
  /** Symbolic links: never scanned, never copied. */
  symlinks: string[];
  /**
   * Names with a backslash: never scanned, never copied. Bundle paths treat
   * `\\` as a separator, so such a name would stand for another file's path.
   */
  skipped: string[];
}

/**
 * Read every file under a local folder as a bundle: text as strings, other
 * files as bytes, executable bits recorded. Symbolic links are listed and
 * left out, as are names with a backslash. A version control folder is
 * not entered; a regular file with such a name is a file like any other
 * (scanned, typed, and written only if the gate lets the bundle through).
 */
export function readLocalBundle(root: string): LocalBundle {
  const files: LocalBundleFiles = {};
  const executables: string[] = [];
  const symlinks: string[] = [];
  const skipped: string[] = [];
  const walk = (dir: string, rel: string): void => {
    for (const name of readdirSync(dir).sort()) {
      if (LOCAL_SKIP_NAMES.has(name)) continue;
      const full = join(dir, name);
      const relPath = rel ? `${rel}/${name}` : name;
      const st = lstatSync(full);
      if (name.includes("\\")) {
        skipped.push(relPath);
      } else if (st.isSymbolicLink()) {
        symlinks.push(relPath);
      } else if (st.isDirectory()) {
        if (!VCS_DIR_NAMES.has(name)) walk(full, relPath);
      } else if (st.isFile()) {
        files[relPath] = decodeLocal(readFileSync(full));
        if ((st.mode & 0o111) !== 0) executables.push(relPath);
      }
    }
  };
  walk(root, "");
  return { files, executables, symlinks, skipped };
}
