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

type SourceOf = Pick<SkillLockEntry, "agents"> & Partial<Pick<SkillLockEntry, "source" | "sourceSkillPath">>;

/** Whether two entries name one source; an entry that records none says nothing against it. */
function sameSource(a: SourceOf, b: SourceOf): boolean {
  if (a.source && b.source && a.source.toLowerCase() !== b.source.toLowerCase()) return false;
  return !a.sourceSkillPath || !b.sourceSkillPath || a.sourceSkillPath === b.sourceSkillPath;
}

/**
 * 1996: what to tell the user when an install leaves earlier copies as they
 * were: agents the replaced entry named that this install did not write.
 * Null when there are none.
 */
export function earlierCopiesNote(name: string, entry: SkillLockEntry, ids: Iterable<string>, previous?: SkillLockEntry): string | null {
  const wrote = new Set(ids);
  const others = (previous?.agents ?? []).filter((id) => !wrote.has(id));
  if (!previous || others.length === 0) return null;
  if (!sameSource(entry, previous)) {
    return (
      `${name} was installed for ${others.join(", ")} from ${previous.source}. The lockfile now names ${entry.source} for ${[...wrote].join(", ")} only; ` +
      `install it for ${others.join(", ")} too, or delete the earlier copy.`
    );
  }
  const same = entry.bundleSha && previous.bundleSha ? entry.bundleSha === previous.bundleSha : entry.sha === previous.sha;
  return same ? null : `${name} for ${others.join(", ")} still has the earlier version. Install it without --agent to refresh every copy.`;
}

/**
 * Record the agents an install wrote to. When the entry this one replaces
 * already recorded agents, the two lists are merged: copies made for those
 * agents are still on disk. 1996: only when both name the same source; one
 * entry never stands for copies of two sources. When it replaces an entry without a recorded list
 * (an old lock), the field stays unset: that entry stands for every detected
 * agent and their copies are on disk, so `update` must keep reaching them. An
 * empty `ids` leaves the field unset.
 */
export function withAgents<E extends SkillLockEntry>(
  entry: E,
  ids: Iterable<string>,
  previous?: SourceOf,
): E {
  if (previous !== undefined && !sameSource(entry, previous)) previous = undefined;
  if (previous !== undefined && (!Array.isArray(previous.agents) || previous.agents.length === 0)) {
    if (!("agents" in entry)) return entry;
    const { agents: _dropped, ...rest } = entry;
    return rest as E;
  }
  const merged = new Set<string>(Array.isArray(previous?.agents) ? previous.agents : []);
  for (const id of ids) if (id) merged.add(id);
  if (merged.size === 0) return entry;
  return { ...entry, agents: [...merged].sort() };
}

/** Agent ids from agent definitions, for `withAgents`. */
export function agentIds(agents: readonly { id: string }[]): string[] {
  return agents.map((agent) => agent.id);
}
