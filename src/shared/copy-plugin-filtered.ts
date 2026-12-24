// ---------------------------------------------------------------------------
// copyPluginFiltered — shared plugin-to-target copy helper
// ---------------------------------------------------------------------------
// Lifted from src/commands/add.ts so both the `vskill add` command and the
// studio scope-transfer routes (src/studio/routes/*) can consume one
// implementation without creating a commands/ → studio/ dependency.
// ---------------------------------------------------------------------------

import { chmodSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { ensureFrontmatter } from "../installer/frontmatter.js";
import { isAgentRulesFile } from "../scanner/bundle-scan.js";
import { readLocalBundle } from "./local-bundle.js";
import { assertRealDirs, ensureRealDirs, writeFileInside } from "../installer/real-dirs.js";
import { pathCollision, UnsafePathError } from "../installer/safe-segment.js";
import { NotTextError } from "./strict-text.js";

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
   * The project root, or the skills folder targetDir sits in: every folder
   * between the two must be real. Without it, targetDir itself must not be a link.
   */
  root?: string;
  /** Delete what is at targetDir first, once every check passed. A link there is unlinked, never followed. */
  replace?: boolean;
  /** Called before the first change at targetDir, once every check passed. */
  onWrite?: () => void;
}

/** One file of a plugin copy: where it comes from and where it lands. */
interface PlannedFile {
  /** Path in the source plugin. */
  source: string;
  /** Path relative to targetDir. */
  rel: string;
  content: string | Uint8Array;
}

/**
 * What writePluginFiltered writes for `files`, touching nothing. Throws
 * NotTextError when a SKILL.md or a commands/*.md is not UTF-8 text: the
 * gate cannot read it as the text an agent would.
 */
export function planPluginFiles(files: Readonly<Record<string, string | Uint8Array>>, targetDir: string): PlannedFile[] {
  const root = resolve(targetDir);
  const plan: PlannedFile[] = [];
  for (const [relPath, content] of Object.entries(files)) {
    const parts = relPath.split("/");
    const entry = parts[parts.length - 1];
    const dirs = parts.slice(0, -1);
    if (parts.some((p) => p === "" || p === "." || p === ".." || p.includes("\\"))) continue;
    if (entry === ".vskill-source.json" || entry === ".vskill-meta.json") continue;
    if (shouldSkipFromCommands(relPath) || isAgentRulesFile(relPath)) continue;
    if (typeof content !== "string" && (entry === "SKILL.md" || isCommandFile(relPath))) throw new NotTextError(relPath);
    // Flatten: root-level commands/ and skills/ merge into the target dir. A
    // skill folder under skills/ named like the target merges too (no
    // plugin/plugin/SKILL.md for a single-skill plugin).
    const out = dirs.filter((d, i) =>
      !(i === 0 && (d === "commands" || d === "skills")) &&
      !(i === 1 && dirs[0] === "skills" && d === basename(targetDir)));
    const rel = [...out, entry].join("/");
    if (!resolve(targetDir, rel).startsWith(root + sep)) continue;
    plan.push({ source: relPath, rel, content });
  }
  // 1996: merging commands/ and skills/ must not let one file replace another.
  const byRel = new Map<string, PlannedFile>();
  for (const f of plan) {
    const same = byRel.get(f.rel);
    if (same && !Buffer.from(same.content).equals(Buffer.from(f.content))) {
      throw new UnsafePathError(`Refusing to write ${same.source} and ${f.source} to one file ${f.rel}.`);
    }
    byRel.set(f.rel, f);
  }
  const clash = pathCollision(byRel.keys());
  if (clash) throw new UnsafePathError(`Refusing to write ${clash[0]} and ${clash[1]}: they collide on a case-insensitive filesystem.`);
  return plan;
}

function isCommandFile(relPath: string): boolean {
  return relPath.startsWith("commands/") && relPath.endsWith(".md");
}

/** True when a plan holds at least one SKILL.md or commands/*.md: something an agent loads. */
export function hasSkillOrCommand(plan: readonly PlannedFile[]): boolean {
  return plan.some((f) => f.source === "SKILL.md" || f.source.endsWith("/SKILL.md") || isCommandFile(f.source));
}

/**
 * Write a plugin's files into an agent's skills folder. `files` is the map
 * the install gate scanned (shared/local-bundle.ts readLocalBundle): the
 * only source of what is written, so a file the gate never received cannot
 * land on disk. Root commands/ and skills/ merge into targetDir. Only a file
 * named SKILL.md becomes SKILL.md (with front matter ensured); no other
 * markdown file is ever promoted. Agent rules files and plugin-internal
 * markdown are never written. Everything is checked before the first
 * change. Returns the paths written, relative to targetDir, sorted.
 */
export function writePluginFiltered(files: Readonly<Record<string, string | Uint8Array>>, targetDir: string, opts: PluginWriteOptions): string[] {
  const plan = planPluginFiles(files, targetDir);
  const root = opts.root ?? dirname(targetDir);
  if (opts.replace) {
    assertRealDirs(root, dirname(targetDir));
    opts.onWrite?.();
    rmSync(targetDir, { recursive: true, force: true });
  }
  ensureRealDirs(root, targetDir);
  opts.onWrite?.();
  const exec = new Set(opts.executables ?? []);
  for (const { source, rel, content } of plan) {
    const dest = join(targetDir, rel);
    // No linked folder between targetDir and the file; a link at the file is replaced.
    if (typeof content === "string" && basename(rel) === "SKILL.md") {
      const dirs = source.split("/").slice(0, -1);
      writeFileInside(targetDir, dest, ensureFrontmatter(content, dirs[dirs.length - 1] ?? opts.sourceName), "utf-8");
    } else {
      writeFileInside(targetDir, dest, content);
    }
    chmodSync(dest, exec.has(source) ? 0o755 : 0o644);
  }
  return [...new Set(plan.map((f) => f.rel))].sort();
}

/**
 * Copy a plugin folder into an agent's skills folder: read it once
 * (readLocalBundle: no symbolic links, no version control folders) and
 * write that map (writePluginFiltered).
 */
export function copyPluginFiltered(sourceDir: string, targetDir: string, opts: Pick<PluginWriteOptions, "root" | "replace"> = {}): void {
  const bundle = readLocalBundle(sourceDir);
  writePluginFiltered(bundle.files, targetDir, { sourceName: basename(sourceDir), executables: bundle.executables, ...opts });
}
