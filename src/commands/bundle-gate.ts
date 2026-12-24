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
//   - review: any other HIGH or CRITICAL finding, in any file, reference
//     docs included, and one a markdown code block lowered to info for the
//     score (ScanFinding.fencedFrom). It does not refuse by itself: the install goes ahead
//     when verified-skill.com approved exactly this Git tree, and otherwise
//     goes through the unverified decision (install-trust.ts settleBundle).
//   - listed: MEDIUM or lower findings. Printed, never refused.
// Without a verdict for the exact tree, only a positively inert bundle
// installs with no question (scanner/inert.ts, bundleFacts below): inert
// file types only, no review finding, no text that runs a bundle file or a
// variable path, no script by name or sniff (scanner/script-kind.ts), no
// executable bit and no directive whose target the bundle does not ship.
// Agent rules files (CLAUDE.md, AGENTS.md, .cursorrules, ...) are reported
// and never installed; a file flagged only for being one does not block.
//
// The bundle hash (lockfile/bundle-hash.ts) is taken over the same files the
// scan read, before anything is dropped or rewritten.
// ---------------------------------------------------------------------------

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runTier1BundleScan, runTier1Scan, isAgentRulesFile } from "../scanner/index.js";
import { executionHits, inertFileType, MEDIA_TEXT_SCAN_MAX, mediaNotInert, mediaTextRuns } from "../scanner/inert.js";
import type { BundleFiles, BundleScanResult, ScanFinding, ScanVerdict } from "../scanner/index.js";
import { ADVISORY_IDS, isHardFailFinding } from "../scanner/judge-guard.js";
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
  /** Files with findings that never refuse an install (medium or lower). */
  listed: BlockingFile[];
  /**
   * Why the bundle is not positively inert, apart from findings and the
   * structural facts bundleFacts checks: a file type that is not inert, a
   * data file with code-rule findings, a text that runs a bundle file or a
   * variable path (scanner/inert.ts).
   */
  notInert?: string[];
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

/** The severity the gate weighs: a fenced HIGH or CRITICAL keeps its pre-fence severity. */
function gateSeverity(f: Pick<ScanFinding, "severity" | "fencedFrom">): ScanFinding["severity"] {
  return f.severity === "info" && f.fencedFrom ? f.fencedFrom : f.severity;
}

function describeFindings(findings: readonly ScanFinding[]): string[] {
  return [...findings]
    .filter((f) => gateSeverity(f) !== "info")
    .sort((a, b) => SEVERITY_ORDER[gateSeverity(a)] - SEVERITY_ORDER[gateSeverity(b)])
    .map((f) =>
      `${f.patternId} [${gateSeverity(f)}${f.severity === "info" && f.fencedFrom ? " in a code block" : ""}] ${f.patternName}` +
      `${f.lineNumber ? ` (line ${f.lineNumber})` : ""}`);
}

/**
 * Which group a finding falls in (see the header), or null for one the gate
 * ignores (info). A HIGH or CRITICAL finding the markdown code-block context
 * lowered to info (`fencedFrom`) is a review finding here: a fence does not
 * stop an agent from running the line. Its score and listing stay lowered.
 */
export function findingGroup(
  f: Pick<ScanFinding, "patternId" | "severity" | "category" | "match" | "fencedFrom">,
): "blocking" | "review" | "listed" | "shape" | null {
  if (f.severity === "info") return f.fencedFrom ? "review" : null;
  if (isHardFailFinding(f)) return "blocking";
  if (SHAPE_ONLY_IDS.has(f.patternId)) return "shape";
  return f.severity === "critical" || f.severity === "high" ? "review" : "listed";
}

/**
 * Review findings of one plugin command file: agent instructions like
 * SKILL.md, so any HIGH or CRITICAL finding outside the hard-fail set.
 */
export function commandReviewFindings(content: string): string[] {
  const findings = runTier1Scan(content).findings.filter((f) => findingGroup(f) === "review");
  return describeFindings(findings);
}

/** Rule ids a data file raises when scanned as code (any finding above info, prompt rules aside). */
function dataFileCodeHits(path: string, text: string): string[] {
  return runTier1Scan(text, { path, kind: "code" }).findings
    .filter((f) => f.severity !== "info" && f.category !== "prompt-injection")
    .map((f) => f.patternId);
}

/** LC-004 (opaque literal) skips image, font and PDF data by design: embedded metadata blobs and signatures are base64. */
const MEDIA_TEXT_SKIP_IDS: ReadonlySet<string> = new Set(["LC-004"]);

/**
 * Why well-formed media bytes are not inert because of the text they carry
 * (scanner/inert.ts mediaTextRuns), or null. Only media names are read; a
 * file over the size cap is not inert. A finding here never blocks: it only
 * takes inertness away, so a chance byte run cannot refuse an install.
 */
function mediaTextNotInert(path: string, bytes: Uint8Array): string | null {
  if (!DOCS_MEDIA.test(path)) return null;
  if (bytes.length > MEDIA_TEXT_SCAN_MAX) return "media file too large to scan its text";
  const text = mediaTextRuns(bytes);
  if (text === "") return null;
  const hits = runTier1Scan(text, { kind: "code" }).findings
    .filter((f) => !MEDIA_TEXT_SKIP_IDS.has(f.patternId) && !ADVISORY_IDS.has(f.patternId) &&
      (findingGroup(f) === "blocking" || findingGroup(f) === "review"));
  if (hits.length === 0) return null;
  return `media file carries text that matches a scan rule: ${[...new Set(hits.map((f) => f.patternId))].slice(0, 3).join(", ")}`;
}

/** Why the bundle is not inert, beyond findings and structural facts (scanner/inert.ts). */
function notInertReasons(files: BundleFiles, scan: BundleScanResult): string[] {
  const reasons: string[] = [];
  const text = new Map(Object.entries(files).map(([p, c]) => [normalizeBundlePath(p), typeof c === "string" ? c.replace(/^\uFEFF/, "") : null]));
  const raw = new Map(Object.entries(files).map(([p, c]) => [normalizeBundlePath(p), c]));
  const paths = scan.files.map((f) => f.path);
  for (const file of scan.files) {
    const segments = file.path.split(/\/|!\//);
    const base = segments[segments.length - 1].toLowerCase();
    // bundleFacts names these itself.
    if (file.path.includes("!/") || segments.includes("node_modules") || isAgentRulesFile(file.path) ||
      SCRIPT_LIKE.test(file.path) || SCRIPT_LIKE_NAMES.has(base)) continue;
    const body = text.get(file.path) ?? null;
    // Media is inert only when well formed: SVG without active content,
    // other formats ending exactly where their structure ends.
    const content = raw.get(file.path);
    const media = mediaNotInert(file.path, content ?? null) ?? (content instanceof Uint8Array ? mediaTextNotInert(file.path, content) : null);
    if (media) {
      reasons.push(`${file.path} (${media})`);
      continue;
    }
    const type = file.kind === "code"
      ? null
      : inertFileType(file.path, file.kind === "binary" ? null : body, content instanceof Uint8Array ? content : undefined);
    if (type === null) {
      // Scripts and binaries are named by bundleFacts; this is any other file type.
      if (file.kind !== "code" && file.kind !== "binary") reasons.push(`${file.path} (not an inert file type)`);
    } else if (type === "data" && body !== null) {
      const ids = dataFileCodeHits(file.path, body);
      if (ids.length > 0) reasons.push(`${file.path} (data file with code findings: ${[...new Set(ids)].slice(0, 3).join(", ")})`);
    }
    if (file.kind === "code" || body === null) continue;
    for (const hit of executionHits(body, paths, file.path).slice(0, 2)) {
      reasons.push(`${file.path}:${hit.line} (${hit.verb}: ${hit.target})`);
    }
  }
  return reasons;
}

/** Scan a whole bundle and decide whether it may be installed. */
export function gateBundle(files: BundleFiles, opts: BundleGateOptions = {}): BundleGateResult {
  const scan = runTier1BundleScan(files);
  const blocking: BlockingFile[] = [];
  const review: BlockingFile[] = [];
  const listed: BlockingFile[] = [];
  for (const file of scan.files) {
    const groups = { blocking: [] as FileFinding[], review: [] as FileFinding[], listed: [] as FileFinding[] };
    for (const f of file.findings) {
      const group = findingGroup(f);
      if (group !== null && group !== "shape") groups[group].push(f);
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
    notInert: notInertReasons(files, scan),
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
 * verdict for its exact tree. `docsOnly` holds when the bundle is
 * positively inert in shape (scanner/inert.ts): every file has an inert
 * type (markdown, plain media, a licence, a data file without code
 * findings), no file is run or loaded by another or reads as code, no text
 * runs a bundle file or a variable path, nothing has the executable bit, no
 * directive runs something the bundle does not ship, and there is no
 * node_modules folder, archive or agent rules file. `clean` holds when no
 * directive target is missing, no file has a blocking or review finding
 * (any HIGH or CRITICAL) and nothing was forced past the gate; listed
 * findings (medium or lower) do not count. Both together are the only
 * silent install without a verdict.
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
  for (const why of gate.notInert ?? []) {
    docsOnly = false;
    reasons.push(why);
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
