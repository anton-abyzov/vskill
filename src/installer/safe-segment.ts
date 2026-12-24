// ---------------------------------------------------------------------------
// 1996: names a remote manifest or listing supplies (a marketplace plugin
// name, a skill or command folder name) become folder names on disk and
// lockfile keys. Each must be one plain path segment before it is joined to
// anything, and the joined path must stay inside its base folder.
// ---------------------------------------------------------------------------

import { isAbsolute, join, relative, resolve } from "node:path";

/** Longest name accepted as one folder or file name. */
export const MAX_SEGMENT_LENGTH = 128;

// Keys that read or write something else on a plain object (a lockfile's
// skills map). "prototype" is an ordinary key there and an ordinary skill name.
const RESERVED = new Set(["__proto__", "constructor"]);

// Windows device names: `CON`, `nul.md` or `com1.tar.gz` open the device,
// not a file, whatever the extension or case.
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** A name refused as a path segment. */
export class UnsafePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafePathError";
  }
}

/**
 * Why `raw` is not one safe path segment, or null. Checked on the NFC form:
 * no separator, no `.` or `..`, no leading dot, no control character, no
 * colon, no trailing dot or space, not an object key like `__proto__`, not
 * a Windows device name (`CON`, `nul.md`), and at most MAX_SEGMENT_LENGTH
 * characters.
 */
export function unsafeSegment(raw: unknown): string | null {
  const why = unsafeFileSegment(raw);
  if (why) return why;
  return (raw as string).normalize("NFC").startsWith(".") ? "starts with a dot" : null;
}

/**
 * unsafeSegment for one segment of a file path inside a skill folder, where
 * a leading dot is allowed (`.env.example`, `.gitignore`); `.` and `..` are
 * still refused, and so is everything else unsafeSegment refuses.
 */
export function unsafeFileSegment(raw: unknown): string | null {
  if (typeof raw !== "string") return "is not a string";
  const name = raw.normalize("NFC");
  if (name.length === 0) return "is empty";
  if (name.length > MAX_SEGMENT_LENGTH) return `is longer than ${MAX_SEGMENT_LENGTH} characters`;
  if (/[/\\]/.test(name)) return "contains a path separator";
  if (name === "." || name === "..") return "is a relative path step";
  if (/[\u0000-\u001f\u007f]/.test(name)) return "contains a control character";
  if (name.includes(":")) return "contains a colon";
  if (/[. ]$/.test(name)) return "ends with a dot or space";
  if (RESERVED.has(name.toLowerCase())) return "is a reserved name";
  if (WINDOWS_DEVICE.test(name)) return "is a Windows device name";
  return null;
}

/** `raw` as one NFC path segment; throws UnsafePathError naming `what` otherwise. */
export function safeSegment(raw: unknown, what: string): string {
  const why = unsafeSegment(raw);
  if (why) throw new UnsafePathError(`Refusing ${what} ${JSON.stringify(String(raw)).slice(0, 80)}: it ${why}.`);
  return (raw as string).normalize("NFC");
}

/** Throws UnsafePathError unless `target` resolves inside `base` (or is `base`). */
export function assertInside(base: string, target: string, what = "path"): void {
  const rel = relative(resolve(base), resolve(target));
  if (rel === "") return;
  if (rel === ".." || rel.startsWith("../") || rel.startsWith("..\\") || isAbsolute(rel)) {
    throw new UnsafePathError(`Refusing to write ${what} outside ${base}.`);
  }
}

/**
 * A skill name as installed: one safe segment, or a namespace and a name
 * joined by `/` (`sw/<name>`), each part checked by safeSegment. A
 * backslash is refused on every platform. Throws UnsafePathError.
 */
export function safeSkillName(raw: unknown, what = "skill name"): string {
  if (typeof raw !== "string") return safeSegment(raw, what);
  const parts = raw.split("/");
  if (parts.length > 2) throw new UnsafePathError(`Refusing ${what} ${JSON.stringify(raw).slice(0, 80)}: it has more than one namespace.`);
  return parts.map((p) => safeSegment(p, what)).join("/");
}

/**
 * True when a name used as a relative folder path could leave its base:
 * absolute, or with an empty, `.` or `..` step or a NUL. Laxer than
 * safeSkillName: `owner/repo/skill` is no folder name, but leaves nothing.
 */
export function escapesFolder(raw: string): boolean {
  return raw.includes("\0") || /^[a-z]:/i.test(raw) || raw.split(/[/\\]/).some((s) => s === "" || s === "." || s === "..");
}

/**
 * The folder of skill `name` (safeSkillName) inside the skills root `base`,
 * checked to stay strictly inside it. Touches nothing on disk.
 */
export function skillDirIn(base: string, name: unknown, what = "skill name"): string {
  const target = join(base, ...safeSkillName(name, what).split("/"));
  assertInside(base, target, what);
  if (resolve(target) === resolve(base)) throw new UnsafePathError(`Refusing ${what}: it names the skills folder itself.`);
  return target;
}

/**
 * skillDirIn for a removal: a lockfile written by an old version may hold a
 * key with more than two parts (`owner/repo/skill`). Each part is still one
 * safe segment, and the folder stays strictly inside `base`.
 */
export function installedSkillDirIn(base: string, name: string): string {
  const target = join(base, ...name.split("/").map((p) => safeSegment(p, "skill name")));
  assertInside(base, target, "skill name");
  return target;
}

/**
 * A path as a case-insensitive filesystem compares it (APFS, HFS+, NTFS):
 * NFC, then upper and lower case, so ſ and s, or ß and ss, are one name too.
 */
export function foldPathCase(path: string): string {
  return path.normalize("NFC").toUpperCase().toLowerCase().normalize("NFC");
}

/**
 * The first two file paths that cannot both exist on a case-insensitive
 * filesystem, or null: the same path but for case or Unicode form, or a file
 * where another path needs a folder.
 */
export function pathCollision(paths: Iterable<string>): [string, string] | null {
  const files = new Map<string, string>();
  for (const p of paths) {
    const key = foldPathCase(p);
    const prior = files.get(key);
    if (prior !== undefined) return [prior, p];
    files.set(key, p);
  }
  for (const [key, p] of files) {
    for (let at = key.lastIndexOf("/"); at > 0; at = key.lastIndexOf("/", at - 1)) {
      const file = files.get(key.slice(0, at));
      if (file !== undefined) return [file, p];
    }
  }
  return null;
}

/** `join(base, name)` for one safe segment `name`, checked to stay inside `base`. */
export function childPath(base: string, name: unknown, what: string): string {
  const target = join(base, safeSegment(name, what));
  assertInside(base, target, what);
  return target;
}

/**
 * A repository folder path from a manifest (`./plugins/x`, `plugins/x/`),
 * without the leading `./` and trailing slashes, or null when any segment
 * is `.`, `..`, empty, or holds a backslash or control character. "" is the
 * repository root.
 */
export function safeRepoPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const path = raw.normalize("NFC").replace(/^\.\//, "").replace(/\/+$/, "");
  if (path === "") return "";
  for (const seg of path.split("/")) {
    if (seg === "" || seg === "." || seg === ".." || /[\\\u0000-\u001f\u007f]/.test(seg)) return null;
  }
  return path;
}
