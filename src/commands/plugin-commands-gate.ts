// ---------------------------------------------------------------------------
// 1996: a plugin's commands/ folder goes through the same code-aware gate as
// a skill folder (bundle-gate.ts gateBundle). A hard-fail finding refuses
// the install (exit 1) unless --force; --allow-unverified never lifts it.
// Other findings and anything not inert go to the unverified decision
// (install-trust.ts settlePluginReview). Agent rules files (CLAUDE.md,
// AGENTS.md, ...) in commands/ are reported and never written.
// ---------------------------------------------------------------------------

import { isAgentRulesFile } from "../scanner/bundle-scan.js";
import type { UnverifiedBundleFacts } from "../lib/platform-security.js";
import { bundleFacts, commandReviewFindings, gateBundle, reportBundleGate, type BlockingFile } from "./bundle-gate.js";

export interface PluginCommand {
  name: string;
  content: string;
}

export interface PluginCommandsGate {
  /** Refusal text for a hard-fail finding without --force, else null. */
  refusal: string | null;
  /** Review findings (HIGH or CRITICAL outside the hard-fail set), by file. */
  review: BlockingFile[];
  /** Local facts for the unverified decision; undefined with no commands. */
  facts?: UnverifiedBundleFacts;
  /** Commands that may be written: agent rules files left out. */
  installable: PluginCommand[];
}

/**
 * Gate a plugin's commands as one bundle (paths `commands/<name>`).
 * `siblingReasons` come from sibling-gate.ts and make the commands not inert.
 */
export function gatePluginCommands(
  commands: readonly PluginCommand[],
  opts: { force?: boolean; siblingReasons?: readonly string[] } = {},
): PluginCommandsGate {
  const installable = commands.filter((c) => !isAgentRulesFile(`commands/${c.name}`));
  if (commands.length === 0) return { refusal: null, review: [], installable };
  const gate = gateBundle(Object.fromEntries(commands.map((c) => [`commands/${c.name}`, c.content])), { force: !!opts.force });
  const refusal = reportBundleGate(gate, "the plugin commands");
  const base = bundleFacts(gate);
  const siblings = opts.siblingReasons ?? [];
  const facts = siblings.length > 0
    ? { ...base, docsOnly: false, reasons: [...base.reasons, ...siblings].slice(0, 5) }
    : base;
  // Each command is also scanned alone as agent instructions; a review
  // finding either scan raises counts.
  const review = new Map((gate.review ?? []).map((b) => [b.path, new Set(b.findings)]));
  for (const c of commands) {
    const path = `commands/${c.name}`;
    for (const f of commandReviewFindings(c.content)) review.set(path, (review.get(path) ?? new Set()).add(f));
  }
  return { refusal, review: [...review].map(([path, f]) => ({ path, findings: [...f] })), facts, installable };
}
