// ---------------------------------------------------------------------------
// 1996: which of the selected agents an install really reached. An agent
// whose folder or config was refused is named, left out of the lockfile, and
// makes the run exit 1 even when other agents were installed.
// ---------------------------------------------------------------------------

import { installSkillToAgents, type InstallToAgentsOptions } from "../installer/multi-install.js";
import type { AgentDefinition } from "../agents/agents-registry.js";
import { dim, yellow } from "../utils/output.js";
import { raiseExitCode } from "./exit-code.js";

function reportRefusedAgent(agent: { displayName: string }, reason: string): void {
  console.error(yellow(`Failed to install to ${agent.displayName}: `) + dim(reason));
  raiseExitCode(1);
}

/** installSkillToAgents, with the agents that were installed. */
export function installForAgents(opts: InstallToAgentsOptions): { written: string[]; installed: AgentDefinition[] } {
  const refused = new Set<string>();
  const written = installSkillToAgents({
    ...opts,
    onAgentRefused: (agent, reason) => {
      refused.add(agent.id);
      reportRefusedAgent(agent, reason);
    },
  });
  return { written, installed: opts.agents.filter((a) => !refused.has(a.id)) };
}

/**
 * Write one copy per install base and say which agents got it. Agents that
 * share a base (the readers of `.agents/skills`) share its copy, and its
 * refusal. `write` returns the folder it wrote.
 */
export function installPerBase<A extends { displayName: string }>(
  agents: readonly A[],
  baseOf: (agent: A) => string,
  write: (base: string) => string,
): { installed: A[]; locations: string[] } {
  const done = new Map<string, { dir: string } | { error: string }>();
  const installed: A[] = [];
  const locations: string[] = [];
  for (const agent of agents) {
    const base = baseOf(agent);
    let outcome = done.get(base);
    if (!outcome) {
      try {
        outcome = { dir: write(base) };
      } catch (err) {
        outcome = { error: (err as Error).message };
      }
      done.set(base, outcome);
    }
    if ("error" in outcome) {
      reportRefusedAgent(agent, outcome.error);
      continue;
    }
    installed.push(agent);
    locations.push(`${agent.displayName}: ${outcome.dir}`);
  }
  return { installed, locations };
}
