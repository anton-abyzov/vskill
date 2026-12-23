// ---------------------------------------------------------------------------
// Whole-bundle hash for vskill.lock (`bundleSha`).
//
// SKILL.md alone does not identify a skill: a bundle can keep SKILL.md
// byte-identical and change a script next to it. The lock therefore records
// one hash over every file of the bundle as it came from the source, before
// any install-time rewrite (front matter, dropped agent rules files).
//
// Algorithm (version 1, kept stable so other implementations can match it):
//   - paths are bundle-relative, `/`-separated, without a leading `./`;
//   - files under VCS metadata folders (.git, .hg, .svn) are left out;
//   - paths are sorted by UTF-16 code unit order (plain `<`, no locale);
//   - text is encoded as UTF-8 exactly as given (no BOM or line-ending
//     normalisation); bytes are hashed as-is;
//   - for each file: UTF-8(path) || 0x00 || decimal byte length || 0x00 || bytes;
//   - SHA-256 over the concatenation, lowercase hex, prefixed "v1:".
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";

export type BundleHashInput = Record<string, string | Uint8Array>;

const VCS_DIRS = new Set([".git", ".hg", ".svn"]);
export const BUNDLE_HASH_PREFIX = "v1:";

export function normalizeBundlePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
}

/** True for paths inside VCS metadata folders, which are never part of a bundle. */
export function isVcsMetadataPath(path: string): boolean {
  return normalizeBundlePath(path).split("/").some((segment) => VCS_DIRS.has(segment));
}

/** Deterministic hash of a whole skill bundle (see header for the algorithm). */
export function computeBundleSha(files: BundleHashInput): string {
  const encoder = new TextEncoder();
  const entries = Object.entries(files)
    .map(([path, content]) => [normalizeBundlePath(path), content] as const)
    .filter(([path]) => !isVcsMetadataPath(path))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const h = createHash("sha256");
  const zero = new Uint8Array([0]);
  for (const [path, content] of entries) {
    const bytes = typeof content === "string" ? encoder.encode(content) : content;
    h.update(encoder.encode(path));
    h.update(zero);
    h.update(encoder.encode(String(bytes.byteLength)));
    h.update(zero);
    h.update(bytes);
  }
  return BUNDLE_HASH_PREFIX + h.digest("hex");
}
