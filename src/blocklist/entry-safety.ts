// ---------------------------------------------------------------------------
// Whether a repository's skill, or a skill a lockfile already records, is
// blocked on verified-skill.com. Shared by install, update and outdated.
//
// A private repository, and one GitHub does not confirm is public, is only
// looked up in the downloaded list: neither its name nor the skill's leaves
// the machine.
//
// `checked` says how the question was answered. With "none", nothing is known
// about the skill, so a caller that writes files must not read it as "not
// blocked" (blocklistAnswered).
// ---------------------------------------------------------------------------

import { checkInstallSafety, checkLocalInstallSafety } from "./blocklist.js";
import type { InstallSafetyResult } from "./types.js";
import type { SkillLockEntry } from "../lockfile/types.js";
import {
  isPrivateOrUnknownRepo,
  isPrivateSource,
  localDirGitHubRepo,
  lockEntryGitHubRepo,
  parseGitHubRepoRef,
  repoUnansweredReason,
  type GitHubRepoRef,
} from "../lib/private-source.js";
import { parseSource } from "../resolvers/source-resolver.js";

/**
 * Blocklist + rejection check for a GitHub repo that never sends a private
 * repo to verified-skill.com. Resolves visibility first through the cached
 * `GET /repos/{owner}/{repo}` call the install makes anyway, so
 * checkInstallSafety can fall back to the local blocklist for private repos
 * instead of querying the platform with the skill name and repo URL.
 */
export async function checkRepoInstallSafety(
  skillName: string,
  owner: string,
  repo: string,
): Promise<InstallSafetyResult> {
  // Fail closed: a repo GitHub does not confirm is public gets the local
  // blocklist only, so neither the skill name nor the repo leaves the machine.
  if (await isPrivateOrUnknownRepo(owner, repo)) return checkLocalInstallSafety(skillName, undefined, repoUrlOf({ owner, repo }));
  return checkInstallSafety(skillName, undefined, repoUrlOf({ owner, repo }));
}

export interface EntrySafety extends InstallSafetyResult {
  /**
   * The entry comes from a private repository or a local folder, so it may go
   * on when the blocklist could not be read. False for a public source, and
   * for a repository GitHub gave no answer about.
   */
  ownSource: boolean;
  /** The registry lists the skill at trust tier T0 (blocked). */
  blockedTier?: true;
  /** The skill inside a plugin entry that is blocked, when it is not the plugin itself. */
  blockedSkill?: string;
}

const UNKNOWN: EntrySafety = { blocked: false, rejected: false, checked: "none", ownSource: false };

const repoUrlOf = (ref: GitHubRepoRef): string => `https://github.com/${ref.owner}/${ref.repo}`;

/** The skills a plugin entry records: its `skills` (marketplace), and each folder of `files` that holds a SKILL.md. */
function recordedSkills(entry: SkillLockEntry): string[] {
  const folders = (entry.files ?? []).flatMap((f) => /^([^/]+)\/skill\.md$/i.exec(f)?.[1] ?? []);
  return [...(entry.skills ?? []), ...folders].filter(Boolean);
}

/** The names and repository an install checked for this entry: a plugin's own name and its skills, else the lock name. */
function identityOf(name: string, entry: SkillLockEntry): { checkNames: string[]; repo: GitHubRepoRef | null; local: boolean } {
  const parsed = parseSource(entry.source ?? "");
  switch (parsed.type) {
    case "local":
      return { checkNames: [name], repo: localDirGitHubRepo(parsed.baseName), local: true };
    case "registry":
      return { checkNames: [parsed.skillName], repo: parseGitHubRepoRef(entry.sourceRepoUrl), local: false };
    case "github-plugin":
    case "marketplace":
      return { checkNames: [parsed.pluginName, ...recordedSkills(entry)], repo: lockEntryGitHubRepo(entry), local: false };
    default:
      return { checkNames: [name], repo: lockEntryGitHubRepo(entry), local: false };
  }
}

/** Names checked at once, after the first. */
const CHECKS_AT_ONCE = 20;

/**
 * One answer for all names: the first block, else the least certain answer.
 * The first name goes alone, so it refreshes an old list for the rest.
 */
async function checkNamesWith(
  names: readonly string[],
  check: (name: string) => Promise<InstallSafetyResult>,
): Promise<InstallSafetyResult & Pick<EntrySafety, "blockedSkill">> {
  const [own, ...skills] = [...new Set(names)];
  const answers = [await check(own)];
  if (answers[0].blocked) return answers[0];
  for (let from = 0; from < skills.length; from += CHECKS_AT_ONCE) {
    const batch = await Promise.all(skills.slice(from, from + CHECKS_AT_ONCE).map((name) => check(name)));
    const hit = batch.findIndex((a) => a.blocked);
    if (hit >= 0) return { ...batch[hit], blockedSkill: skills[from + hit] };
    answers.push(...batch);
  }
  return answers.find((a) => !blocklistAnswered(a)) ?? answers.find((a) => a.staleCacheFrom) ?? answers[0];
}

/**
 * The blocklist check of an installed skill. Never throws: an error is the
 * answer "none" of a public source. Hosted-private entries must not come here.
 */
export async function checkEntrySafety(name: string, entry: SkillLockEntry): Promise<EntrySafety> {
  try {
    const privateSource = await isPrivateSource(entry);
    const { checkNames, repo, local } = identityOf(name, entry);
    const repoUrl = repo ? repoUrlOf(repo) : undefined;
    // A registry entry may record a repository too; it is named only once GitHub confirms it public.
    const listOnly = privateSource || (!!repo && (await isPrivateOrUnknownRepo(repo.owner, repo.repo)));
    const safety = await checkNamesWith(checkNames, (checkName) => listOnly
      ? checkLocalInstallSafety(checkName, undefined, repoUrl)
      : checkInstallSafety(checkName, undefined, repoUrl));
    const ownSource = local ||
      (privateSource && (entry.sourcePrivate === true || (!!repo && repoUnansweredReason(repo.owner, repo.repo) === null)));
    return { ...safety, ownSource };
  } catch {
    return UNKNOWN;
  }
}

/**
 * The repository of a registry record: the one it names, else the one in its
 * `owner/repo/skill` name. Without either, only name-wide blocks can match.
 */
function recordRepoUrl(record: { name?: string; repoUrl?: string }): string | undefined {
  if (record.repoUrl) return record.repoUrl;
  const parts = (record.name ?? "").split("/");
  return parts.length === 3 && parts.every(Boolean) ? repoUrlOf({ owner: parts[0], repo: parts[1] }) : undefined;
}

/**
 * The check of a registry skill once its record was read. A lock entry of one
 * names no repository, and most blocklist entries apply to one repository
 * only, so the check by name alone cannot find them. Never throws.
 */
export async function checkRegistryRecord(
  skillName: string,
  record: { name?: string; repoUrl?: string; trustTier?: string },
): Promise<EntrySafety> {
  if (record.trustTier?.trim().toUpperCase() === "T0") {
    return { blocked: true, rejected: false, checked: "live", ownSource: false, blockedTier: true };
  }
  try {
    return { ...(await checkInstallSafety(skillName, undefined, recordRepoUrl(record))), ownSource: false };
  } catch {
    return UNKNOWN;
  }
}

/** Whether the blocklist was read, now or from the copy on disk. */
export function blocklistAnswered(safety: Pick<InstallSafetyResult, "checked">): boolean {
  return safety.checked === "live" || safety.checked === "cache";
}

/** Text from the platform on one terminal line. */
// eslint-disable-next-line no-control-regex
const oneLine = (text: unknown): string => String(text ?? "").replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();

/** Why a blocked skill is blocked, after "it is" or "is". */
export function blockedReason(safety: EntrySafety): string {
  if (safety.blockedTier) return "blocked on verified-skill.com (trust tier T0)";
  const entry = safety.entry;
  const kind = [entry?.threatType, entry?.severity].map(oneLine).filter(Boolean).join(", ");
  const through = safety.blockedSkill ? `blocked because its skill ${oneLine(safety.blockedSkill)} is ` : "";
  return `${through}on the verified-skill.com blocklist${kind ? ` (${kind})` : ""}: ${oneLine(entry?.reason) || "no reason given"}`;
}

/** The command that removes an installed skill. */
export const removeCommandFor = (name: string, global: boolean): string => `vskill remove ${name}${global ? " --global" : ""}`;

/** `update` on a blocked skill. Starts with "Refusing to update", which Studio looks for. */
export function blockedUpdateMessage(name: string, safety: EntrySafety, global: boolean): string {
  return (
    `Refusing to update ${name}: it is ${blockedReason(safety).replace(/\.$/, "")}. ` +
    `The installed copy was left as it is and is still active. Remove it with ${removeCommandFor(name, global)}`
  );
}

export const UNCHECKED = "could not check the verified-skill.com blocklist (no answer, and no earlier copy of the list)";

/** Said when the list on disk is out of date and could not be refreshed, else null. */
export function staleListNote(safety: InstallSafetyResult): string | null {
  if (!safety.staleCacheFrom) return null;
  const at = new Date(safety.staleCacheFrom);
  const from = Number.isNaN(at.getTime()) ? "an unknown date" : at.toISOString().slice(0, 16).replace("T", " ") + " UTC";
  return `verified-skill.com did not answer; using the blocklist downloaded on ${from}`;
}
