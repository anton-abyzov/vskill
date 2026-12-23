// ---------------------------------------------------------------------------
// 1996: skills installed side by side by one command (a plugin's skills and
// commands, a marketplace, a multi-skill repository) are written next to
// each other, so one skill can run another's file (`bash ../helper/x.md`).
// Each folder is gated alone first; this adds two whole-install checks:
//
//   - the folders are scanned again as one bundle, and a hard-fail finding
//     that only shows up across folders refuses the install (exit 1) unless
//     --force, which then counts as forced for every folder (never inert,
//     never approved);
//   - a text in one folder that names a path inside a sibling folder (a
//     relative path that resolves there in the repository or in the
//     installed layout, the sibling's repository path, or its installed
//     `skills/<name>/` path) makes both folders not inert.
// ---------------------------------------------------------------------------

import { normalizeBundlePath } from "../lockfile/bundle-hash.js";
import type { BundleFiles } from "../scanner/index.js";
import { blockingSummary, gateBundle, type BundleGateResult } from "./bundle-gate.js";

export interface SiblingFolder {
  /** Installed folder name of the skill (or "commands"). */
  name: string;
  /** Repository path of the folder, without a trailing slash ("" for the root). */
  dir: string;
  files: BundleFiles;
  executables?: readonly string[];
  /** The folder's own gate; sibling reasons and a merged --force are written into it. */
  gate?: BundleGateResult;
}

export interface SiblingGateResult {
  /** The refusal text when a cross-folder hard-fail finding blocks the install, else null. */
  refusal: string | null;
  /** Why each folder is not inert because of a sibling, by folder name. */
  reasons: Map<string, string[]>;
  /** The merged gate, or null with fewer than two folders. */
  merged: BundleGateResult | null;
}

const PATH_TOKEN = /(?:^|[\s"'`(=:[<])((?:\.{1,2}[\\/])+[^\s"'`)\]>;|&,]+)/g;

function posixResolve(baseDir: string, rel: string): string {
  const out = baseDir ? baseDir.split("/") : [];
  for (const seg of rel.replace(/\\/g, "/").split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length === 0) return "../";
      out.pop();
    } else out.push(seg);
  }
  return out.join("/");
}

const inside = (path: string, dir: string): boolean => dir === "" ? !path.startsWith("../") : path === dir || path.startsWith(`${dir}/`);

/**
 * Gate folders installed together (see the header). With fewer than two
 * folders it does nothing. Writes sibling reasons into each folder's gate
 * (`notInert`) and marks every gate forced when --force lifted a merged
 * hard-fail finding.
 */
export function gateSiblings(folders: readonly SiblingFolder[], opts: { force?: boolean } = {}): SiblingGateResult {
  const reasons = new Map<string, string[]>();
  if (folders.length < 2) return { refusal: null, reasons, merged: null };
  const dirs = folders.map((f) => normalizeBundlePath(f.dir).replace(/\/+$/, ""));
  const merged: BundleFiles = {};
  const executables: string[] = [];
  folders.forEach((f, i) => {
    const prefix = dirs[i] ? `${dirs[i]}/` : "";
    for (const [p, c] of Object.entries(f.files)) merged[`${prefix}${normalizeBundlePath(p)}`] = c;
    for (const e of f.executables ?? []) executables.push(`${prefix}${normalizeBundlePath(e)}`);
  });
  const gate = gateBundle(merged, { force: opts.force, executables });

  const note = (name: string, why: string): void => {
    const list = reasons.get(name) ?? [];
    if (!list.includes(why)) list.push(why);
    reasons.set(name, list);
  };
  folders.forEach((from, i) => {
    for (const [p, c] of Object.entries(from.files)) {
      if (typeof c !== "string") continue;
      const filePath = `${dirs[i] ? `${dirs[i]}/` : ""}${normalizeBundlePath(p)}`;
      const fileDir = filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/")) : "";
      // Installed, every folder sits beside the others under its own name.
      const installedPath = `${from.name}/${normalizeBundlePath(p)}`;
      const installedDir = installedPath.slice(0, installedPath.lastIndexOf("/"));
      const lower = c.toLowerCase();
      folders.forEach((to, j) => {
        if (i === j) return;
        // Nested folders (a flat plugin and its commands/) are one folder here.
        if (inside(dirs[j], dirs[i]) || inside(dirs[i], dirs[j])) return;
        let hit: string | null = null;
        for (const m of c.matchAll(PATH_TOKEN)) {
          if (!m[1].includes("..")) continue;
          const target = posixResolve(fileDir, m[1]);
          if (target !== "../" && inside(target, dirs[j])) { hit = m[1]; break; }
          const installed = posixResolve(installedDir, m[1]);
          if (installed !== "../" && inside(installed, to.name)) { hit = m[1]; break; }
        }
        if (!hit && dirs[j] && lower.includes(`${dirs[j].toLowerCase()}/`)) hit = `${dirs[j]}/`;
        if (!hit && lower.includes(`skills/${to.name.toLowerCase()}/`)) hit = `skills/${to.name}/`;
        if (!hit) return;
        note(from.name, `${normalizeBundlePath(p)} (names a file of sibling skill ${to.name}: ${hit.slice(0, 60)})`);
        note(to.name, `sibling skill ${from.name} names a file in this folder (${hit.slice(0, 60)})`);
      });
    }
  });

  for (const f of folders) {
    const why = reasons.get(f.name);
    if (f.gate && why) f.gate.notInert = [...(f.gate.notInert ?? []), ...why];
    if (f.gate && gate.blocking.length > 0 && opts.force) f.gate.forced = true;
  }
  const refusal = gate.blocking.length > 0 && !opts.force
    ? `Refusing to install: the skills installed together have blocking findings in ${gate.blocking.length} file(s):\n` +
      `${blockingSummary(gate)}\n  Use --force to install anyway (not recommended).`
    : null;
  return { refusal, reasons, merged: gate };
}
