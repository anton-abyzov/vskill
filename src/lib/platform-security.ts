// ---------------------------------------------------------------------------
// 0932: the install-time gate over verified-skill.com's external security
// scans. The registry looks skills up by their full `owner/repo/skill` name;
// the bare skill name answered 404, so a CRITICAL finding could never block
// an install. Private repos are never looked up (the name must not leave the
// machine).
//
// Two steps, because the second needs the local bundle scan:
//
// 1. platformSecurityVerdict, before anything is downloaded: a CRITICAL
//    provider finding blocks unless --force (exit 1). Only an explicit pass
//    counts as clean: overall PASS or CERTIFIED with every provider PASS
//    (status, and verdict when given) and no critical count anywhere. Everything else is "unverified" (the
//    exit 3 path, never a silent install): no answer (unknown skill,
//    unreachable, any non-2xx), PENDING, TIMED_OUT, FAIL without a CRITICAL
//    finding, CONCERNS, an unknown or missing verdict, no providers, and a
//    repository whose visibility GitHub would not confirm. CONCERNS is
//    unverified on purpose: the platform does not emit it as a pass, so an
//    approved row for the exact tree does not lift it either.
// 2. decideUnverifiedInstall, after the whole-bundle scan, for any skill
//    whose exact Git tree verified-skill.com has not approved (a name-level
//    "ok", a private repository and a forced gate included). The local
//    scan has already blocked on its own findings. Only a positively inert
//    bundle (scanner/inert.ts: markdown text files only, by name and
//    bytes; any image, SVG, PDF, font, audio or video file is not inert; no HIGH or CRITICAL finding anywhere, no script,
//    executable bit, node_modules, archive or agent rules file) installs
//    with no question, with a line saying the platform did not verify it. Anything else installs with
//    --allow-unverified, after a yes at a terminal (default No), and never
//    in a non-interactive run (no TTY, CI, or -y); that refusal exits with
//    UNVERIFIED_EXIT_CODE. --force never stands in for --allow-unverified.
// ---------------------------------------------------------------------------

import { checkPlatformSecurity, type PlatformSecurityResult } from "../security/index.js";
import { getRepoVisibility, getRepoVisibilityFailure } from "./repo-visibility.js";
import { dim, red, yellow } from "../utils/output.js";
import { createPrompter, isTTY } from "../utils/prompts.js";

/** Exit code of an install refused only because the platform could not vouch for it. */
export const UNVERIFIED_EXIT_CODE = 3;

export interface PlatformSecurityGateArgs {
  owner: string;
  repo: string;
  skillName: string;
  privateRepo: boolean;
  force: boolean;
  /** --allow-unverified: install when the platform cannot vouch for the skill. */
  allowUnverified?: boolean;
  /** -y / --yes: never prompt, so an unverified skill needs --allow-unverified. */
  yes?: boolean;
  /** Injected for tests: asks the person at the terminal (default No). */
  confirm?: (question: string) => Promise<boolean>;
  /** Injected for tests: whether a person can be asked. */
  interactive?: boolean;
  /** Name shown in messages instead of owner/repo/skill (a local folder). */
  label?: string;
}

export type PlatformSecurityGateResult = "ok" | "blocked";

export type PlatformVerdict =
  /**
   * Scanned without a CRITICAL finding, --force over one (`overridden`), or a
   * confirmed private repo. A name-level answer: it never installs a bundle
   * on its own (commands/install-trust.ts settleBundle).
   */
  | { state: "ok"; overridden?: boolean }
  /** A CRITICAL provider finding and no --force. */
  | { state: "blocked" }
  /** The platform cannot vouch for the skill; `why` says what it answered. */
  | { state: "unverified"; why: string };

/** What the local whole-bundle scan says (commands/bundle-gate.ts bundleFacts). */
export interface UnverifiedBundleFacts {
  clean: boolean;
  docsOnly: boolean;
  reasons: string[];
  /** Findings that would need a platform verdict, one line per file. */
  findings?: string[];
}

/** Registry identity of a GitHub skill. */
export function platformSkillName(owner: string, repo: string, skillName: string): string {
  return `${owner}/${repo}/${skillName}`;
}

/** A person can answer a prompt: a TTY, not CI, and no -y. */
export function canPromptForUnverified(yes = false): boolean {
  return isTTY() && !process.env.CI && !yes;
}

/** A security answer that is clean and was not overridden with --force. */
export function platformClean(verdict: PlatformVerdict): boolean {
  return verdict.state === "ok" && !verdict.overridden;
}

/** Only an explicit pass: overall PASS or CERTIFIED, every provider PASS, and no CRITICAL finding. */
export function securityReportPassed(report: PlatformSecurityResult): boolean {
  return !report.hasCritical &&
    (report.overallVerdict === "PASS" || report.overallVerdict === "CERTIFIED") &&
    report.providers.length > 0 &&
    report.providers.every((p) => p.status === "PASS" && (p.verdict === null || p.verdict === "PASS") && !(p.criticalCount > 0));
}

/** Look up the external scans for `owner/repo/skill`; prints what it found. */
export async function platformSecurityVerdict(args: PlatformSecurityGateArgs): Promise<PlatformVerdict> {
  if (args.privateRepo) {
    // 0932: a repo GitHub would not describe (rate limit, outage) is only
    // treated as private, so its name is never sent. Nothing vouches for it
    // either, so it is unverified (it may be public); a confirmed private
    // repo (or a 404) installs on the local scan as before.
    const ref = `${args.owner}/${args.repo}`;
    const failure = getRepoVisibility(ref) === "unknown" ? getRepoVisibilityFailure(ref) : undefined;
    if (failure) {
      const why = failure === "rate_limited" ? "GitHub API rate limit hit" : "GitHub unavailable";
      return { state: "unverified", why: `${why}, so the repository's visibility is unconfirmed and verified-skill.com was not asked` };
    }
    console.log(dim("  Private repository: local security scan only."));
    return { state: "ok" };
  }
  const report = await checkPlatformSecurity(platformSkillName(args.owner, args.repo, args.skillName));
  if (!report) {
    return { state: "unverified", why: "verified-skill.com has no scan result for this skill, or could not be reached" };
  }
  if (report.hasCritical) {
    const providers = report.providers
      .filter((p) => p.status === "FAIL" && p.criticalCount > 0)
      .map((p) => p.provider);
    if (!args.force) {
      console.error(red("\n  BLOCKED: External security scan found CRITICAL findings"));
      if (providers.length > 0) console.error(red(`  Providers: ${providers.join(", ")}`));
      if (report.reportUrl) console.error(red(`  Report: https://verified-skill.com${report.reportUrl}`));
      console.error(dim("\n  Use --force to override (NOT recommended)"));
      return { state: "blocked" };
    }
    console.error(yellow("\n  WARNING: External scans found CRITICAL findings"));
    if (providers.length > 0) console.error(yellow(`  Providers: ${providers.join(", ")}`));
    console.error(yellow("  --force: proceeding despite CRITICAL findings\n"));
    return { state: "ok", overridden: true };
  }
  if (securityReportPassed(report)) return { state: "ok" };
  const what: Record<string, string> = {
    PENDING: "are pending",
    TIMED_OUT: "timed out",
    FAIL: "failed without a CRITICAL finding",
    CONCERNS: "raised concerns",
  };
  return {
    state: "unverified",
    why: `external scans on verified-skill.com ${what[report.overallVerdict] ?? "did not report a pass"}`,
  };
}

/**
 * The platform cannot vouch for this skill. `facts` come from the local
 * whole-bundle scan; without them the bundle counts as carrying executable
 * content. Returns "blocked" with the reason printed when it may not install.
 */
export async function decideUnverifiedInstall(
  args: PlatformSecurityGateArgs,
  why: string,
  facts?: UnverifiedBundleFacts,
): Promise<PlatformSecurityGateResult> {
  const name = args.label ?? platformSkillName(args.owner, args.repo, args.skillName);
  console.log(yellow(`  Unverified: ${why}.`));
  if (facts?.docsOnly && facts.clean) {
    console.log(yellow("  Not verified by the platform; local scan clean (inert: markdown files only, no findings)."));
    return "ok";
  }
  if (facts && facts.reasons.length > 0) {
    console.log(dim(`  Not inert: ${facts.reasons.join(", ")}`));
  }
  if (facts?.findings && facts.findings.length > 0) {
    console.log(yellow("  Findings that need a verified-skill.com verdict for this exact folder:"));
    for (const line of facts.findings.slice(0, 10)) console.log(yellow(`    ${line}`));
    if (facts.findings.length > 10) console.log(yellow(`    ... and ${facts.findings.length - 10} more`));
  }
  if (args.allowUnverified) {
    console.log(yellow("  --allow-unverified: installing on the local scan alone."));
    return "ok";
  }
  const interactive = args.interactive ?? canPromptForUnverified(args.yes);
  if (interactive) {
    const confirm = args.confirm ?? ((q: string) => createPrompter().promptConfirm(q, false));
    if (await confirm(`Install unverified skill ${name}? It is not inert: it ships more than markdown files, or has findings (local scan only)`)) return "ok";
    console.error(red("  Not installed."));
    return "blocked";
  }
  // One line that names the skill and the flag: Studio and other callers
  // that run the CLI without a terminal surface the last stderr line.
  console.error(
    red(
      `  BLOCKED: ${name} is unverified and not inert (more than markdown files, or scan findings), and this run cannot ask (no TTY, CI, or -y). ` +
        "Use --allow-unverified to install on the local scan alone.",
    ),
  );
  return "blocked";
}

/**
 * Both steps at once, for callers without a bundle scan: an unverified skill
 * is treated as carrying executable content.
 */
export async function platformSecurityGate(args: PlatformSecurityGateArgs): Promise<PlatformSecurityGateResult> {
  const verdict = await platformSecurityVerdict(args);
  if (verdict.state === "unverified") return decideUnverifiedInstall(args, verdict.why);
  return verdict.state === "ok" ? "ok" : "blocked";
}
