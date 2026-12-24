// ---------------------------------------------------------------------------
// Which commit a plugin's skill is read at. A plugin is listed at the branch,
// but each of its skills follows the rule of a single skill install
// (install-trust.ts): the newest approved version's commit when the registry
// has one, else the branch as unverified content (settlePluginReview). While
// the approved version is unknown, or the registry no longer lists the skill,
// an approved copy is not replaced; the whole plugin is then refused. A skill
// the registry does not list, or that its approved commit lacks (it moved, or
// the approval is of another skill of that name), is taken from the branch
// with consent only: --allow-unverified, or a yes at a terminal. Enabling the
// plugin in Claude Code fetches the branch again, so it follows the same rule.
// ---------------------------------------------------------------------------

import { rawFileUrl, readTextOrAbsent } from "../lib/github-read.js";
import { canPromptForUnverified } from "../lib/platform-security.js";
import type { HeldCopy } from "../lockfile/folder-owners.js";
import { yellow } from "../utils/output.js";
import { createPrompter } from "../utils/prompts.js";
import {
  approvedCommitMissing,
  InstallRefusal,
  noLongerListed,
  printDefaultPin,
  refuseOverVerified,
  resolveDefaultPin,
  type DefaultPin,
} from "./install-trust.js";

/** The user's consent to content of one plugin that no approval covers. */
export interface PluginConsent {
  plugin: string;
  allowUnverified: boolean;
  yes: boolean;
  /** Runs before a question (stops a spinner). */
  beforePrompt?: () => void;
  /** A yes, kept for the rest of this plugin. */
  agreed?: boolean;
}

/** Whether the user takes content of the plugin that no approval covers; `why` is said before the question. */
export async function takesUnapproved(
  consent: PluginConsent,
  why: string,
  question = `Install the unapproved content of plugin ${consent.plugin}, in place of any approved copy?`,
): Promise<boolean> {
  if (consent.allowUnverified || consent.agreed) return true;
  if (!canPromptForUnverified(consent.yes)) return false;
  consent.beforePrompt?.();
  console.log(yellow(`  ${why}`));
  consent.agreed = await createPrompter().promptConfirm(question, false);
  return consent.agreed;
}

/**
 * Whether `claude plugin install` may run for a plugin just written. It
 * fetches the branch itself, so unless every skill was approved at the branch
 * commit it takes consent. Pass a new `consent`: a yes to the install did not
 * answer this question. Without consent the written files stay, not enabled.
 */
export async function mayEnableFromBranch(consent: PluginConsent, written: { pinned: boolean; approved: boolean }): Promise<boolean> {
  if (written.approved && !written.pinned) return true;
  const why = `${consent.plugin}: the files vskill wrote are ${written.pinned ? "the approved commit" : "unverified content it scanned"}; ` +
    "enabling the plugin through Claude Code fetches the branch instead.";
  if (consent.allowUnverified) {
    console.log(yellow(`  ${why}`));
    return true;
  }
  if (await takesUnapproved(consent, why, `Enable the unapproved content of plugin ${consent.plugin} in Claude Code?`)) return true;
  console.log(yellow(`  ${why} Not enabled. To enable it anyway, rerun with --allow-unverified; to install without enabling, use --no-enable.`));
  return false;
}

/** One skill of a plugin as it will be installed. */
export interface PluginSkillRead {
  /** SKILL.md at `ref`. */
  content: string;
  /** The approved commit, or the ref the plugin was listed at. */
  ref: string;
  pin: DefaultPin;
}

export interface PluginSkillReadArgs {
  owner: string;
  repo: string;
  skillName: string;
  /** Repository path of the SKILL.md. */
  skillMdPath: string;
  privateRepo: boolean;
  /** The ref the plugin was listed at, and the SKILL.md read there. */
  branchRef: string;
  branchContent: string;
  /** The approved copy the install would replace, if any. */
  installed: HeldCopy | undefined;
  consent: PluginConsent;
}

/** refuseOverVerified for a plugin's skill: the refusal also says how to take the whole plugin. */
export async function pluginOverVerified(
  owner: string, repo: string, skillName: string, privateRepo: boolean, pin: DefaultPin, installed: HeldCopy | undefined, consent: PluginConsent,
): Promise<string | null> {
  const refusal = refuseOverVerified(owner, repo, skillName, privateRepo, pin, installed, consent.allowUnverified);
  if (!refusal || !noLongerListed(owner, repo, skillName, pin.lookup, installed)) return refusal;
  if (await takesUnapproved(consent, refusal)) return null;
  return `${refusal} To take the whole plugin as unverified content, install it again with --allow-unverified.`;
}

/** Throws InstallRefusal, before the skill's folder is downloaded, when the skill may not be read. */
export async function readApprovedPluginSkill(args: PluginSkillReadArgs): Promise<PluginSkillRead> {
  const { owner, repo, skillName, skillMdPath } = args;
  const pin = await resolveDefaultPin(owner, repo, skillName, args.privateRepo);
  const refusal = await pluginOverVerified(owner, repo, skillName, args.privateRepo, pin, args.installed, args.consent);
  if (refusal) throw new InstallRefusal(refusal, 1);
  const commit = pin.approved?.gitSha;
  if (!pin.approved || !commit || commit.toLowerCase() === args.branchRef.toLowerCase()) {
    return { content: args.branchContent, ref: args.branchRef, pin };
  }
  const content = await readTextOrAbsent(rawFileUrl(owner, repo, commit, skillMdPath), skillMdPath);
  if (content === null) {
    const missing = approvedCommitMissing(owner, repo, pin.approved, skillMdPath);
    if (!(await takesUnapproved(args.consent, missing))) {
      throw new InstallRefusal(`${missing} To take the whole plugin as unverified content, install it again with --allow-unverified.`, 3);
    }
    console.log(yellow(`  ${skillName}: the approved commit ${commit.slice(0, 12)} has no ${skillMdPath}. Reading the branch as unverified content.`));
    return { content: args.branchContent, ref: args.branchRef, pin };
  }
  printDefaultPin(skillName, pin.approved);
  return { content, ref: commit, pin };
}
