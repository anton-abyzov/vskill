// ---------------------------------------------------------------------------
// Lockfile migration — normalize legacy entries on read
// ---------------------------------------------------------------------------

import { escapesFolder } from "../installer/safe-segment.js";
import type { SkillLockEntry, VskillLock } from "./types.js";

/**
 * Migrate a single lock entry.
 * - Replaces empty or "0.0.0" versions with "1.0.0".
 * - Returns a new object (no mutation).
 */
export function migrateLockEntry(entry: SkillLockEntry): SkillLockEntry {
  const version =
    !entry.version || entry.version === "0.0.0" ? "1.0.0" : entry.version;

  // Normalize tier values from external tools (e.g., specweave migration uses "free")
  const validTiers = ["CERTIFIED", "VERIFIED", "SCANNED", "UNSCANNED"];
  const tier = validTiers.includes(entry.tier) ? entry.tier : "VERIFIED";

  return { ...entry, version, tier };
}

/**
 * 1996: an empty name-keyed map without a prototype, so a name such as
 * `toString` reads as absent instead of an inherited Object method.
 */
export function nameMap<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

const warnedNames = new Set<string>();

/**
 * Migrate an entire lockfile, applying migrateLockEntry to every skill.
 * 1996: a skill name is joined to folders that are rewritten and deleted, so
 * an entry whose name would leave its folder (`../x`) is dropped.
 * Returns a new VskillLock (no mutation).
 */
export function migrateLock(lock: VskillLock): VskillLock {
  const skills = nameMap<SkillLockEntry>();
  for (const [name, entry] of Object.entries(lock.skills)) {
    if (escapesFolder(name)) {
      if (!warnedNames.has(name)) console.warn(`[vskill] Ignoring lockfile entry ${JSON.stringify(name).slice(0, 80)}: not a skill name.`);
      warnedNames.add(name);
      continue;
    }
    skills[name] = migrateLockEntry(entry);
  }
  return { ...lock, skills };
}
