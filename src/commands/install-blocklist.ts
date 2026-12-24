// ---------------------------------------------------------------------------
// What an install says about a blocklisted skill, and the check of a plugin:
// its own name and the name of every skill it installs. One blocked skill
// refuses the whole plugin; --force is the only override, as on a single
// skill install.
// ---------------------------------------------------------------------------

import { blocklistAnswered, UNCHECKED } from "../blocklist/entry-safety.js";
import type { BlocklistEntry, InstallSafetyResult, RejectionInfo } from "../blocklist/types.js";
import { bold, dim, red, yellow } from "../utils/output.js";

export function printBlockedError(entry: BlocklistEntry): void {
  console.error(red(bold("\n  BLOCKED: Known-malicious skill")));
  console.error(red(`  Skill: "${entry.skillName}"`));
  console.error(red(`  Threat: ${entry.threatType} (${entry.severity})`));
  console.error(red(`  Reason: ${entry.reason}`));
  console.error(dim(`  Details: https://verified-skill.com/skills/${entry.skillName}`));
  console.error(dim("\n  Use --force to override (NOT recommended)"));
}

export function printBlockedWarning(entry: BlocklistEntry): void {
  console.error(yellow(bold("\n  WARNING: Installing known-malicious skill with --force")));
  console.error(yellow(`  Skill: "${entry.skillName}"`));
  console.error(yellow(`  Threat: ${entry.threatType} (${entry.severity})`));
  console.error(yellow(`  Reason: ${entry.reason}`));
  console.error(dim(`  Details: https://verified-skill.com/skills/${entry.skillName}`));
  console.error("");
}

export function printRejectedWarning(rejection: RejectionInfo): void {
  console.error(yellow(bold("\n  WARNING: Skill failed platform verification")));
  console.error(yellow(`  Skill: "${rejection.skillName}"`));
  if (rejection.score != null) {
    console.error(yellow(`  Score: ${rejection.score}/100`));
  }
  console.error(yellow(`  Reason: ${rejection.reason}`));
  console.error(dim(`  Details: https://verified-skill.com/skills/${rejection.skillName}`));
  console.error("");
}

export function printTaintedWarning(skillName: string, reason?: string): void {
  console.error(yellow(bold("\n  TAINTED: Author has blocked skills")));
  console.error(yellow(`  Another skill from this author was blocked for malicious behavior.`));
  if (reason) console.error(yellow(`  Reason: ${reason}`));
  console.error(dim(`  Details: https://verified-skill.com/skills/${skillName}`));
  console.error(dim("  Exercise caution — review the source code before using."));
  console.error("");
}

/** The entry to name when the platform says "blocked" without one. */
const unnamedEntry = (skillName: string): BlocklistEntry =>
  ({ skillName, threatType: "unknown", severity: "unknown", reason: "no reason given", evidenceUrls: [], discoveredAt: "" });

/** Names checked at once, after the first. */
const CHECKS_AT_ONCE = 20;

/**
 * Check every name with `check` and print what it found. Returns the first
 * blocked name, or null when the install may go on. A blocked name with
 * `force` is a warning. The first name goes alone, so it refreshes an old
 * list for the rest; the others go together, so a platform that does not
 * answer costs its timeouts once and not once per skill.
 */
export async function blockedAmong(
  names: readonly string[],
  check: (name: string) => Promise<InstallSafetyResult>,
  force: boolean,
): Promise<string | null> {
  let blocked: string | null = null;
  let unanswered = false;
  const unique = [...new Set(names)];
  const answers: InstallSafetyResult[] = [];
  while (answers.length < unique.length) {
    const from = answers.length;
    answers.push(...(await Promise.all(unique.slice(from, from === 0 ? 1 : from + CHECKS_AT_ONCE).map((name) => check(name)))));
  }
  for (const [i, name] of unique.entries()) {
    const safety = answers[i];
    if (safety.blocked) {
      const entry = safety.entry ?? unnamedEntry(name);
      if (force) printBlockedWarning(entry);
      else {
        printBlockedError(entry);
        blocked ??= name;
      }
    }
    if (safety.rejected && safety.rejection) printRejectedWarning(safety.rejection);
    if (safety.tainted) printTaintedWarning(name, safety.taintReason);
    unanswered ||= !safety.blocked && !blocklistAnswered(safety);
  }
  if (unanswered) console.log(yellow(`  Warning: ${UNCHECKED}`));
  return blocked;
}
