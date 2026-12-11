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

/**
 * Record the agents an install wrote to. When the entry this one replaces
 * already recorded agents, the two lists are merged: copies made for those
 * agents are still on disk. When it replaces an entry without a recorded list
 * (an old lock), the field stays unset: that entry stands for every detected
 * agent and their copies are on disk, so `update` must keep reaching them. An
 * empty `ids` leaves the field unset.
 */
export function withAgents<E extends SkillLockEntry>(
  entry: E,
  ids: Iterable<string>,
  previous?: Pick<SkillLockEntry, "agents">,
): E {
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
