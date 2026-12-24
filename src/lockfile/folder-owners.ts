// ---------------------------------------------------------------------------
// 1996: which lock entry a skill folder on disk belongs to. A marketplace
// plugin's skills sit in the skills folder under their own names, beside
// single skills, so two entries can come to name one folder. A folder that
// belongs to an entry of another source is never written over; when two
// entries of one repository share a folder, an entry whose copy was replaced
// by one nobody approved is no longer VERIFIED. An older marketplace entry
// that records neither skills nor files may own any folder: it does not stop
// an install, and is not VERIFIED once another entry wrote over one.
// ---------------------------------------------------------------------------

import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { lstatOrNull } from "../installer/real-dirs.js";
import { foldPathCase } from "../installer/safe-segment.js";
import { parseSource } from "../resolvers/source-resolver.js";
import { EVERY_AGENT, isApproved, recordedFiles } from "./entry-agents.js";
import type { SkillLockEntry } from "./types.js";

type Skills = Readonly<Record<string, SkillLockEntry>>;

/** The skills folders of one scope. */
export interface SkillsFolders {
  /** The folders this install writes into. */
  bases: () => readonly string[];
  /** The folder an agent loads skills from, or null for one not known here. */
  baseOf: (agentId: string) => string | null;
  /** The shared `.agents/skills` of the scope. */
  shared: string;
}

/** One folder an install writes. */
export interface WrittenFolder {
  name: string;
  bundleSha?: string;
  files?: readonly string[];
  /** verified-skill.com approved exactly what was written. */
  approved?: boolean;
}

export interface FolderOwner {
  key: string;
  entry: SkillLockEntry;
  /** Where the folder is. */
  path: string;
  written: WrittenFolder;
  /** The entry does not record its folders; this one may be its own. */
  unsure?: true;
}

const isMarketplace = (entry: SkillLockEntry): boolean => !!entry.source?.startsWith("marketplace:");
const topFolders = (files: readonly string[] | undefined): string[] =>
  [...new Set((files ?? []).filter((f) => f.includes("/")).map((f) => f.split("/")[0]))];

/** A `--repo --plugin` install of a plugin named like the skills folder puts its skills straight into it. */
const fillsSkillsFolder = (key: string, entry: SkillLockEntry): boolean => key === "skills" && !!entry.source?.includes("#plugin:");

/** The folders of a skills folder that lock entry `key` fills. */
function entryFolders(key: string, entry: SkillLockEntry): string[] {
  if (fillsSkillsFolder(key, entry)) return topFolders(entry.files);
  if (!isMarketplace(entry)) return [key];
  const skills = entry.skills?.length ? entry.skills : topFolders(entry.files);
  return skills.length > 0 ? skills : [key];
}

/** An older marketplace entry: nothing in it says which folders it wrote. */
const recordsNoFolders = (entry: SkillLockEntry): boolean => isMarketplace(entry) && !entry.skills?.length && !entry.files?.length;

const real = (dir: string): string => {
  try {
    return realpathSync(dir);
  } catch {
    return resolve(dir);
  }
};

/** Whether `entry` was installed into `base`; an agent nobody knows here may have been. */
function installedInto(entry: SkillLockEntry, base: string, at: SkillsFolders): boolean {
  if (!Array.isArray(entry.agents) || entry.agents.length === 0) return true;
  return entry.agents.some((id) => {
    const own = at.baseOf(id);
    if (own === null || real(own) === real(base)) return true;
    // Every agent but Claude Code links to the shared copy of a single skill.
    return !isMarketplace(entry) && id !== "claude-code" && real(at.shared) === real(base);
  });
}

/** The entries other than `self` that already fill one of the folders about to be written. */
export function folderOwners(skills: Skills | undefined, self: string, folders: readonly WrittenFolder[], at: SkillsFolders): FolderOwner[] {
  const byFolder = new Map(folders.map((f) => [foldPathCase(f.name), f]));
  const out: FolderOwner[] = [];
  for (const [key, entry] of Object.entries(skills ?? {})) {
    if (key === self) continue;
    const baseWith = (folder: string) => at.bases().find((b) => lstatOrNull(join(b, folder)) && installedInto(entry, b, at));
    const named = new Set<WrittenFolder>();
    for (const folder of entryFolders(key, entry)) {
      const written = byFolder.get(foldPathCase(folder));
      if (!written) continue;
      named.add(written);
      const base = baseWith(folder);
      if (base) out.push({ key, entry, path: join(base, folder), written });
    }
    if (!recordsNoFolders(entry)) continue;
    for (const written of folders) {
      const base = named.has(written) ? undefined : baseWith(written.name);
      if (base) out.push({ key, entry, path: join(base, written.name), written, unsure: true });
    }
  }
  return out;
}

/** The first entry other than `self` that names `folder`, when one of `bases` holds it: deleting the folder there would take that entry's skill. */
export function claimant(
  skills: Skills | undefined, self: string, folder: string, bases: readonly string[],
  /** Entries that are being removed too: they keep nothing. */
  leaving: ReadonlySet<string> = new Set(),
): FolderOwner | null {
  // No agent is resolved, so an entry counts for every folder: a copy is kept rather than lost.
  return folderOwners(skills, self, [{ name: folder }], { bases: () => bases, baseOf: () => null, shared: "" }).find((o) => !o.unsure && !leaving.has(o.key)) ?? null;
}

/** The repository (or, without one, the source string) an entry comes from. */
function originOf(source: string | undefined): string {
  const parsed = parseSource(source ?? "");
  return "owner" in parsed ? `github:${parsed.owner}/${parsed.repo}`.toLowerCase() : source ?? "";
}

/** Whether two lock sources name one repository (or are the same source). */
export function sameOrigin(a: string | undefined, b: string | undefined): boolean {
  return originOf(a) === originOf(b);
}

/** The first owner that comes from another source than `source`, or null. */
export function foreignOwner(owners: readonly FolderOwner[], source: string): FolderOwner | null {
  return owners.find((o) => !o.unsure && !sameOrigin(o.entry.source, source)) ?? null;
}

/** An installed copy as its lock entry records it, with the entry's name. */
export type HeldCopy = Pick<SkillLockEntry, "tier" | "source" | "scope" | "bundleSha"> & { key?: string };

/**
 * The approved copy that writing `self` from `source` would replace: that of
 * its own entry (a plugin of that name included), else that of another entry
 * of the same repository that holds the folder. An older entry that may own
 * any folder counts only when no entry is named `self`.
 */
export function approvedHolder(skills: Skills | undefined, self: string, source: string, owners: readonly FolderOwner[]): HeldCopy | undefined {
  const own = skills?.[self];
  const held = (entry: SkillLockEntry): boolean => isApproved(entry.tier) && sameOrigin(entry.source, source);
  if (own && held(own)) return { ...own, key: self };
  const owner = owners.find((o) => held(o.entry) && !(o.unsure && own));
  return owner && { ...owner.entry, key: owner.key };
}

/** Why `name` is not installed over a folder of another source. */
export function foreignOwnerMessage(name: string, owner: FolderOwner): string {
  return (
    `Not installing ${name}: ${owner.path} belongs to ${owner.key}, installed from ${owner.entry.source}. ` +
    `Nothing of it was changed. To replace it, run vskill remove ${owner.key} first.`
  );
}

/** The files entry `key` recorded in `folder`, relative to it. */
function filesIn(key: string, entry: SkillLockEntry, folder: string): string[] {
  const files = recordedFiles(entry) ?? [];
  if (!isMarketplace(entry)) {
    if (foldPathCase(key) === foldPathCase(folder)) return files;
    if (!fillsSkillsFolder(key, entry)) return []; // a single skill fills its own folder only
  }
  return files.filter((f) => f.startsWith(`${folder}/`)).map((f) => f.slice(folder.length + 1));
}

/** What earlier installs recorded in `folder`, entry `self` included; undefined when nothing did. */
export function earlierFiles(skills: Skills | undefined, self: string, folder: string, owners: readonly FolderOwner[]): string[] | undefined {
  const own = skills?.[self];
  const files = [
    ...(own ? filesIn(self, own, folder) : []),
    ...owners.filter((o) => o.written.name === folder).flatMap((o) => filesIn(o.key, o.entry, folder)),
  ];
  return files.length > 0 ? [...new Set(files)] : undefined;
}

/**
 * Take VERIFIED from the entries whose folder was just written over with a
 * bundle that is not theirs and not approved. A single skill is also marked
 * stale, so `update` writes its own copy again. An entry that may own the
 * folder loses it whatever was written. With `halfWritten` a single skill
 * that was not VERIFIED is marked stale too. Returns the entries changed.
 */
export function releaseOwners(skills: Record<string, SkillLockEntry>, owners: readonly FolderOwner[], halfWritten = false): string[] {
  const changed = new Set<string>();
  for (const { key, written, unsure } of owners) {
    const entry = skills[key];
    if (!entry || (written.approved && !unsure)) continue;
    const single = !isMarketplace(entry) && !fillsSkillsFolder(key, entry);
    if (!isApproved(entry.tier) && !(halfWritten && single)) continue;
    if (single && entry.bundleSha && entry.bundleSha === written.bundleSha) continue;
    skills[key] = {
      ...entry,
      tier: "UNSCANNED",
      ...(single ? { stale: { agents: [EVERY_AGENT], files: [...new Set([...(entry.stale?.files ?? []), ...(written.files ?? [])])].sort() } } : {}),
    };
    changed.add(key);
  }
  return [...changed];
}

/**
 * Installing `self` failed after its folder was changed: neither its own
 * entry nor one that shares the folder stays VERIFIED or up to date.
 * Returns the entries changed.
 */
export function releaseHalfWritten(
  skills: Record<string, SkillLockEntry>, self: string, owners: readonly FolderOwner[], files: readonly string[] | undefined,
): string[] {
  const written: WrittenFolder = { name: self, files };
  const own = skills[self];
  const ownsFolder = own && entryFolders(self, own).some((f) => foldPathCase(f) === foldPathCase(self));
  return releaseOwners(skills, [
    ...(ownsFolder ? [{ key: self, entry: own, path: "", written }] : []),
    ...owners.map((o) => ({ ...o, written })),
  ], true);
}

/** What to tell the user about releaseOwners. */
export function releasedNote(name: string, released: readonly string[], owners: readonly FolderOwner[] = []): string | null {
  const unsure = released.filter((key) => owners.every((o) => o.key !== key || o.unsure) && owners.some((o) => o.key === key));
  if (unsure.length > 0) {
    const sure = releasedNote(name, released.filter((key) => !unsure.includes(key)));
    return `${sure ? `${sure} ` : ""}The lockfile does not say which skill folders ${unsure.join(", ")} installed, and ${name} wrote over one that may be among them, ` +
      `so ${unsure.length === 1 ? "it is" : "they are"} recorded as UNSCANNED now. Install ${unsure.length === 1 ? "it" : "them"} again to go back.`;
  }
  if (released.length === 0) return null;
  return `${name} replaced a skill folder of ${released.join(", ")} with a copy that is not approved, so ${released.length === 1 ? "it is" : "they are"} recorded as UNSCANNED now. Install ${released.length === 1 ? "it" : "them"} again to go back.`;
}
