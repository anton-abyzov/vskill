// ---------------------------------------------------------------------------
// 1792: which agents a lock entry was installed for.
//
// `SkillLockEntry.agents` is optional. Entries written before it existed (or
// by an older vskill) carry no list; they keep today's behaviour: every
// detected agent is a target. Entries that carry a list keep to it, so a
// skill installed with `--agent claude-code` stays Claude Code only on
// `vskill update`.
// ---------------------------------------------------------------------------
import type { SkillLockEntry } from "./types.js";

/**
 * The agents to act on for one entry: `detected` narrowed to the entry's
 * recorded agents. Without a recorded list (old locks), `detected` as is.
 */
export function entryAgents<T extends { id: string }>(
  entry: Pick<SkillLockEntry, "agents"> | undefined,
  detected: readonly T[],
): T[] {
  const recorded = entry?.agents;
  if (!Array.isArray(recorded) || recorded.length === 0) return [...detected];
  const wanted = new Set(recorded);
  return detected.filter((agent) => wanted.has(agent.id));
}

/** `stale.agents` when it is not known which agents hold an earlier copy. */
export const EVERY_AGENT = "*";

const APPROVED: ReadonlySet<string> = new Set(["VERIFIED", "CERTIFIED"]);
export const isApproved = (tier: string | undefined): boolean => !!tier && APPROVED.has(tier);

/** An agent as detected on this machine. */
export type KnownAgent = { id: string; readsSharedSkills?: { project?: boolean; global?: boolean } };

type SourceOf = Pick<SkillLockEntry, "agents"> & Partial<SkillLockEntry>;

/** The branch the user chose for an entry; "" when it follows the default. */
const chosenRef = (e: SourceOf): string => (e.sourceRefExplicit ? e.sourceBranch ?? "" : "");

/** Whether two entries name one source; an entry that records none says nothing against it. */
function sameSource(a: SourceOf, b: SourceOf): boolean {
  if (a.source && b.source && a.source.toLowerCase() !== b.source.toLowerCase()) return false;
  if (chosenRef(a) !== chosenRef(b)) return false;
  return !a.sourceSkillPath || !b.sourceSkillPath || a.sourceSkillPath === b.sourceSkillPath;
}

function sameContent(a: SourceOf, b: SourceOf): boolean {
  if (a.bundleSha || b.bundleSha) return a.bundleSha === b.bundleSha;
  return !!a.sha && a.sha === b.sha;
}

/** The agents of `previous` whose copy an install for `ids` did not write; readers of one shared folder share its copy. */
function otherAgents(ids: Iterable<string>, previous: SourceOf, scope: string | undefined, known?: readonly KnownAgent[]): string[] {
  const wrote = new Set(ids);
  const reads = (id: string): boolean =>
    known?.find((a) => a.id === id)?.readsSharedSkills?.[scope === "user" ? "global" : "project"] === true;
  const wroteShared = [...wrote].some(reads);
  const listed = previous.agents?.length ? previous.agents : known ? known.map((a) => a.id) : [EVERY_AGENT];
  return listed.filter((id) => !wrote.has(id) && !(wroteShared && reads(id)));
}

/** The agents left with a copy that is not what `entry` records. */
function staleAgents(entry: SourceOf, ids: Iterable<string>, previous: SourceOf, known?: readonly KnownAgent[]): string[] {
  const before = previous.stale?.agents ?? [];
  const same = sameContent(entry, previous);
  return otherAgents(ids, previous, entry.scope, known).filter((id) => !same || before.includes(id) || before.includes(EVERY_AGENT));
}

/** Every file a copy of this entry may hold: the recorded ones and those of stale copies. */
export function recordedFiles(entry: Pick<SkillLockEntry, "files" | "stale"> | undefined): string[] | undefined {
  if (!entry?.stale?.files?.length) return entry?.files;
  return [...new Set([...(entry.files ?? []), ...entry.stale.files])];
}

/** Whether one of `targets` holds an earlier copy than the entry records, so an unchanged source still has to be written. */
export function hasStaleCopy(entry: Pick<SkillLockEntry, "stale">, targets: readonly { id?: string }[]): boolean {
  const stale = entry.stale?.agents ?? [];
  return stale.includes(EVERY_AGENT) ? targets.length > 0 : targets.some((t) => stale.includes(t.id ?? ""));
}

/**
 * 1996: what to tell the user when an install leaves earlier copies as they
 * were: agents the replaced entry named that this install did not write.
 * Null when there are none.
 */
export function earlierCopiesNote(
  name: string, entry: SkillLockEntry, ids: Iterable<string>, previous?: SkillLockEntry, known?: readonly KnownAgent[],
): string | null {
  if (!previous?.agents?.length) return null;
  const wrote = [...new Set(ids)];
  if (!sameSource(entry, previous)) {
    const others = otherAgents(wrote, previous, entry.scope, known).join(", ");
    const from = (e: SkillLockEntry): string => `${e.source}${chosenRef(e) ? ` (${chosenRef(e)})` : ""}`;
    return others && (
      `${name} was installed for ${others} from ${from(previous)}. The lockfile now names ${from(entry)} for ${wrote.join(", ")} only; ` +
      `install it for ${others} too, or delete the earlier copy.`
    ) || null;
  }
  const stale = staleAgents(entry, wrote, previous, known);
  return stale.length === 0 ? null : `${name} for ${stale.join(", ")} still has the earlier version. Install it without --agent to refresh every copy.`;
}

/**
 * Record the agents an install wrote to. When the entry this one replaces
 * already recorded agents, the two lists are merged: copies made for those
 * agents are still on disk. 1996: only when both name the same source; one
 * entry never stands for copies of two sources. When it replaces an entry without a recorded list
 * (an old lock), the field stays unset: that entry stands for every detected
 * agent and their copies are on disk, so `update` must keep reaching them. An
 * empty `ids` leaves the field unset.
 *
 * 1996: agents left with an earlier copy are named in `stale`, and the entry
 * is VERIFIED only when that copy was approved too. `known` are the detected
 * agents; without them an old entry's other copies count as any agent's.
 */
export function withAgents<E extends SkillLockEntry>(
  entry: E,
  ids: Iterable<string>,
  previous?: SourceOf,
  known?: readonly KnownAgent[],
): E {
  const wrote = [...ids];
  if (previous !== undefined && !sameSource(entry, previous)) previous = undefined;
  if (entry.stale) {
    const { stale: _settled, ...rest } = entry;
    entry = rest as E;
  }
  const stale = previous && wrote.length > 0 ? staleAgents(entry, wrote, previous, known) : [];
  if (stale.length > 0) {
    const files = (recordedFiles(previous as SkillLockEntry) ?? []).filter((f) => !entry.files?.includes(f)).sort();
    const covered = !isApproved(entry.tier) || isApproved(previous!.tier);
    entry = { ...entry, ...(covered ? {} : { tier: "UNSCANNED" }), stale: { agents: stale, files } };
  }
  if (previous !== undefined && (!Array.isArray(previous.agents) || previous.agents.length === 0)) {
    if (!("agents" in entry)) return entry;
    const { agents: _dropped, ...rest } = entry;
    return rest as E;
  }
  const merged = new Set<string>(Array.isArray(previous?.agents) ? previous.agents : []);
  for (const id of wrote) if (id) merged.add(id);
  if (merged.size === 0) return entry;
  return { ...entry, agents: [...merged].sort() };
}

/** Agent ids from agent definitions, for `withAgents`. */
export function agentIds(agents: readonly { id: string }[]): string[] {
  return agents.map((agent) => agent.id);
}
