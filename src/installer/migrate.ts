// ---------------------------------------------------------------------------
// Migrate stale flat .md skill files to {name}/SKILL.md subdirectory structure
// ---------------------------------------------------------------------------

import {
  readdirSync,
  readFileSync,
  unlinkSync,
  rmSync,
  existsSync,
  lstatSync,
} from "node:fs";
import { join, basename, dirname } from "node:path";
import { ensureFrontmatter } from "./frontmatter.js";
import { assertRealDirs, lstatOrNull, writeFileInside } from "./real-dirs.js";
import { strictText } from "../shared/strict-text.js";

/**
 * 1996: why `skillsDir` must not be rewritten, or null. With `root` (the
 * project), every folder from it down must be real; without it, skillsDir
 * itself must be.
 */
function linkedSkillsDir(skillsDir: string, root: string | undefined): string | null {
  try {
    assertRealDirs(root ?? dirname(skillsDir), skillsDir);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

export interface MigrationResult {
  migratedCount: number;
  removedCount: number;
  errors: string[];
}

export interface NamingResult {
  renamedCount: number;
  errors: string[];
}

/**
 * Scan a skill directory for stale flat .md files and restructure them.
 *
 * For each `{name}.md` file found at the root level of skillsDir:
 *   1. If `{name}/SKILL.md` already exists -- delete the flat file (dedup)
 *   2. If `{name}/SKILL.md` does NOT exist -- create the subdirectory,
 *      move the content to `{name}/SKILL.md`, run ensureFrontmatter(), delete the flat file
 *
 * Also recurses one level into subdirectories (e.g., sw/) to handle
 * nested stale files like `sw/pm.md` -> `sw/pm/SKILL.md`.
 *
 * Skips: symlinks, directories, files not matching *.md, SKILL.md itself.
 */
export function migrateStaleSkillFiles(
  skillsDir: string,
  opts: { root?: string } = {},
): MigrationResult {
  const result: MigrationResult = {
    migratedCount: 0,
    removedCount: 0,
    errors: [],
  };

  if (!existsSync(skillsDir)) return result;
  const linked = linkedSkillsDir(skillsDir, opts.root);
  if (linked) {
    result.errors.push(linked);
    return result;
  }

  // Process top-level stale files
  migrateDirLevel(skillsDir, result);

  // Process one level of subdirectories (e.g., sw/)
  let entries: string[];
  try {
    entries = readdirSync(skillsDir);
  } catch (err) {
    result.errors.push(`Could not read skills directory ${skillsDir}: ${err instanceof Error ? err.message : String(err)}`);
    return result;
  }

  for (const entry of entries) {
    const entryPath = join(skillsDir, entry);
    try {
      const stat = lstatSync(entryPath);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        migrateDirLevel(entryPath, result);
      }
    } catch {
      // Skip unreadable entries (binary files, permission edge cases)
    }
  }

  return result;
}

/** Agent rules files: never turned into SKILL.md. */
const AGENT_RULES_MD = new Set(["claude.md", "agents.md", "gemini.md", "copilot-instructions.md"]);

/** Files to skip when looking for skill content candidates. */
const SKIP_FILES = new Set([
  "README.md",
  "CHANGELOG.md",
  "LICENSE.md",
  "FRESHNESS.md",
  "PLUGIN.md",
]);

/**
 * Post-install enforcement: ensure every skill subdirectory has a SKILL.md file.
 *
 * For each subdirectory in skillsDir:
 *   - If SKILL.md already exists → skip (idempotent)
 *   - Collect .md files, excluding skip-list (README, CHANGELOG, etc.)
 *   - If candidates exist, sort alphabetically, take first → rename to SKILL.md with frontmatter
 *
 * Also recurses one level into namespace directories (e.g., sw/).
 *
 * A directory that already holds SKILL.md is a skill, never a namespace:
 * its subfolders (references/, scripts/, assets/) are the skill's own files
 * and are never searched, so references/guide.md is not renamed to SKILL.md.
 */
export interface SkillMdNamingOptions {
  /**
   * Only fix the case of a file already named SKILL.md (`skill.md`,
   * `Skill.md`). Install and update paths use this: they never promote any
   * other markdown file to SKILL.md.
   */
  caseOnly?: boolean;
  /** The project root: every folder from it down to the skills folder must be real. */
  root?: string;
}

export function ensureSkillMdNaming(skillsDir: string, opts: SkillMdNamingOptions = {}): NamingResult {
  const result: NamingResult = { renamedCount: 0, errors: [] };

  if (!existsSync(skillsDir)) return result;
  const linked = linkedSkillsDir(skillsDir, opts.root);
  if (linked) {
    result.errors.push(linked);
    return result;
  }
  if (lstatOrNull(join(skillsDir, "SKILL.md"))) return result;

  enforceSkillMdInDir(skillsDir, result, opts);

  // Recurse one level for namespace dirs (e.g., sw/)
  let entries: string[];
  try {
    entries = readdirSync(skillsDir);
  } catch (err) {
    result.errors.push(`Could not read skills directory ${skillsDir}: ${err instanceof Error ? err.message : String(err)}`);
    return result;
  }

  for (const entry of entries) {
    const entryPath = join(skillsDir, entry);
    try {
      const stat = lstatSync(entryPath);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory() && !lstatOrNull(join(entryPath, "SKILL.md"))) {
        enforceSkillMdInDir(entryPath, result, opts);
      }
    } catch {
      // Skip unreadable entries
    }
  }

  return result;
}

/**
 * Enforce SKILL.md naming in subdirectories of a single directory level.
 */
function enforceSkillMdInDir(dir: string, result: NamingResult, opts: SkillMdNamingOptions = {}): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (err) {
    result.errors.push(`Could not read directory ${dir}: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  for (const entry of entries) {
    const entryPath = join(dir, entry);
    try {
      const stat = lstatSync(entryPath);
      if (stat.isSymbolicLink()) continue;
      if (!stat.isDirectory()) continue;
    } catch {
      continue;
    }

    // This is a skill subdirectory — check if it has SKILL.md
    const skillMdPath = join(entryPath, "SKILL.md");
    if (lstatOrNull(skillMdPath)) continue; // Already correct, or a link that is not ours

    // Look for .md candidate files to rename
    let subEntries: string[];
    try {
      subEntries = readdirSync(entryPath);
    } catch {
      continue;
    }

    const candidates = subEntries
      .filter((f) => (opts.caseOnly ? f.toLowerCase() === "skill.md" : f.endsWith(".md") && !SKIP_FILES.has(f)))
      .filter((f) => !AGENT_RULES_MD.has(f.toLowerCase()))
      .sort();

    if (candidates.length === 0) continue;

    const winner = candidates[0];
    const winnerPath = join(entryPath, winner);

    try {
      const stat = lstatSync(winnerPath);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;

      const content = strictText(readFileSync(winnerPath), winnerPath);
      const skillName = basename(entryPath);
      writeFileInside(entryPath, skillMdPath, ensureFrontmatter(content, skillName));
      unlinkSync(winnerPath);

      // Remove remaining non-skip .md candidates (they're duplicates)
      for (let i = 1; i < candidates.length; i++) {
        try {
          unlinkSync(join(entryPath, candidates[i]));
        } catch (err) {
          result.errors.push(`Could not remove duplicate ${candidates[i]} in ${entryPath}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      result.renamedCount++;
    } catch (err) {
      result.errors.push(
        `Failed to enforce SKILL.md in ${entryPath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

/**
 * Remove stale double-nested skill directories left by pre-fix installations.
 *
 * Before the double-nesting fix (ec19dde, 2026-03-18), installing a plugin
 * whose single skill shared its name would create:
 *   {skillsDir}/{name}/{name}/SKILL.md   (incorrect)
 * instead of:
 *   {skillsDir}/{name}/SKILL.md           (correct)
 *
 * When called AFTER writing the correct SKILL.md, this function detects and
 * removes the stale nested directory.
 *
 * @param skillDir  The directory that should contain SKILL.md directly,
 *                  e.g. `~/.claude/skills/nanobanana/`
 */
export function cleanStaleNesting(skillDir: string): void {
  if (linkedSkillsDir(skillDir, undefined)) return;
  const name = basename(skillDir);
  const nested = join(skillDir, name);
  try {
    const stat = lstatSync(nested);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return;
    // Only remove the nested dir when the parent already has the correct SKILL.md
    if (existsSync(join(skillDir, "SKILL.md"))) {
      rmSync(nested, { recursive: true, force: true });
    }
  } catch {
    // Nested dir doesn't exist — nothing to clean
  }
}

/**
 * Migrate stale flat .md files within a single directory level.
 */
function migrateDirLevel(dir: string, result: MigrationResult): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (err) {
    result.errors.push(`Could not read directory ${dir}: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  for (const entry of entries) {
    // Only process .md files
    if (!entry.endsWith(".md")) continue;
    // Skip SKILL.md itself — it's not a stale file
    if (entry === "SKILL.md") continue;

    const filePath = join(dir, entry);

    try {
      const stat = lstatSync(filePath);
      // Skip symlinks
      if (stat.isSymbolicLink()) continue;
      // Skip directories (shouldn't match .md but guard anyway)
      if (!stat.isFile()) continue;
    } catch {
      continue;
    }

    // Derive skill name: "frontend-design.md" -> "frontend-design"
    const skillName = basename(entry, ".md");
    const targetDir = join(dir, skillName);
    const targetSkillMd = join(targetDir, "SKILL.md");

    try {
      assertRealDirs(dir, targetDir);
      if (existsSync(targetSkillMd)) {
        // Both exist — remove stale flat file, preserve existing SKILL.md
        unlinkSync(filePath);
        result.removedCount++;
      } else {
        // Migrate: read content, create subdir, write SKILL.md with frontmatter
        const content = strictText(readFileSync(filePath), filePath);
        const withFrontmatter = ensureFrontmatter(content, skillName);
        writeFileInside(dir, targetSkillMd, withFrontmatter);
        unlinkSync(filePath);
        result.migratedCount++;
      }
    } catch (err) {
      result.errors.push(
        `Failed to migrate ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
