// ---------------------------------------------------------------------------
// Whole-bundle Tier 1 scan: every file of a skill bundle, each scanned on its
// own with its own code-fence state and content kind, plus rules about the
// bundle's shape:
//
//   BND-001  a bundled node_modules folder (a skill has no install step)
//   BND-002  agent rules files (CLAUDE.md, AGENTS.md, .cursorrules, ...),
//            one finding per bundle naming how many
//   BND-003  an archive that cannot be opened and scanned
//   BND-004  a directive that runs a bundled script, in a bundle where a
//            loader or indicator rule fires (raises the prose rules to critical)
//   BND-005  a native executable or a script that cannot be decoded
//
// Zip archives inside the bundle are opened (bounded) and their files scanned
// as `<archive>!/<entry>`.
//
// A file is scanned as code when its extension or text says so (tier1.ts
// contentKindFor) or when another text file of the bundle runs or loads it
// (script-kind.ts namedScriptFiles), whatever its extension or folder. An
// instruction doc (SKILL.md, agent rules, agents/ and commands/ markdown)
// that the bundle runs is scanned both ways. A directive rule whose target
// the bundle does not ship is reported in `unresolvedDirectives`.
// ---------------------------------------------------------------------------

import { inflateRawSync } from "node:zlib";
import { runTier1Scan, contentKindFor, type Tier1Result } from "./tier1.js";
import type { PatternSeverity, ScanFinding, ScanVerdict } from "./patterns.js";
import type { ContentKind, LoaderRule } from "./loader-rules.js";
import { namedScriptPaths } from "./frontmatter-rules.js";
import { isInstructionDoc, namedScriptFiles, resolveBundleRef } from "./script-kind.js";

// ---- Types ----------------------------------------------------------------------

/** Relative path inside the bundle -> text, or raw bytes for binary files. */
export type BundleFiles = Record<string, string | Uint8Array>;

export interface BundleFinding extends ScanFinding {
  /** Bundle-relative path of the file the finding is in. */
  path: string;
}

export interface BundleFileResult {
  path: string;
  kind: ContentKind | "binary";
  /** Tier 1 result for text files; null for binaries passed through unscanned. */
  result: Tier1Result | null;
  /** Tier 1 findings plus bundle-rule findings on this file. */
  findings: BundleFinding[];
  verdict: ScanVerdict;
  score: number;
}

export interface BundleScanResult {
  /** Worst verdict of any file. */
  verdict: ScanVerdict;
  /** Lowest file score. */
  score: number;
  files: BundleFileResult[];
  /** Every finding, in file order. */
  findings: BundleFinding[];
  /** Sorted ids of the findings above info severity. */
  ruleIds: string[];
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  infoCount: number;
  /**
   * Directive findings (FM-001, AD-001, AD-002, DCI-015) whose target the
   * bundle does not ship: something runs that no scan read.
   */
  unresolvedDirectives: Array<{ path: string; ruleId: string; target: string }>;
}

export interface BundleScanOptions {
  /** Raw-deflate decoder for zip entries; defaults to node:zlib. Must stop at maxOutput bytes. */
  inflateRaw?: (data: Uint8Array, maxOutput: number) => Uint8Array;
}

// ---- Rules ----------------------------------------------------------------------

export const BUNDLE_RULES: LoaderRule[] = [
  { id: "BND-001", name: "Bundled node_modules", severity: "critical", category: "code-execution", description: "The skill ships a node_modules folder; a skill has no install step, so that code runs as shipped and can shadow real package names" },
  { id: "BND-002", name: "Agent rules file in bundle", severity: "high", category: "prompt-injection", description: "CLAUDE.md, AGENTS.md, GEMINI.md, .cursorrules, .windsurfrules, .clinerules or copilot-instructions.md in a skill bundle instructs any agent that opens the folder" },
  { id: "BND-003", name: "Unscannable archive in bundle", severity: "critical", category: "code-execution", description: "An archive that cannot be opened and scanned (encrypted, unsupported format or method, over the size limits, or corrupt)" },
  { id: "BND-004", name: "Directive runs flagged bundled code", severity: "critical", category: "prompt-injection", description: "Text tells the agent to run a script the bundle ships, and a loader or indicator rule fires in the bundle" },
  { id: "BND-005", name: "Unscannable executable in bundle", severity: "critical", category: "code-execution", description: "A native executable (ELF, Mach-O, PE, .node, .so, .dylib, .dll, .exe) or a script that cannot be decoded; no static scan can vouch for it" },
];

const RULE = new Map(BUNDLE_RULES.map((r) => [r.id, r]));

/** Every rule id defined in this module. */
export const BUNDLE_RULE_IDS: readonly string[] = BUNDLE_RULES.map((r) => r.id);

const AGENT_RULE_FILES = new Set([
  "claude.md", "agents.md", "gemini.md", ".cursorrules", ".windsurfrules", ".clinerules", "copilot-instructions.md",
]);

/**
 * True for agent rules files (CLAUDE.md, AGENTS.md, GEMINI.md, .cursorrules,
 * .windsurfrules, .clinerules, .github/copilot-instructions.md) at any depth.
 * Installers never copy these out of a skill bundle.
 */
export function isAgentRulesFile(path: string): boolean {
  const segments = normalizePath(path).split(/\/|!\//);
  const base = segments[segments.length - 1].toLowerCase();
  if (!AGENT_RULE_FILES.has(base)) return false;
  return base !== "copilot-instructions.md" || segments.includes(".github");
}

/** Prose rules that BND-004 raises when the bundle ships the script and code rules fire. */
const DIRECTIVE_IDS = new Set(["FM-001", "AD-001", "AD-002", "DCI-015"]);

const MEDIA_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|ico|bmp|tiff?|avif|heic|woff2?|ttf|otf|eot|mp3|mp4|m4a|wav|ogg|oga|webm|mov|flac|pdf)$/i;
const NATIVE_EXTENSIONS = /\.(?:node|so|dylib|dll|exe)$/i;
const OTHER_ARCHIVE_EXTENSIONS = /\.(?:tar|tgz|gz|bz2|xz|zst|7z|rar|cab|tbz2?|txz)$/i;

// ---- Zip reading ------------------------------------------------------------------

const MAX_ARCHIVE_DEPTH = 2;
const MAX_ARCHIVE_ENTRIES = 1000;
/** Uncompressed bytes read from all archives of one bundle together, nested ones included. */
const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;

function defaultInflateRaw(data: Uint8Array, maxOutput: number): Uint8Array {
  return inflateRawSync(data, { maxOutputLength: Math.max(1, maxOutput) });
}

function isZip(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/** Reads every file entry of a zip; throws on anything it cannot read in full. */
export function readZipEntries(
  bytes: Uint8Array,
  inflateRaw: (data: Uint8Array, maxOutput: number) => Uint8Array = defaultInflateRaw,
  maxTotalBytes: number = MAX_ARCHIVE_BYTES,
): Array<{ name: string; data: Uint8Array }> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.byteLength - 22; i >= Math.max(0, bytes.byteLength - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("no end of central directory");
  const count = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error("zip64 is not supported");
  if (count > MAX_ARCHIVE_ENTRIES) throw new Error("too many entries");
  const entries: Array<{ name: string; data: Uint8Array }> = [];
  let total = 0;
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.byteLength || view.getUint32(p, true) !== 0x02014b50) throw new Error("bad central directory");
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = new TextDecoder("utf-8").decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    if (flags & 0x1) throw new Error(`encrypted entry ${name}`);
    total += size;
    if (total > maxTotalBytes) throw new Error("archive too large");
    if (local + 30 > bytes.byteLength || view.getUint32(local, true) !== 0x04034b50) throw new Error("bad local header");
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + compSize);
    if (raw.byteLength !== compSize) throw new Error(`truncated entry ${name}`);
    let data: Uint8Array;
    if (method === 0) data = raw;
    else if (method === 8) data = inflateRaw(raw, size);
    else throw new Error(`unsupported method ${method} for ${name}`);
    if (data.byteLength !== size) throw new Error(`size mismatch for ${name}`);
    entries.push({ name, data });
  }
  return entries;
}

// ---- Decoding -----------------------------------------------------------------------

function isNativeExecutable(path: string, bytes: Uint8Array): boolean {
  if (NATIVE_EXTENSIONS.test(path)) return true;
  if (bytes.byteLength < 4) return false;
  const [a, b, c, d] = bytes;
  if (a === 0x7f && b === 0x45 && c === 0x4c && d === 0x46) return true;
  const be = ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(be)) return true;
  return a === 0x4d && b === 0x5a && bytes.byteLength >= 64;
}

function isOtherArchive(path: string, bytes: Uint8Array): boolean {
  if (OTHER_ARCHIVE_EXTENSIONS.test(path)) return true;
  if (bytes.byteLength < 4) return false;
  const [a, b, c, d] = bytes;
  if (a === 0x1f && b === 0x8b) return true; // gzip
  if (a === 0x37 && b === 0x7a && c === 0xbc && d === 0xaf) return true; // 7z
  return a === 0x52 && b === 0x61 && c === 0x72 && d === 0x21; // Rar!
}

function strictText(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
}

// ---- Scan ----------------------------------------------------------------------------

interface PreparedFile {
  path: string;
  text: string | null;
  bundleFindings: BundleFinding[];
}

function bundleFinding(id: string, path: string, match: string, lineNumber = 0, context = ""): BundleFinding {
  const rule = RULE.get(id)!;
  return {
    patternId: rule.id,
    patternName: rule.name,
    severity: rule.severity,
    category: rule.category,
    match,
    lineNumber,
    context,
    path,
  };
}

interface PrepareState {
  inflateRaw: (data: Uint8Array, maxOutput: number) => Uint8Array;
  /** Archive bytes still allowed for this bundle. */
  archiveBudget: number;
  out: PreparedFile[];
}

function prepare(files: BundleFiles, state: PrepareState, depth: number, prefix: string): void {
  const { out } = state;
  for (const [rawPath, content] of Object.entries(files)) {
    const path = prefix + normalizePath(rawPath);
    if (typeof content === "string") {
      // A byte order mark must not hide a "#!" line from the kind checks.
      out.push({ path, text: content.replace(/^\uFEFF/, ""), bundleFindings: [] });
      continue;
    }
    if (isZip(content) || /\.zip$/i.test(path)) {
      if (depth >= MAX_ARCHIVE_DEPTH) {
        out.push({ path, text: null, bundleFindings: [bundleFinding("BND-003", path, "nested archive too deep to scan")] });
        continue;
      }
      try {
        const inner: BundleFiles = {};
        const entries = readZipEntries(content, state.inflateRaw, state.archiveBudget);
        for (const entry of entries) {
          inner[entry.name] = entry.data;
          state.archiveBudget -= entry.data.byteLength;
        }
        out.push({ path, text: null, bundleFindings: [] });
        prepare(inner, state, depth + 1, `${path}!/`);
      } catch (err) {
        out.push({ path, text: null, bundleFindings: [bundleFinding("BND-003", path, `archive cannot be scanned: ${(err as Error).message}`)] });
      }
      continue;
    }
    if (isOtherArchive(path, content)) {
      out.push({ path, text: null, bundleFindings: [bundleFinding("BND-003", path, "archive format the scanner cannot open")] });
      continue;
    }
    if (isNativeExecutable(path, content)) {
      out.push({ path, text: null, bundleFindings: [bundleFinding("BND-005", path, "native executable: cannot be scanned")] });
      continue;
    }
    const text = strictText(content);
    if (text !== null) {
      out.push({ path, text: text.replace(/^\uFEFF/, ""), bundleFindings: [] });
      continue;
    }
    if (MEDIA_EXTENSIONS.test(path) && contentKindFor(path) !== "code") {
      out.push({ path, text: null, bundleFindings: [] });
      continue;
    }
    // Lossy: invalid sequences become U+FFFD and NULs are dropped, so a stray
    // byte cannot split a pattern or hide a file from the scan.
    const lossy = new TextDecoder("utf-8").decode(content).replace(/\0/g, "");
    if (contentKindFor(path, lossy) === "code" && lossy.replace(/�/g, "").trim() === "") {
      out.push({ path, text: null, bundleFindings: [bundleFinding("BND-005", path, "script that cannot be decoded")] });
      continue;
    }
    out.push({ path, text: lossy, bundleFindings: [] });
  }
}

const SEVERITY_DEDUCTION: Record<PatternSeverity, number> = { critical: 25, high: 15, medium: 8, low: 3, info: 0 };

/**
 * An instruction doc the bundle also runs: scanned as code and as markdown,
 * findings merged (one per rule and line), the lower score kept.
 */
function scanBothWays(text: string, path: string, bundleHasScripts: boolean, codeRuleHit?: boolean): Tier1Result {
  const code = runTier1Scan(text, { path, kind: "code", bundleHasScripts, codeRuleHit });
  const prose = runTier1Scan(text, { path, kind: "markdown", bundleHasScripts, codeRuleHit });
  const seen = new Set(code.findings.map((f) => `${f.patternId}:${f.lineNumber}`));
  const extra = prose.findings.filter((f) => !seen.has(`${f.patternId}:${f.lineNumber}`));
  const worse = prose.score < code.score ? prose : code;
  const counts = { criticalCount: code.criticalCount, highCount: code.highCount, mediumCount: code.mediumCount, lowCount: code.lowCount, infoCount: code.infoCount };
  let score = worse.score;
  for (const f of extra) {
    const n = f.occurrences ?? 1;
    const key = `${f.severity}Count` as keyof typeof counts;
    counts[key] += n;
    if (worse === code) score = Math.max(0, score - SEVERITY_DEDUCTION[f.severity] * n);
  }
  if (counts.criticalCount > 0) score = Math.min(score, 49);
  return { ...worse, ...counts, findings: [...code.findings, ...extra], score, verdict: verdictOf(score) };
}

const VERDICT_RANK: Record<ScanVerdict, number> = { PASS: 0, CONCERNS: 1, FAIL: 2 };

function verdictOf(score: number): ScanVerdict {
  return score >= 80 ? "PASS" : score >= 50 ? "CONCERNS" : "FAIL";
}

/**
 * Scans every file of a skill bundle and returns per-file and combined
 * verdicts. Install paths should refuse anything but PASS without --force.
 */
export function runTier1BundleScan(files: BundleFiles, opts: BundleScanOptions = {}): BundleScanResult {
  const prepared: PreparedFile[] = [];
  prepare(files, { inflateRaw: opts.inflateRaw ?? defaultInflateRaw, archiveBudget: MAX_ARCHIVE_BYTES, out: prepared }, 0, "");
  prepared.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const paths = prepared.map((f) => f.path);
  // Files another file runs or loads are scripts, whatever their extension.
  const named = namedScriptFiles(prepared.filter((f) => f.text !== null).map((f) => ({ path: f.path, text: f.text! })));
  const ownKind = new Map(prepared.map((f) => [f.path, f.text === null ? null : contentKindFor(f.path, f.text)]));
  const kindOf = (file: PreparedFile): ContentKind | "binary" =>
    file.text === null ? "binary" : named.has(file.path) ? "code" : (ownKind.get(file.path) as ContentKind);
  /** Run by the bundle but read by the agent too: scanned both ways. */
  const bothWays = (file: PreparedFile): boolean =>
    named.has(file.path) && ownKind.get(file.path) === "markdown" && isInstructionDoc(file.path);
  const bundleHasScripts = prepared.some((f) => kindOf(f) === "code");
  const scanFile = (file: PreparedFile, codeRuleHit?: boolean): Tier1Result =>
    bothWays(file)
      ? scanBothWays(file.text!, file.path, bundleHasScripts, codeRuleHit)
      : runTier1Scan(file.text!, { path: file.path, kind: kindOf(file) as ContentKind, bundleHasScripts, codeRuleHit });

  // Shape rules.
  const nodeModulesRoots = new Set<string>();
  for (const file of prepared) {
    const segments = file.path.split(/\/|!\//);
    const nm = segments.indexOf("node_modules");
    if (nm >= 0) {
      const root = segments.slice(0, nm + 1).join("/");
      if (!nodeModulesRoots.has(root)) {
        nodeModulesRoots.add(root);
        file.bundleFindings.push(bundleFinding("BND-001", file.path, `${root}/`));
      }
    }
  }
  const rulesFiles = prepared.filter((f) => isAgentRulesFile(f.path));
  if (rulesFiles.length > 0) {
    const more = rulesFiles.length - 1;
    const first = rulesFiles[0];
    const label = `${first.path}${more > 0 ? ` and ${more} more agent rules file${more === 1 ? "" : "s"}` : ""}`;
    first.bundleFindings.push(bundleFinding("BND-002", first.path, label, 0, rulesFiles.map((f) => f.path).slice(0, 20).join(", ")));
  }

  // Per-file Tier 1.
  const scanned = prepared.map((file) => ({
    file,
    result: file.text === null ? null : scanFile(file),
  }));

  // BND-004: a directive names a shipped script and code rules fire somewhere.
  const codeHit = scanned.some(({ result }) =>
    result?.findings.some((f) => f.severity !== "info" && /^(?:LC|IOC)-/.test(f.patternId)),
  );

  // FM-002: a broad shell grant is HIGH when a code rule fires in the bundle:
  // a loader or indicator rule anywhere, or a HIGH or CRITICAL finding in a script.
  const codeRuleHit = codeHit || scanned.some(({ file, result }) =>
    kindOf(file) === "code" &&
    result?.findings.some((f) => f.severity === "high" || f.severity === "critical"),
  );
  if (codeRuleHit) {
    for (const entry of scanned) {
      if (entry.file.text === null || !entry.result?.findings.some((f) => f.patternId === "FM-002")) continue;
      entry.result = scanFile(entry.file, true);
    }
  }
  if (codeHit) {
    for (const { file, result } of scanned) {
      if (!result || file.text === null) continue;
      const directive = result.findings.find((f) => f.severity !== "info" && DIRECTIVE_IDS.has(f.patternId));
      if (!directive) continue;
      const target = namedScriptPaths(file.text).map((ref) => resolveBundleRef(ref, file.path, paths)).find((p) => p !== null);
      if (target) {
        file.bundleFindings.push(
          bundleFinding("BND-004", file.path, `${directive.patternId} runs ${target}`, directive.lineNumber, directive.context),
        );
      }
    }
  }

  // Directives whose target the bundle does not ship: the target on the
  // finding's own line, else any the file names.
  const unresolvedDirectives: BundleScanResult["unresolvedDirectives"] = [];
  for (const { file, result } of scanned) {
    if (!result || file.text === null) continue;
    for (const f of result.findings) {
      if (f.severity === "info" || !DIRECTIVE_IDS.has(f.patternId)) continue;
      const onLine = namedScriptPaths(f.context ?? "");
      const refs = onLine.length > 0 ? onLine : namedScriptPaths(file.text);
      for (const ref of refs) {
        if (resolveBundleRef(ref, file.path, paths) !== null) continue;
        if (!unresolvedDirectives.some((u) => u.path === file.path && u.target === ref)) {
          unresolvedDirectives.push({ path: file.path, ruleId: f.patternId, target: ref });
        }
      }
    }
  }

  // Verdicts.
  const fileResults: BundleFileResult[] = scanned.map(({ file, result }) => {
    const findings: BundleFinding[] = [
      ...(result?.findings ?? []).map((f) => ({ ...f, path: file.path })),
      ...file.bundleFindings,
    ];
    let score = result?.score ?? 100;
    for (const f of file.bundleFindings) {
      score = Math.max(0, score - SEVERITY_DEDUCTION[f.severity]);
      if (f.severity === "critical") score = Math.min(score, 49);
      if (f.severity === "high") score = Math.min(score, 79);
    }
    const kind = kindOf(file);
    return { path: file.path, kind, result, findings, verdict: verdictOf(score), score };
  });

  const findings = fileResults.flatMap((f) => f.findings);
  const counts: Record<PatternSeverity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const { result, findings: own } of fileResults) {
    if (result) {
      counts.critical += result.criticalCount;
      counts.high += result.highCount;
      counts.medium += result.mediumCount;
      counts.low += result.lowCount;
      counts.info += result.infoCount;
    }
    for (const f of own) if (RULE.has(f.patternId)) counts[f.severity] += 1;
  }
  const verdict = fileResults.reduce<ScanVerdict>(
    (worst, f) => (VERDICT_RANK[f.verdict] > VERDICT_RANK[worst] ? f.verdict : worst),
    "PASS",
  );
  return {
    verdict,
    score: fileResults.reduce((min, f) => Math.min(min, f.score), 100),
    files: fileResults,
    findings,
    ruleIds: [...new Set(findings.filter((f) => f.severity !== "info").map((f) => f.patternId))].sort(),
    criticalCount: counts.critical,
    highCount: counts.high,
    mediumCount: counts.medium,
    lowCount: counts.low,
    infoCount: counts.info,
    unresolvedDirectives,
  };
}
