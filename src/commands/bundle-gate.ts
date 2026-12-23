// ---------------------------------------------------------------------------
// The install gate every `vskill install` / `add` / `update` path runs before
// it writes a skill: one whole-bundle Tier 1 scan (SKILL.md and every other
// file of the bundle, each with its own verdict), then a decision.
//
// Each finding above info lands in one of three groups:
//   - blocking: a hard-fail rule, the same set the platform fails whatever its
//     judge says (scanner/judge-guard.ts HARD_FAIL_RULE_IDS: critical loader
//     and indicator code rules, a bundled node_modules, an unscannable archive
//     or executable, a directive that runs flagged code). Refused unless
//     --force.
//   - review: any other HIGH or CRITICAL finding in SKILL.md, a script, a
//     file with the executable bit or a script-like file, and a HIGH or
//     CRITICAL loader-family or prompt-injection finding anywhere. It does
//     not refuse by itself: the install goes ahead when verified-skill.com
//     approved exactly this Git tree, and otherwise goes through the
//     unverified decision (install-trust.ts settleBundle).
//   - listed: MEDIUM or lower findings, and findings in markdown reference
//     files. Printed, never refused.
// A file the bundle runs or loads, or whose text reads as code, is a script
// whatever its extension or folder (scanner/script-kind.ts): never a
// reference, and the bundle is not docs-only. Neither is a bundle with a
// directive whose target it does not ship.
// Agent rules files (CLAUDE.md, AGENTS.md, .cursorrules, ...) are reported
// and never installed; a file flagged only for being one does not block.
//
// The bundle hash (lockfile/bundle-hash.ts) is taken over the same files the
// scan read, before anything is dropped or rewritten.
// ---------------------------------------------------------------------------

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runTier1BundleScan, runTier1Scan, isAgentRulesFile } from "../scanner/index.js";
import type { BundleFiles, BundleScanResult, ScanFinding, ScanVerdict } from "../scanner/index.js";
import { isHardFailFinding, LOADER_FAMILY_RE } from "../scanner/judge-guard.js";
import { computeBundleSha, isVcsMetadataPath, normalizeBundlePath } from "../lockfile/bundle-hash.js";
import { bold, dim, green, red, yellow } from "../utils/output.js";

export interface BlockingFile {
  path: string;
  findings: string[];
}

export interface BundleGateResult {
  /** True when the install may go ahead: nothing blocks, or --force was given. */
  ok: boolean;
  /** Worst verdict of any file. */
  verdict: ScanVerdict;
  score: number;
  /** Files with hard-fail findings: refused without --force. */
  blocking: BlockingFile[];
  /**
   * Files with other HIGH or CRITICAL findings: they install only when the
   * platform approved exactly this Git tree, else as unverified content.
   */
  review: BlockingFile[];
  /** Files with findings that never refuse an install (medium or lower, markdown references). */
  listed: BlockingFile[];
  /** True when blocking findings were overridden with --force. */
  forced: boolean;
  /** Agent rules files in the bundle; never installed. */
  agentRulesFiles: string[];
  /** Whole-bundle hash of the scanned files. */
  bundleSha: string;
  /** Files that came as bytes: not valid UTF-8 text. */
  binaryPaths: string[];
  scan: BundleScanResult;
}

export interface BundleGateOptions {
  force?: boolean;
  /** Bundle-relative paths with the executable bit. */
  executables?: readonly string[];
}

const SHAPE_ONLY_IDS = new Set(["BND-002"]);
const SEVERITY_ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

type FileFinding = BundleScanResult["files"][number]["findings"][number];

function describeFindings(findings: readonly ScanFinding[]): string[] {
  return [...findings]
    .filter((f) => f.severity !== "info")
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
    .map((f) => `${f.patternId} [${f.severity}] ${f.patternName}${f.lineNumber ? ` (line ${f.lineNumber})` : ""}`);
}

/** Folders whose markdown files are agent instructions, not references. */
const INSTRUCTION_DIRS = new Set(["agents", "commands"]);

/** Extensions of documentation files. */
const DOC_EXTENSIONS = /\.(?:md|markdown|mdx|txt|rst)$/i;

/**
 * A markdown file the agent reads as reference material: a documentation
 * file by extension, not a SKILL.md at any depth, not an agent or command
 * definition (agents/, commands/), not a file with the executable bit and not
 * a script-like file the scanner reads as prose (Dockerfile, ...). A file
 * without a documentation extension never counts.
 */
function isMarkdownReference(file: BundleScanResult["files"][number], exec: ReadonlySet<string>): boolean {
  if (file.kind !== "markdown" || exec.has(file.path) || !DOC_EXTENSIONS.test(file.path)) return false;
  const segments = file.path.split(/\/|!\//);
  const base = segments[segments.length - 1];
  if (base.toLowerCase() === "skill.md" || segments.slice(0, -1).some((s) => INSTRUCTION_DIRS.has(s.toLowerCase()))) return false;
  return !SCRIPT_LIKE.test(file.path) && !SCRIPT_LIKE_NAMES.has(base.toLowerCase());
}

/** Which group a finding above info falls in (see the header). */
export function findingGroup(
  f: Pick<ScanFinding, "patternId" | "severity" | "category" | "match">,
  markdownReference: boolean,
): "blocking" | "review" | "listed" | "shape" {
  if (isHardFailFinding(f)) return "blocking";
  if (SHAPE_ONLY_IDS.has(f.patternId)) return "shape";
  if (f.severity !== "critical" && f.severity !== "high") return "listed";
  if (!markdownReference) return "review";
  return LOADER_FAMILY_RE.test(f.patternId) || f.category === "prompt-injection" ? "review" : "listed";
}

/**
 * Review findings of one plugin command file: agent instructions like
 * SKILL.md, so any HIGH or CRITICAL finding outside the hard-fail set.
 */
export function commandReviewFindings(content: string): string[] {
  const findings = runTier1Scan(content).findings.filter((f) => f.severity !== "info" && findingGroup(f, false) === "review");
  return describeFindings(findings);
}

/** Scan a whole bundle and decide whether it may be installed. */
export function gateBundle(files: BundleFiles, opts: BundleGateOptions = {}): BundleGateResult {
  const scan = runTier1BundleScan(files);
  const exec = new Set((opts.executables ?? []).map(normalizeBundlePath));
  const blocking: BlockingFile[] = [];
  const review: BlockingFile[] = [];
  const listed: BlockingFile[] = [];
  for (const file of scan.files) {
    const reference = isMarkdownReference(file, exec);
    const groups = { blocking: [] as FileFinding[], review: [] as FileFinding[], listed: [] as FileFinding[] };
    for (const f of file.findings) {
      if (f.severity === "info") continue;
      const group = findingGroup(f, reference);
      if (group !== "shape") groups[group].push(f);
    }
    if (groups.blocking.length > 0) blocking.push({ path: file.path, findings: describeFindings(groups.blocking) });
    if (groups.review.length > 0) review.push({ path: file.path, findings: describeFindings(groups.review) });
    if (groups.listed.length > 0) listed.push({ path: file.path, findings: describeFindings(groups.listed) });
  }
  const agentRulesFiles = Object.keys(files).map(normalizeBundlePath).filter(isAgentRulesFile).sort();
  const forced = blocking.length > 0 && !!opts.force;
  return {
    ok: blocking.length === 0 || forced,
    verdict: scan.verdict,
    score: scan.score,
    blocking,
    review,
    listed,
    forced,
    agentRulesFiles,
    bundleSha: computeBundleSha(files),
    binaryPaths: Object.entries(files).filter(([, c]) => typeof c !== "string").map(([p]) => normalizeBundlePath(p)).sort(),
    scan,
  };
}

/** Media a docs-only skill may carry next to its text. */
const DOCS_MEDIA = /\.(?:png|jpe?g|gif|webp|ico|bmp|tiff?|avif|heic|svg|woff2?|ttf|otf|eot|mp3|mp4|m4a|wav|ogg|oga|webm|mov|flac|pdf)$/i;

/** Source, build and launcher files beyond the scanner's script list. */
const SCRIPT_LIKE = /\.(?:go|rs|java|kt|kts|scala|groovy|gradle|c|cc|cpp|cxx|h|hpp|m|mm|swift|cs|fs|vb|r|jl|ex|exs|erl|hs|clj|dart|nim|zig|wasm|jar|html?|xhtml|hta|wsf|wsh|jse|vbe|scpt|ahk|reg|lnk|desktop|service|plist|ipynb|mk|awk|sed|el|vim|nix|psd1|ps1xml|vba|xll)$/i;
const SCRIPT_LIKE_NAMES = new Set(["makefile", "dockerfile", "justfile", "rakefile", "gemfile", "package.json", "setup.py", "pyproject.toml"]);

/**
 * What the local scan can say about a bundle when the platform has no
 * verdict. `docsOnly` holds when every file is text the scanner reads as
 * prose (or plain media), no file is run or loaded by another, nothing has
 * the executable bit, no directive runs something the bundle does not ship,
 * and there is no node_modules folder, archive or agent rules file. `clean`
 * holds when no directive target is missing and no
 * file has a blocking or review finding and nothing was forced past the gate;
 * listed findings (medium or lower, markdown references) do not count.
 */
export interface BundleFacts {
  clean: boolean;
  docsOnly: boolean;
  /** Up to five reasons the bundle is not docs-only or not clean. */
  reasons: string[];
  /** Review findings, one line per file, for the unverified prompt. */
  findings?: string[];
}

export function bundleFacts(gate: BundleGateResult, executables: readonly string[] = []): BundleFacts {
  const reasons: string[] = [];
  let docsOnly = true;
  const review = gate.review ?? [];
  let clean = !gate.forced && gate.blocking.length === 0 && review.length === 0;
  const flagged = new Set([...gate.blocking, ...review].map((b) => b.path));
  const exec = new Set(executables.map(normalizeBundlePath));
  const binary = new Set(gate.binaryPaths ?? []);
  for (const u of gate.scan.unresolvedDirectives ?? []) {
    docsOnly = false;
    clean = false;
    reasons.push(`${u.path} (${u.ruleId} runs ${u.target}, not in the bundle)`);
  }
  for (const file of gate.scan.files) {
    const path = file.path;
    const segments = path.split(/\/|!\//);
    let why: string | null = null;
    if (path.includes("!/")) why = "archive content";
    else if (segments.includes("node_modules")) why = "node_modules";
    else if (isAgentRulesFile(path)) why = "agent rules file";
    else if (exec.has(path)) why = "executable bit";
    else if (file.kind === "code" || SCRIPT_LIKE.test(path) || SCRIPT_LIKE_NAMES.has(segments[segments.length - 1].toLowerCase())) {
      why = "script";
    }
    else if ((file.kind === "binary" || binary.has(path)) && !DOCS_MEDIA.test(path)) why = "binary file";
    if (why) {
      docsOnly = false;
      reasons.push(`${path} (${why})`);
    }
    if (flagged.has(path)) {
      clean = false;
      if (!why) reasons.push(`${path} (scan findings)`);
    }
  }
  const findings = review.map((b) => `${b.path}: ${b.findings.slice(0, 4).join("; ")}`);
  return { clean, docsOnly, reasons: reasons.slice(0, 5), ...(findings.length > 0 ? { findings } : {}) };
}

/** A copy of `files` without agent rules files (never installed). */
export function withoutAgentRulesFiles<T>(files: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [path, content] of Object.entries(files)) {
    if (!isAgentRulesFile(path)) out[path] = content;
  }
  return out;
}

/** Text of the refusal, listing up to `max` blocking files. */
export function blockingSummary(gate: BundleGateResult, max = 10): string {
  const lines = gate.blocking
    .slice(0, max)
    .map((b) => `    ${b.path}: ${b.findings.slice(0, 4).join("; ") || "cannot be scanned"}`);
  if (gate.blocking.length > max) lines.push(`    ... and ${gate.blocking.length - max} more`);
  return lines.join("\n");
}

function printFileFindings(files: readonly BlockingFile[], title: string, color: (s: string) => string, max = 10): void {
  if (files.length === 0) return;
  console.log(color(`  ${title}:`));
  for (const f of files.slice(0, max)) console.log(color(`    ${f.path}: ${f.findings.slice(0, 4).join("; ")}`));
  if (files.length > max) console.log(color(`    ... and ${files.length - max} more`));
}

/**
 * Print the gate's result. Returns the refusal message when the install must
 * stop, or null when it may go ahead.
 */
export function reportBundleGate(gate: BundleGateResult, label: string): string | null {
  const color = gate.verdict === "PASS" ? green : gate.verdict === "CONCERNS" ? yellow : red;
  const fileCount = gate.scan.files.length;
  console.log(
    `  ${bold("Bundle scan:")} ${color(gate.verdict)} ${dim(`(${fileCount} file${fileCount === 1 ? "" : "s"}, lowest score ${gate.score}/100)`)}`,
  );
  for (const path of gate.agentRulesFiles) {
    console.log(yellow(`  Not installed: ${path} (agent rules file)`));
  }
  printFileFindings(gate.review ?? [], "Needs a platform verdict for this exact folder", yellow);
  printFileFindings(gate.listed ?? [], "Listed (does not block)", dim);
  if (gate.blocking.length === 0) return null;
  const summary = blockingSummary(gate);
  if (gate.forced) {
    console.log(red(`  --force: installing ${label} despite blocking findings in ${gate.blocking.length} file(s):\n${summary}`));
    return null;
  }
  return (
    `Refusing to install ${label}: blocking findings in ${gate.blocking.length} bundled file(s):\n${summary}\n` +
    "  Use --force to install anyway (not recommended)."
  );
}

/** Files that a local copy never takes from a source folder. */
const LOCAL_SKIP_NAMES = new Set([".vskill-source.json", ".vskill-meta.json"]);

function decodeLocal(bytes: Buffer): string | Uint8Array {
  if (bytes.includes(0)) return new Uint8Array(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return new Uint8Array(bytes);
  }
}

export interface LocalBundle {
  files: BundleFiles;
  executables: string[];
  /** Symbolic links: never scanned, never copied. */
  symlinks: string[];
}

/**
 * Read every file under a local folder as a bundle: text as strings, other
 * files as bytes, executable bits recorded. Symbolic links are listed and
 * left out (the copy skips them too); VCS metadata is left out.
 */
export function readLocalBundle(root: string): LocalBundle {
  const files: BundleFiles = {};
  const executables: string[] = [];
  const symlinks: string[] = [];
  const walk = (dir: string, rel: string): void => {
    for (const name of readdirSync(dir).sort()) {
      if (LOCAL_SKIP_NAMES.has(name)) continue;
      const full = join(dir, name);
      const relPath = rel ? `${rel}/${name}` : name;
      if (isVcsMetadataPath(relPath)) continue;
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        symlinks.push(relPath);
      } else if (st.isDirectory()) {
        walk(full, relPath);
      } else if (st.isFile()) {
        files[relPath] = decodeLocal(readFileSync(full));
        if ((st.mode & 0o111) !== 0) executables.push(relPath);
      }
    }
  };
  walk(root, "");
  return { files, executables, symlinks };
}
