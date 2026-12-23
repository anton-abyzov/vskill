// ---------------------------------------------------------------------------
// The install gate every `vskill install` / `add` / `update` path runs before
// it writes a skill: one whole-bundle Tier 1 scan (SKILL.md and every other
// file of the bundle, each with its own verdict), then a decision.
//
// Blocking unless --force:
//   - any file whose verdict is not PASS (FAIL, or CONCERNS: a HIGH finding in
//     a script, a prose directive, a bundled node_modules, an archive or
//     executable that cannot be scanned);
//   - any HIGH or CRITICAL finding in a file with the executable bit.
// Agent rules files (CLAUDE.md, AGENTS.md, .cursorrules, ...) are reported
// and never installed; a file flagged only for being one does not block.
//
// The bundle hash (lockfile/bundle-hash.ts) is taken over the same files the
// scan read, before anything is dropped or rewritten.
// ---------------------------------------------------------------------------

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runTier1BundleScan, isAgentRulesFile } from "../scanner/index.js";
import type { BundleFiles, BundleScanResult, ScanVerdict } from "../scanner/index.js";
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
  /** Files that block without --force, with the reasons. */
  blocking: BlockingFile[];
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

function describeFindings(findings: BundleScanResult["files"][number]["findings"]): string[] {
  return [...findings]
    .filter((f) => f.severity !== "info")
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
    .map((f) => `${f.patternId} [${f.severity}] ${f.patternName}${f.lineNumber ? ` (line ${f.lineNumber})` : ""}`);
}

/** Scan a whole bundle and decide whether it may be installed. */
export function gateBundle(files: BundleFiles, opts: BundleGateOptions = {}): BundleGateResult {
  const scan = runTier1BundleScan(files);
  const exec = new Set((opts.executables ?? []).map(normalizeBundlePath));
  const blocking: BlockingFile[] = [];
  for (const file of scan.files) {
    const serious = file.findings.filter((f) => f.severity !== "info");
    const onlyShape = serious.length > 0 && serious.every((f) => SHAPE_ONLY_IDS.has(f.patternId));
    const execHigh = exec.has(file.path) && serious.some((f) => f.severity === "critical" || f.severity === "high");
    if ((file.verdict !== "PASS" && !onlyShape) || execHigh) {
      blocking.push({ path: file.path, findings: describeFindings(file.findings) });
    }
  }
  const agentRulesFiles = Object.keys(files).map(normalizeBundlePath).filter(isAgentRulesFile).sort();
  const forced = blocking.length > 0 && !!opts.force;
  return {
    ok: blocking.length === 0 || forced,
    verdict: scan.verdict,
    score: scan.score,
    blocking,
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
 * prose (or plain media), nothing has the executable bit, and there is no
 * node_modules folder, archive or agent rules file. `clean` holds when no
 * file has any finding above info and nothing was forced past the gate.
 */
export interface BundleFacts {
  clean: boolean;
  docsOnly: boolean;
  /** Up to five reasons the bundle is not docs-only or not clean. */
  reasons: string[];
}

export function bundleFacts(gate: BundleGateResult, executables: readonly string[] = []): BundleFacts {
  const reasons: string[] = [];
  let docsOnly = true;
  let clean = !gate.forced && gate.blocking.length === 0;
  const exec = new Set(executables.map(normalizeBundlePath));
  const binary = new Set(gate.binaryPaths ?? []);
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
    if (file.findings.some((f) => f.severity !== "info")) {
      clean = false;
      if (!why) reasons.push(`${path} (scan findings)`);
    }
  }
  return { clean, docsOnly, reasons: reasons.slice(0, 5) };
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
