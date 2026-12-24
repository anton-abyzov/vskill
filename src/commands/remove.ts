// ---------------------------------------------------------------------------
// vskill remove -- remove an installed skill from all agents
// ---------------------------------------------------------------------------

import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { resolveTilde } from "../utils/paths.js";
import { detectInstalledAgents } from "../agents/agents-registry.js";
import { agentGlobalInstallDirs } from "../agents/global-dirs.js";
import { readLockfile, removeSkillFromLock } from "../lockfile/index.js";
import { resolveLocalSkillRoot } from "../lockfile/local-root.js";
import { claimant } from "../lockfile/folder-owners.js";
import { claudePluginUninstall } from "../utils/claude-plugin.js";
import { isPluginEnabled } from "../settings/index.js";
import {
  buildPerAgentReport,
  resolvePluginId,
} from "../lib/skill-lifecycle.js";
import { assertSkillsRoot, linksToSharedSkills, removeSkillFolder } from "../installer/installed-files.js";
import { raiseExitCode } from "./exit-code.js";
import { bold, green, red, yellow, dim } from "../utils/output.js";

interface RemoveOptions {
  global?: boolean;
  local?: boolean;
  force?: boolean;
  /** 0724 T-007: structured JSON output (matches enable/disable shape). */
  json?: boolean;
}

async function confirm(message: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(`${message} (y/N): `, (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase() === "y");
    });
  });
}

export async function removeCommand(
  skillName: string,
  opts: RemoveOptions,
): Promise<void> {
  // Read lockfile to check if skill exists
  const globalAgentsRoot = resolveTilde("~/.agents");
  const projectRoot = resolveLocalSkillRoot();
  const lock = readLockfile(opts.global ? globalAgentsRoot : projectRoot);
  const projectEntry = opts.global ? undefined : lock?.skills[skillName];
  const globalLock = opts.local ? null : opts.global ? lock : readLockfile(globalAgentsRoot);
  let globalEntry = globalLock?.skills[skillName];
  let globalLockRoot = globalAgentsRoot;
  if (!opts.local && !globalEntry) {
    const legacyRoot = dirname(globalAgentsRoot);
    globalEntry = readLockfile(legacyRoot)?.skills[skillName];
    if (globalEntry) globalLockRoot = legacyRoot;
  }
  const skillEntry = projectEntry ?? globalEntry;

  if (!skillEntry && !opts.force) {
    console.error(
      red(`Skill "${skillName}" not found in lockfile.\n`) +
        dim("Use --force to attempt removal anyway."),
    );
    process.exit(1);
  }

  // Detect installed agents
  const agents = await detectInstalledAgents();

  // 1996: every folder below is deleted, so one that another entry (a plugin
  // that installed a skill of this name) also names is not this entry's to delete.
  const claimed =
    (opts.global ? null : claimant(lock?.skills, skillName, skillName, [
      ...agents.map((a) => join(projectRoot, a.localSkillsDir)), join(projectRoot, ".agents", "skills"),
    ])) ??
    (opts.local ? null : [globalAgentsRoot, dirname(globalAgentsRoot)].map((root) => claimant(readLockfile(root)?.skills, skillName, skillName, [
      ...agents.flatMap((a) => agentGlobalInstallDirs(a, resolveTilde)), join(globalAgentsRoot, "skills"),
    ])).find((o) => o !== null) ?? null);
  if (claimed) {
    console.error(
      red(`Not removing ${skillName}: ${claimed.path} also belongs to ${claimed.key}, installed from ${claimed.entry.source}. Nothing was removed.\n`) +
        dim(`Run vskill remove ${claimed.key} first, then remove ${skillName}.`),
    );
    process.exit(1);
    return;
  }

  // Confirmation prompt
  if (!opts.force) {
    const yes = await confirm(
      `Remove skill ${bold(skillName)} from all agents?`,
    );
    if (!yes) {
      console.log(dim("Cancelled."));
      return;
    }
  }

  let removedCount = 0;
  const removedFrom: string[] = [];
  // F5: track which agents actually had files deleted so the per-agent
  // report can say "removed" instead of "not-applicable" for them.
  const removedAgentIds = new Set<string>();

  // Scopes (true: user level) with a folder that could not be removed.
  const failed = new Set<boolean>();

  const canonicalDirs = new Set([
    join(projectRoot, ".agents", "skills", skillName),
    join(globalAgentsRoot, "skills", skillName),
  ]);

  for (const agent of agents) {
    const paths: Array<{ label: string; skillsDir: string; global: boolean }> = [];

    if (!opts.global) {
      // Local dirs
      paths.push({
        label: `${agent.displayName} (local)`,
        skillsDir: join(projectRoot, agent.localSkillsDir),
        global: false,
      });
    }

    if (!opts.local) {
      // Global dirs. 0894: every dir vskill may have installed into for this
      // agent (Antigravity's legacy ~/.gemini/antigravity/skills included).
      for (const globalDir of agentGlobalInstallDirs(agent, resolveTilde)) {
        paths.push({
          label: `${agent.displayName} (global)`,
          skillsDir: globalDir,
          global: true,
        });
      }
    }

    for (const { label, skillsDir, global } of paths) {
      // 0894: an agent whose skills dir IS the shared .agents/skills folder
      // (Codex) is handled by the canonical-store cleanup below, which keeps
      // the lockfile guard and reports every shared-reader agent.
      if (canonicalDirs.has(join(skillsDir, skillName))) continue;
      // A link left dangling (its target already gone) is removed too.
      try {
        if (!removeSkillFolder(skillsDir, skillName, { global, projectRoot })) continue;
        removedFrom.push(label);
        removedCount++;
        removedAgentIds.add(agent.id);
      } catch (err) {
        console.error(
          yellow(`Failed to remove from ${label}: `) +
            dim((err as Error).message),
        );
        raiseExitCode(1);
        failed.add(global);
      }
    }
  }

  // The project's shared folder is removed after the entry (below), so a
  // linked one must be found first.
  if (!opts.global) {
    try {
      assertSkillsRoot(join(projectRoot, ".agents", "skills"), { global: false, projectRoot }, "remove");
    } catch (err) {
      console.error(yellow("Failed to remove canonical store (project): ") + dim((err as Error).message));
      raiseExitCode(1);
      failed.add(false);
    }
  }

  // Update lockfile. A scope with a folder that could not be removed keeps
  // its entry (and its shared copy, below): the skill is still installed.
  if (projectEntry && !failed.has(false)) {
    removeSkillFromLock(skillName, projectRoot);
  }

  // F5: clean up the canonical .agents/skills/<name> payload that
  // installSymlink() writes. The loop above only deletes per-agent
  // copies/symlinks — without this, the canonical store (the symlink
  // target) is stranded on disk forever.
  if (!opts.local && globalEntry && !failed.has(true)) {
    // Global installs keep their lockfile at ~/.agents/vskill.lock; drop the
    // entry there too since the loop above deleted the global agent files.
    removeSkillFromLock(skillName, globalLockRoot);
  }

  const canonicalTargets: Array<{ label: string; skillsDir: string; lockDir?: string; global: boolean }> = [];
  if (!opts.global) {
    canonicalTargets.push({
      label: "canonical store (project)",
      skillsDir: join(projectRoot, ".agents", "skills"),
      lockDir: projectRoot,
      global: false,
    });
  }
  if (!opts.local) {
    canonicalTargets.push({
      label: "canonical store (global)",
      skillsDir: join(globalAgentsRoot, "skills"),
      lockDir: globalLockRoot,
      global: true,
    });
  }
  for (const { label, skillsDir, lockDir, global } of canonicalTargets) {
    // Only delete the payload once no lockfile entry references it.
    if (readLockfile(lockDir)?.skills[skillName]) continue;
    if (failed.has(global)) continue;
    try {
      if (!removeSkillFolder(skillsDir, skillName, { global, projectRoot })) continue;
      removedFrom.push(label);
      removedCount++;
      // 0894: agents that read the shared .agents/skills in this scope were
      // installed through the canonical folder alone, so removing it is what
      // removes the skill for them.
      for (const agent of agents) {
        if (
          agent.readsSharedSkills?.[global ? "global" : "project"] === true ||
          linksToSharedSkills(join(projectRoot, agent.localSkillsDir), { global, projectRoot })
        ) {
          removedAgentIds.add(agent.id);
        }
      }
    } catch (err) {
      console.error(
        yellow(`Failed to remove ${label}: `) + dim((err as Error).message),
      );
      raiseExitCode(1);
    }
  }

  // Resolve each scope independently: the same name can come from different
  // marketplaces, or be a plain skill in one scope and a plugin in another.
  const scope: "user" | "project" = opts.local ? "project" : opts.global ? "user" : skillEntry?.scope ?? "user";
  const scopedEntries = [
    { scope: "user" as const, entry: globalEntry ?? (projectEntry?.scope === "user" ? projectEntry : undefined), allowed: !opts.local },
    { scope: "project" as const, entry: projectEntry, allowed: !opts.global },
  ];
  const pluginIds: string[] = [];
  let anyAttempted = false;
  let allOk = true;
  for (const target of scopedEntries) {
    if (!target.allowed || !target.entry) continue;
    const id = resolvePluginId(skillName, target.entry);
    if (!id) continue;
    pluginIds.push(id);
    const cwd = projectRoot;
    try {
      const settings = target.scope === "user"
        ? { scope: target.scope }
        : { scope: target.scope, projectDir: cwd };
      if (!isPluginEnabled(id, settings)) continue;
      anyAttempted = true;
      claudePluginUninstall(id, target.scope, target.scope === "project" ? { cwd } : undefined);
    } catch {
      allOk = false;
    }
  }
  const pluginId = pluginIds[0] ?? null;
  const pluginUninstallOk = anyAttempted ? allOk : null;

  const action = pluginUninstallOk === true ? "disabled" : "not-applicable";
  const perAgent = buildPerAgentReport({
    skill: skillName,
    scope,
    action,
    // F5: agents whose files we deleted report "removed" — previously they
    // all inherited the plugin-uninstall action and showed "not-applicable".
    actionFor: (agent) => (removedAgentIds.has(agent.id) ? "removed" : action),
    agents,
  });

  if (opts.json) {
    console.log(
      JSON.stringify({
        skill: skillName,
        scope,
        pluginId,
        pluginUninstallOk,
        removedCount,
        removedFrom,
        perAgent: perAgent.map(({ line: _line, ...rest }) => rest),
      }),
    );
    return;
  }

  // Summary (human-readable)
  if (removedCount > 0) {
    console.log(
      green(`\nRemoved ${bold(skillName)} from ${removedCount} location${removedCount === 1 ? "" : "s"}:\n`),
    );
    for (const loc of removedFrom) {
      console.log(`  ${dim(">")} ${loc}`);
    }
  } else {
    console.log(dim(`\nNo installed files found for "${skillName}".`));
  }

  if (perAgent.length > 0) {
    console.log("");
    for (const r of perAgent) console.log(`  ${dim(">")} ${r.line}`);
  }

  if (pluginId && pluginUninstallOk === false) {
    console.log(
      yellow(`\nPlugin ${pluginId} may still be registered in Claude Code settings.`),
    );
    console.log(dim(`  Run: claude plugin uninstall ${pluginId}`));
  }

  if (skillEntry && failed.size === 0) {
    console.log(dim("\nLockfile updated."));
  }
}
