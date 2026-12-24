// ---------------------------------------------------------------------------
// copyPluginFiltered — shared plugin-to-target copy helper
// ---------------------------------------------------------------------------
// Lifted from src/commands/add.ts so both the `vskill add` command and the
// studio scope-transfer routes (src/studio/routes/*) can consume one
// implementation without creating a commands/ → studio/ dependency.
// ---------------------------------------------------------------------------

import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { ensureFrontmatter } from "../installer/frontmatter.js";
import { isAgentRulesFile } from "../scanner/bundle-scan.js";
import { readLocalBundle } from "./local-bundle.js";
import { ensureRealDirs, writeFileInside } from "../installer/real-dirs.js";
import { UnsafePathError } from "../installer/safe-segment.js";

/**
 * Returns true for .md files that should NOT be installed into an agent's
 * commands directory. Claude Code (and similar agents) register every .md
 * file they find recursively as a slash command, so plugin-internal files
 * must be excluded.
 */
export function shouldSkipFromCommands(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, "/");
  const parts = normalized.split("/");
  const filename = parts[parts.length - 1];

  if (!filename.endsWith(".md")) return false;
  if (parts.length === 1 && filename === "PLUGIN.md") return true;
  if (filename === "README.md") return true;
  if (filename === "FRESHNESS.md") return true;

  if (parts.length > 1 && parts[0].startsWith(".")) return true;

  const internalRootDirs = new Set(["knowledge-base", "lib", "templates", "scripts", "hooks"]);
  if (parts.length > 1 && internalRootDirs.has(parts[0])) return true;

  if (parts[0] === "skills" && parts.length > 2 && filename !== "SKILL.md") {
    // Allow agents/*.md files inside skill directories (skills/{name}/agents/*.md)
    if (parts[2] === "agents" && filename.endsWith(".md")) return false;
    return true;
  }

  return false;
}

/** True for an agent rules file (CLAUDE.md, AGENTS.md, .cursorrules, ...); never copied out of a skill. */
export { isAgentRulesFile };

export interface PluginWriteOptions {
  /** Folder name of the source plugin: the skill name of a root SKILL.md. */
  sourceName: string;
  /** Source-relative paths written with an exec bit; every other file gets 0644. */
  executables?: readonly string[];
  /**
   * The skills folder targetDir sits in: every folder between the two must
   * be real. Without it, targetDir itself must not be a link.
   */
  root?: string;
}

/** Make targetDir a real folder; a link or file there is refused. */
function prepareTarget(targetDir: string, root: string | undefined): void {
  if (root !== undefined) {
    ensureRealDirs(root, targetDir);
    return;
  }
  let st: ReturnType<typeof lstatSync> | null = null;
  try { st = lstatSync(targetDir); } catch { /* not there yet */ }
  if (!st) mkdirSync(targetDir, { recursive: true });
  else if (st.isSymbolicLink() || !st.isDirectory()) throw new UnsafePathError(`Refusing to install into ${targetDir}: it is not a real folder.`);
}

/**
 * Write a plugin's files into an agent's skills folder. `files` is the map
 * the install gate scanned (shared/local-bundle.ts readLocalBundle): the
 * only source of what is written, so a file the gate never received cannot
 * land on disk. Root commands/ and skills/ merge into targetDir. Only a file
 * named SKILL.md becomes SKILL.md (with front matter ensured); no other
 * markdown file is ever promoted. Agent rules files and plugin-internal
 * markdown are never written.
 */
export function writePluginFiltered(files: Readonly<Record<string, string | Uint8Array>>, targetDir: string, opts: PluginWriteOptions): void {
  prepareTarget(targetDir, opts.root);
  const exec = new Set(opts.executables ?? []);
  const root = resolve(targetDir);
  for (const [relPath, content] of Object.entries(files)) {
    const parts = relPath.split("/");
    const entry = parts[parts.length - 1];
    const dirs = parts.slice(0, -1);
    if (parts.some((p) => p === "" || p === "." || p === ".." || p.includes("\\"))) continue;
    if (entry === ".vskill-source.json" || entry === ".vskill-meta.json") continue;
    if (shouldSkipFromCommands(relPath) || isAgentRulesFile(relPath)) continue;
    // Flatten: root-level commands/ and skills/ merge into the target dir. A
    // skill folder under skills/ named like the target merges too (no
    // plugin/plugin/SKILL.md for a single-skill plugin).
    const out = dirs.filter((d, i) =>
      !(i === 0 && (d === "commands" || d === "skills")) &&
      !(i === 1 && dirs[0] === "skills" && d === basename(targetDir)));
    const dir = join(targetDir, ...out);
    const dest = join(dir, entry);
    if (!resolve(dest).startsWith(root + sep)) continue;
    // No linked folder between targetDir and the file; a link at the file is replaced.
    if (entry === "SKILL.md") {
      // As read for the gate; a SKILL.md that is not UTF-8 text is decoded as the copy always did.
      const text = typeof content === "string" ? content : new TextDecoder().decode(content);
      writeFileInside(targetDir, dest, ensureFrontmatter(text, dirs.length > 0 ? dirs[dirs.length - 1] : opts.sourceName), "utf-8");
    } else {
      writeFileInside(targetDir, dest, content);
    }
    chmodSync(dest, exec.has(relPath) ? 0o755 : 0o644);
  }
}

/**
 * Copy a plugin folder into an agent's skills folder: read it once
 * (readLocalBundle: no symbolic links, no version control folders) and
 * write that map (writePluginFiltered).
 */
export function copyPluginFiltered(sourceDir: string, targetDir: string): void {
  const bundle = readLocalBundle(sourceDir);
  writePluginFiltered(bundle.files, targetDir, { sourceName: basename(sourceDir), executables: bundle.executables });
}
