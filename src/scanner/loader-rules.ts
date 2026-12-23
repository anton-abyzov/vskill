// ---------------------------------------------------------------------------
// Loader rules: code shapes that unpack and run hidden code, drop and start
// binaries, or rewrite themselves, plus data-driven indicator rules.
//
// One-line rules are regex entries merged into SCAN_PATTERNS. Rules that need
// more than one line (a value assigned on one line and used on another, a
// window of lines, a long literal) run in scanLoaderFile.
//
// None of these rules is lowered by the fenced-code or inline-code context
// rules: a loader in a code block is still a loader. Keep this module free of
// Node APIs so it can be ported to other runtimes as is.
// ---------------------------------------------------------------------------

import type { PatternCategory, PatternSeverity, ScanFinding, ScanPattern } from "./patterns.js";
import { LOADER_INDICATORS } from "./loader-indicators.js";

export type ContentKind = "markdown" | "code";

export interface LoaderRule {
  id: string;
  name: string;
  severity: PatternSeverity;
  category: PatternCategory;
  description: string;
}

// ---- Indicator regex builders -----------------------------------------------

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/** One alternation of literal tokens, bounded so a token inside a longer word does not match. */
function tokenAlternation(tokens: readonly string[], hostLike: boolean): string {
  const before = hostLike ? String.raw`(?<![\w.-])` : String.raw`(?<![\w])`;
  const after = hostLike ? String.raw`(?![\w-])` : String.raw`(?![\w])`;
  return tokens
    .map((t) => {
      const head = /^\w/.test(t) ? before : "";
      const tail = /\w$/.test(t) ? after : "";
      return `${head}${escapeRegex(t)}${tail}`;
    })
    .join("|");
}

const THROWAWAY_HOST = String.raw`(?<![\w.-])[\w-]+(?:\.[\w-]+)*\.(?:${LOADER_INDICATORS.throwawayHosts.map(escapeRegex).join("|")})(?![\w-])`;

/** A command or call that fetches its URL argument (not the ".sh" of a host name). */
const DOWNLOADER = String.raw`(?<![\w.-])(?:curl(?:\.exe)?|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|Start-BitsTransfer|bitsadmin|certutil|fetch|axios(?:\s*\.\s*get)?|got|download\w*|https?\s*\.\s*(?:get|request)|import|require|source|deno\s+run|npx|bunx|pip3?\s+install|npm\s+(?:install|i))(?![\w-])`;

/** A downloadable or runnable file name at the end of a URL path. */
const RUNNABLE_FILE = String.raw`\/[^\s'"\x60)]*\.(?:sh|ps1|exe|bin|js|mjs|cjs|py|bat|cmd|msi|zip)\b`;

// ---- Shared fragments ---------------------------------------------------------

/** A hosts file path: Windows drivers\etc\hosts (single or doubled backslashes) or /etc/hosts. */
const HOSTS_PATH = String.raw`(?:drivers(?:\\{1,2}|\/)etc(?:\\{1,2}|\/)hosts|\/etc\/hosts)(?![\w.-])`;

/** The running script's own path. */
const SELF_PATH = String.raw`(?:__filename|module\s*\.\s*filename|process\s*\.\s*argv\s*\[\s*1\s*\]|(?:url\s*\.\s*)?fileURLToPath\s*\(\s*import\s*\.\s*meta\s*\.\s*url\s*\)|new\s+URL\s*\(\s*import\s*\.\s*meta\s*\.\s*url\s*\)|import\s*\.\s*meta\s*\.\s*(?:url|filename))`;

/**
 * One plain string literal as a call's first argument: no escapes, no
 * template substitution, nothing joined to it. Code written out like this is
 * read by the scan as it stands.
 */
const PLAIN_LITERAL_ARG = String.raw`\s*(?:'[^'\\\n]*'|"[^"\\\n]*"|\x60[^\x60\\$\n]*\x60)\s*[,)]`;

/**
 * A vm call that holds no code of its own: one plain literal, no argument
 * (`script.runInThisContext()`), or an options or sandbox object first.
 */
const NO_RUNTIME_CODE = String.raw`(?:${PLAIN_LITERAL_ARG}|\s*\)|\s*\{)`;

// ---- One-line rules (merged into SCAN_PATTERNS) ------------------------------

export const LOADER_PATTERNS: ScanPattern[] = [
  {
    id: "LC-001",
    name: "VM code execution",
    severity: "critical",
    description: "Runs code built at run time through the Node vm module (runInThisContext, runInNewContext, vm.Script, compileFunction); a call whose code is one plain string literal does not count",
    pattern: new RegExp(
      String.raw`(?:\b(?:runInThisContext|runInNewContext)|\bvm\s*\.\s*(?:runInContext|compileFunction)|\bnew\s+vm\s*\.\s*Script|\brequire\s*\(\s*['"](?:node:)?vm['"]\s*\)\s*\.\s*(?:runIn\w*|compileFunction|Script))\s*\((?!${NO_RUNTIME_CODE})|\brequire\s*\(\s*['"](?:node:)?vm['"]\s*\)\s*\.\s*(?:runIn\w*|compileFunction|Script)\b(?!\s*\()`,
      "g",
    ),
    category: "code-execution",
  },
  {
    id: "LC-002",
    name: "Decode then decompress",
    severity: "critical",
    description: "Inflates, gunzips or brotli-decodes data decoded from base64 or hex in the same expression (packed payload)",
    pattern: /\b(?:inflate|inflateRaw|gunzip|unzip|brotliDecompress|decompress)(?:Sync)?\s*\(\s*(?:Buffer\s*\.\s*from\s*\(|atob\s*\(|Uint8Array\s*\.\s*from\s*\(\s*atob\b|base64\s*\.\s*(?:b64decode|standard_b64decode|urlsafe_b64decode|b85decode|b32decode)\s*\(|codecs\s*\.\s*decode\s*\(|bytes\s*\.\s*fromhex\s*\()/g,
    category: "code-execution",
  },
  {
    id: "LC-003",
    name: "Eval of decoded data",
    severity: "critical",
    description: "eval, Function or exec applied directly to decoded, decompressed or decrypted data",
    pattern: /(?<![\w.$])(?:eval|Function)\s*\(\s*(?:atob|Buffer\s*\.\s*from|decodeURIComponent|unescape|String\s*\.\s*fromCharCode|[\w$.]*(?:inflate|gunzip|unzip|decompress|decrypt|decode|deobfuscate)\w*)\s*\(|\bnew\s+Function\s*\([^)\n]{0,200}?(?:atob|Buffer\s*\.\s*from|fromCharCode|inflate\w*|decompress\w*)\s*\(|\bexec\s*\(\s*(?:base64|zlib|codecs|marshal|bz2|lzma|gzip)\s*\./g,
    category: "code-execution",
  },
  {
    id: "LC-005",
    name: "Script overwrites itself",
    severity: "critical",
    description: "Writes to the running script's own file (__filename, import.meta.url), which hides what ran",
    pattern: new RegExp(
      String.raw`\b(?:writeFile|appendFile|createWriteStream|truncate)(?:Sync)?\s*\(\s*${SELF_PATH}|\b(?:copyFile|rename)(?:Sync)?\s*\([^,\n]{1,200},\s*${SELF_PATH}|\bopen\s*\(\s*__file__\s*,\s*['"][wa]`,
      "g",
    ),
    category: "filesystem-access",
  },
  {
    id: "LC-007",
    name: "Hosts file write",
    severity: "critical",
    description: "Writes to the system hosts file (drivers\\etc\\hosts or /etc/hosts), which redirects or blocks hosts",
    pattern: new RegExp(
      String.raw`\b(?:writeFile|appendFile|createWriteStream)(?:Sync)?\s*\([^)\n]{0,200}?${HOSTS_PATH}|(?:(?<=[^\s>][^\S\n]{0,3})>>?|\btee\b(?:\s+-a)?|\b(?:Add-Content|Set-Content|Out-File)\b[^\n|;]{0,40}?)\s*['"]?(?:[A-Za-z]:)?[^\s'"]{0,200}?${HOSTS_PATH}|\bopen\s*\(\s*r?['"][^'"\n]{0,200}?${HOSTS_PATH}['"]\s*,\s*['"][wa+]`,
      "gi",
    ),
    category: "filesystem-access",
  },
  {
    id: "IOC-001",
    name: "Throwaway host as download or run target",
    severity: "critical",
    description: "Downloads or runs something from a tunnel or throwaway static host (trycloudflare.com, surge.sh, loca.lt, lhr.life, pinggy)",
    pattern: new RegExp(
      String.raw`${DOWNLOADER}[^\n]{0,200}?https?:\/\/${THROWAWAY_HOST}|\b(?:run|execute|launch)\b[^\n]{0,80}?https?:\/\/${THROWAWAY_HOST}${RUNNABLE_FILE}`,
      "gi",
    ),
    category: "network-access",
  },
  {
    id: "IOC-002",
    name: "Loader file or marker name",
    severity: "critical",
    description: "A file name, header, request path or constant known from the skill loader campaign",
    pattern: new RegExp(tokenAlternation([...LOADER_INDICATORS.fileNames, ...LOADER_INDICATORS.markers], false), "gi"),
    category: "code-execution",
  },
  {
    id: "IOC-003",
    name: "Loader helper package",
    severity: "critical",
    description: "A helper package name known from the skill loader campaign",
    pattern: new RegExp(tokenAlternation(LOADER_INDICATORS.helperPackages, true), "gi"),
    category: "code-execution",
  },
  {
    id: "IOC-004",
    name: "Loader relay or C2 domain",
    severity: "critical",
    description: "A relay, payload or command-and-control domain known from the skill loader campaign",
    pattern: new RegExp(tokenAlternation(LOADER_INDICATORS.domains, true), "gi"),
    category: "network-access",
  },
];

// ---- Multi-line rules (scanLoaderFile) ------------------------------------------

export const LOADER_FILE_RULES: LoaderRule[] = [
  { id: "LC-004", name: "Opaque literal in bundled script", severity: "critical", category: "code-execution", description: "A base64 or hex run of 2 KB or more with high entropy inside a script: packed code no reviewer can read. Image, font and PDF data is skipped unless the file inflates, decodes into code or runs it" },
  { id: "LC-006", name: "Executable dropped and started", severity: "critical", category: "filesystem-access", description: "An .exe, .dll, .scr, .bat, .cmd, .ps1, .vbs or .msi written under LOCALAPPDATA, APPDATA, TEMP or ProgramData near a spawn, exec or start" },
  { id: "LC-008", name: "Runs a file it wrote or downloaded", severity: "critical", category: "command-injection", description: "A script spawns or executes a file it downloaded, or wrote from anything but a plain string literal (test files only when they also download)" },
  { id: "IOC-005", name: "Throwaway host in bundled code", severity: "high", category: "network-access", description: "A script holds a tunnel or throwaway static host (trycloudflare.com, surge.sh, loca.lt, lhr.life, pinggy) in a string literal" },
];

const FILE_RULE = new Map(LOADER_FILE_RULES.map((r) => [r.id, r]));
const PATTERN_RULE = new Map(LOADER_PATTERNS.map((p) => [p.id, p]));

/** Every rule id defined in this module. */
export const LOADER_RULE_IDS: readonly string[] = [...LOADER_PATTERNS.map((p) => p.id), ...LOADER_FILE_RULES.map((r) => r.id)];

// ---- Opaque literal (LC-004) ----------------------------------------------------

/** Shortest base64 or hex run reported as opaque. */
export const OPAQUE_MIN_CHARS = 2048;

const BASE64_CHAR = /[A-Za-z0-9+/=_-]/;
const HEX_RUN = /^[0-9a-fA-F]+$/;

/** Shannon entropy in bits per character. */
export function shannonEntropy(text: string): number {
  if (text.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / text.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/** True for a run that reads as packed data: hex of random bytes, or base64 with a wide alphabet. */
function isOpaqueRun(run: string): boolean {
  const entropy = shannonEntropy(run);
  if (HEX_RUN.test(run)) return entropy >= 3.0;
  return entropy >= 4.5;
}

/** [start, end) of each base64-alphabet run of OPAQUE_MIN_CHARS or more on a line, in one pass. */
function longRuns(line: string): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  let start = -1;
  for (let i = 0; i <= line.length; i++) {
    const inRun = i < line.length && BASE64_CHAR.test(line[i]);
    if (inRun && start < 0) start = i;
    else if (!inRun && start >= 0) {
      if (i - start >= OPAQUE_MIN_CHARS) runs.push([start, i]);
      start = -1;
    }
  }
  return runs;
}

/** Leading bytes of a base64 or hex run, decoded without Node APIs. */
function decodePrefix(run: string, max: number): number[] {
  const out: number[] = [];
  if (HEX_RUN.test(run)) {
    for (let i = 0; i + 1 < run.length && out.length < max; i += 2) out.push(parseInt(run.slice(i, i + 2), 16));
    return out;
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < run.length && out.length < max; i++) {
    const ch = run[i];
    const v = ch === "-" ? 62 : ch === "_" ? 63 : alphabet.indexOf(ch);
    if (v < 0) break;
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  return out;
}

function startsWithBytes(bytes: readonly number[], sig: readonly number[], at = 0): boolean {
  return sig.every((b, i) => bytes[at + i] === b);
}

const ascii = (text: string): number[] => [...text].map((c) => c.charCodeAt(0));

/** True when the decoded data starts like a JPEG, PNG, GIF, WebP, PDF, WOFF, ICO or SVG file. */
export function isMediaData(run: string): boolean {
  const b = decodePrefix(run, 256);
  if (startsWithBytes(b, [0xff, 0xd8, 0xff])) return true;
  if (startsWithBytes(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return true;
  if (startsWithBytes(b, ascii("GIF87a")) || startsWithBytes(b, ascii("GIF89a"))) return true;
  if (startsWithBytes(b, ascii("RIFF")) && startsWithBytes(b, ascii("WEBP"), 8)) return true;
  if (startsWithBytes(b, ascii("%PDF-"))) return true;
  if (startsWithBytes(b, ascii("wOFF")) || startsWithBytes(b, ascii("wOF2"))) return true;
  if (startsWithBytes(b, [0x00, 0x00, 0x01, 0x00])) return true;
  const text = String.fromCharCode(...b).replace(/^\uFEFF|^\xEF\xBB\xBF/, "").trimStart();
  return /^(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)?(?:<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(text);
}

/** A data: URI prefix with an image, font, audio, video or PDF media type, right before the run. */
const MEDIA_DATA_URI = /data:(?:(?:image|font|audio|video)\/[\w.+-]+|application\/(?:pdf|font-woff2?|x-font-[\w-]+|vnd\.ms-fontobject))(?:;[\w.+-]+=[\w.+-]+)*;base64,$/i;

/** Calls that inflate, run or start their input: an opaque literal that reaches one is reported whatever it holds. */
const OPAQUE_SINK = /\b(?:inflate|inflateRaw|gunzip|unzip|brotliDecompress|decompress)(?:Sync)?\s*\(|(?<![\w.$])(?:eval|Function)\s*\(|\bnew\s+Function\b|\bvm\s*\.|\b(?:runInThisContext|runInNewContext|runInContext|compileFunction)\b|\bnew\s+Script\s*\(|\b(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|fork|startfile)\s*\(|\bchild_process\b|\bsubprocess\s*\.|\bos\s*\.\s*(?:system|popen)\s*\(|\b_compile\s*\(|\bimport\s*\(|\brequire\s*\(\s*(?!['"\x60])|\b(?:marshal|pickle|zlib|lzma|bz2)\s*\./;

/** The name a literal is assigned to, or the property it is stored under, from the text before its opening quote. */
const LITERAL_HOLDER = /(?:^|[^\w$])(?:[A-Za-z_$][\w$]*\.)*([A-Za-z_$][\w$]*)["']?\s*(?:=(?!=)|:)\s*(?:[\w$.]+\s*\(\s*)*$/;
const ASSIGNED_NAME = /(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*=(?![=>])/;
const IDENTIFIER = /[A-Za-z_$][\w$]*/g;

/** Where a file's sinks are, computed once per file. */
export interface SinkIndex {
  /** Lines with an inflate, eval, vm or process call (long literals left out). */
  lines: Set<number>;
  /**
   * Names that reach a sink: every identifier on a sink line, plus, up to four
   * steps back, the identifiers an assignment to one of them is built from.
   */
  names: Set<string>;
  /** Names passed straight to a call anywhere in the file, such as `load(IMG)`. */
  args: Set<string>;
}

const CALL_ARG = /[(,]\s*([A-Za-z_$][\w$]*)\s*(?=[,)])/g;

function withoutLongRuns(line: string): string {
  const runs = longRuns(line);
  if (runs.length === 0) return line;
  let out = "";
  let at = 0;
  for (const [a, b] of runs) {
    out += line.slice(at, a);
    at = b;
  }
  return out + line.slice(at);
}

export function buildSinkIndex(lines: readonly string[]): SinkIndex {
  const code = lines.map(withoutLongRuns);
  const sinkLines = new Set<number>();
  code.forEach((text, i) => {
    if (OPAQUE_SINK.test(text)) sinkLines.add(i);
  });
  const names = new Set<string>();
  const args = new Set<string>();
  if (sinkLines.size === 0) return { lines: sinkLines, names, args };
  for (const text of code) for (const m of text.matchAll(CALL_ARG)) args.add(m[1]);
  for (const i of sinkLines) for (const id of code[i].match(IDENTIFIER) ?? []) names.add(id);
  for (let pass = 0; pass < 4; pass++) {
    let grew = false;
    for (const text of code) {
      const m = ASSIGNED_NAME.exec(text);
      if (!m || !names.has(m[1])) continue;
      for (const id of text.slice(m.index + m[0].length).match(IDENTIFIER) ?? []) {
        if (!names.has(id)) {
          names.add(id);
          grew = true;
        }
      }
    }
    if (!grew) break;
  }
  return { lines: sinkLines, names, args };
}

/**
 * True when the literal at [start, end) of line `idx` may reach an inflate,
 * eval, vm or process call, in a file that has one: a sink on its own line, a
 * holder name that flows into one or is passed to any call (a wrapper such as
 * `load(IMG)`), or a literal with no holder (an array element, an argument).
 */
function literalReachesSink(lines: readonly string[], idx: number, start: number, sinks: SinkIndex): boolean {
  if (sinks.lines.size === 0) return false;
  if (sinks.lines.has(idx)) return true;
  const prefix = lines[idx].slice(Math.max(0, start - 300), start);
  const quote = Math.max(prefix.lastIndexOf('"'), prefix.lastIndexOf("'"), prefix.lastIndexOf("\x60"));
  const holder = LITERAL_HOLDER.exec(quote >= 0 ? prefix.slice(0, quote) : prefix);
  return holder ? sinks.names.has(holder[1]) || sinks.args.has(holder[1]) : true;
}

/** Media data (by its header or a media data: URI) that never reaches an inflate, eval, vm or process call. */
function isInertMedia(lines: readonly string[], idx: number, start: number, end: number, sinks: () => SinkIndex): boolean {
  const line = lines[idx];
  const media = MEDIA_DATA_URI.test(line.slice(Math.max(0, start - 120), start)) || isMediaData(line.slice(start, end));
  return media && !literalReachesSink(lines, idx, start, sinks());
}

// ---- Multi-line helpers ---------------------------------------------------------
// ---- Multi-line helpers ---------------------------------------------------------

const CONTEXT_WINDOW = 300;

function windowed(text: string, column: number): string {
  if (text.length <= CONTEXT_WINDOW) return text;
  const start = Math.max(0, Math.min(column - CONTEXT_WINDOW / 2, text.length - CONTEXT_WINDOW));
  return text.slice(start, start + CONTEXT_WINDOW);
}

function makeFinding(id: string, lines: readonly string[], lineIdx: number, column: number, match: string): ScanFinding {
  const rule = FILE_RULE.get(id) ?? PATTERN_RULE.get(id)!;
  return {
    patternId: rule.id,
    patternName: rule.name,
    severity: rule.severity,
    category: rule.category,
    match: match.length > 200 ? `${match.slice(0, 200)}…` : match,
    lineNumber: lineIdx + 1,
    context: windowed(lines[lineIdx] ?? "", column),
  };
}

/** Names assigned from a value matching `source` on any line, e.g. `const p = __filename`. */
function assignedNames(lines: readonly string[], source: string): Map<string, number> {
  const re = new RegExp(String.raw`(?:\b(?:const|let|var)\s+)?\b([A-Za-z_$][\w$]*)\s*=(?!=)\s*(?:${source})`, "g");
  const names = new Map<string, number>();
  lines.forEach((line, idx) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      if (!names.has(m[1])) names.set(m[1], idx);
    }
  });
  return names;
}

/** Calls whose argument (captured as group 1) is one of `names`; yields [lineIdx, column, match]. */
function callsWith(lines: readonly string[], call: string, names: Map<string, number>): Array<[number, number, string]> {
  if (names.size === 0) return [];
  const re = new RegExp(call, "g");
  const hits: Array<[number, number, string]> = [];
  lines.forEach((line, idx) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      const name = m[1];
      if (name && names.has(name) && names.get(name)! <= idx) hits.push([idx, m.index, m[0]]);
    }
  });
  return hits;
}

const WRITE_CALL = String.raw`\b(?:writeFile|appendFile|createWriteStream|truncate)(?:Sync)?\s*\(\s*([A-Za-z_$][\w$]*)\s*[,)]`;
const COPY_TARGET_CALL = String.raw`\b(?:copyFile|rename)(?:Sync)?\s*\([^,\n]{1,200},\s*([A-Za-z_$][\w$]*)\s*[,)]`;
const PY_OPEN_WRITE = String.raw`\bopen\s*\(\s*([A-Za-z_][\w]*)\s*,\s*['"][wa]`;
const DECODE_SOURCE = String.raw`[^;\n]{0,200}?(?:\batob\s*\(|\bBuffer\s*\.\s*from\s*\([^)\n]*['"](?:base64|hex)['"]|\bbase64\s*\.\s*\w*b(?:64|32|85)decode\s*\(|\bbytes\s*\.\s*fromhex\s*\()`;
const UNPACK_SOURCE = String.raw`[^;\n]{0,200}?(?:\batob\s*\(|\bBuffer\s*\.\s*from\s*\([^)\n]*['"](?:base64|hex)['"]|\bbase64\s*\.\s*\w*b(?:64|32|85)decode\s*\(|\b(?:inflate|inflateRaw|gunzip|unzip|brotliDecompress|decompress)(?:Sync)?\s*\()`;
const DECOMPRESS_CALL = String.raw`\b(?:inflate|inflateRaw|gunzip|unzip|brotliDecompress|decompress)(?:Sync)?\s*\(\s*([A-Za-z_$][\w$]*)\s*[,)]`;
const EVAL_CALL = String.raw`(?:(?<![\w.$])(?:eval|Function)|\bnew\s+Function|\bexec)\s*\(\s*([A-Za-z_$][\w$]*)\s*[,)]`;
const SPAWN_CALL = String.raw`\b(?:spawn|spawnSync|execFile|execFileSync|fork|exec|execSync|startfile)\s*\(\s*([A-Za-z_$][\w$]*)\s*[,)]|\bsubprocess\s*\.\s*(?:Popen|run|call|check_call|check_output)\s*\(\s*\[?\s*([A-Za-z_][\w]*)\s*[\],)]`;
const VM_IMPORT = /\brequire\s*\(\s*['"](?:node:)?vm['"]\s*\)|\bfrom\s+['"](?:node:)?vm['"]|\bimport\s*\(\s*['"](?:node:)?vm['"]\s*\)/;
const VM_BARE_CALL = new RegExp(String.raw`(?:\bnew\s+Script|(?<![\w.$])(?:compileFunction|runInContext))\s*\((?!${NO_RUNTIME_CODE})`, "g");

// LC-006 pieces: a user-writable Windows folder, an executable written there,
// and a start, all within DROP_WINDOW lines of the write.
const ENV_DIR = /%(?:LOCAL)?APPDATA%|%TE?MP%|%PROGRAMDATA%|\$env:(?:LOCAL)?APPDATA\b|\$env:TE?MP\b|\$env:PROGRAMDATA\b|\bprocess\s*\.\s*env\s*(?:\.\s*|\[\s*['"])(?:LOCALAPPDATA|APPDATA|TEMP|TMP|PROGRAMDATA)\b|\bos\s*\.\s*tmpdir\s*\(|\btmpdir\s*\(\s*\)|\bos\s*\.\s*(?:environ|getenv)\b[^\n]{0,20}?['"](?:LOCALAPPDATA|APPDATA|TEMP|TMP|PROGRAMDATA)['"]|\bgettempdir\s*\(|C:\\{1,2}ProgramData\b|AppData(?:\\{1,2}|\/)(?:Local|Roaming)\b/i;
const EXE_EXT = String.raw`[\w-]\.(?:exe|dll|scr|bat|cmd|ps1|vbs|msi)`;
/** A quoted path ending in an executable extension. */
const EXE_LITERAL = String.raw`['"\x60][^'"\x60\n]{0,300}?${EXE_EXT}['"\x60]`;
/** A write whose target is a literal executable path. */
const EXE_WRITE_LITERAL = new RegExp(
  String.raw`\b(?:writeFile|createWriteStream|copyFile|rename)(?:Sync)?\s*\([^)\n]{0,300}?${EXE_LITERAL}|\b(?:urlretrieve|DownloadFile)\s*\([^)\n]{0,300}?${EXE_LITERAL}|\bopen\s*\(\s*r?${EXE_LITERAL}\s*,\s*['"]wb?`,
  "i",
);
const EXE_PATH = new RegExp(`${EXE_EXT}$`, "i");
const LAUNCH_STEP = /\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync|fork)\s*\(|\bStart-Process\b|(?:^|[\s;&|])start\s+(?:""|\/\w+|['"])|\bShellExecute\w*|\bInvoke-Item\b|\bos\s*\.\s*startfile\s*\(|\bsubprocess\s*\.\s*(?:Popen|run|call)\s*\(|\bos\s*\.\s*system\s*\(|\bcmd(?:\.exe)?\s+\/c\b|\b[wc]script\b|\brundll32\b|\bregsvr32\b/i;
const DROP_WINDOW = 20;

// LC-008 shell form: an output path given to a downloader, then a later line
// that starts it. Only path-like targets count, so a comparison or a flag
// value in a script is never read as an output file.
const SHELL_OUTPUT = /\s(?:-o|--output|-OutFile|--output-document|-O)\s+("[^"\n]+"|'[^'\n]+'|[^\s;|&]+)/g;
const PATH_LIKE = /[./\\]/;
/** Text right before a path that runs it: a launcher word, a command separator, or nothing. */
const SHELL_LAUNCH_BEFORE = /(?:^|[;&|(]\s*|(?:^|\s)(?:start(?:\s+(?:""|\/\w+))*|Start-Process(?:\s+-FilePath)?|bash|sh|zsh|node|python[0-9.]*|pwsh|powershell(?:\s+-File)?|cmd(?:\.exe)?\s+\/c|exec|source|\.|chmod\s+\+x)\s+)['"]?$/;

/** A call or command in code that downloads. */
const CODE_DOWNLOAD = /\b(?:fetch|urlretrieve|urlopen|DownloadFile|DownloadString|Invoke-WebRequest|Invoke-RestMethod|Start-BitsTransfer|curl|wget)\b|\baxios\b|\bhttps?\s*\.\s*(?:get|request)\s*\(|\brequests\s*\.\s*get\s*\(|\bgot\s*\(/;

/**
 * True for a test file: a folder named test, tests or __tests__, or a
 * `*.test.*` or `*.spec.*` file name.
 */
export function isTestPath(path: string | undefined): boolean {
  if (!path) return false;
  const segments = path.replace(/\\/g, "/").split(/!?\//).filter((s) => s !== "");
  const base = segments.pop() ?? "";
  return segments.some((s) => /^(?:test|tests|__tests__)$/i.test(s)) || /\.(?:test|spec)\./i.test(base);
}

/** Characters of a plain string literal body; only simple escapes. */
const LITERAL_BODY = (quote: string): string => String.raw`(?:[^${quote}\\\n]|\\[nrt0'"\\\x60])*`;
const TEMPLATE_BODY = String.raw`(?:[^\x60\\$]|\\[nrt0'"\\\x60$]|\$(?!\{))*`;
const ONE_LINE_LITERAL_DATA = new RegExp(
  String.raw`^\s*(?:'${LITERAL_BODY("'")}'|"${LITERAL_BODY('"')}"|\x60${TEMPLATE_BODY}\x60)\s*[,)]`,
);
const TEMPLATE_OPENS = new RegExp(String.raw`^\s*\x60${TEMPLATE_BODY}$`);
const TEMPLATE_CLOSES = new RegExp(String.raw`^${TEMPLATE_BODY}\x60\s*[,)]`);
const TEMPLATE_CONTINUES = new RegExp(String.raw`^${TEMPLATE_BODY}$`);

/**
 * True when the data argument at `pos` on line `idx` is one plain string
 * literal with no substitution; a template literal may span lines.
 */
function literalDataAt(lines: readonly string[], idx: number, pos: number): boolean {
  const rest = lines[idx].slice(pos);
  if (ONE_LINE_LITERAL_DATA.test(rest)) return true;
  if (!TEMPLATE_OPENS.test(rest)) return false;
  for (let i = idx + 1; i < Math.min(lines.length, idx + 500); i++) {
    if (TEMPLATE_CLOSES.test(lines[i])) return true;
    if (!TEMPLATE_CONTINUES.test(lines[i])) return false;
  }
  return false;
}

function unquote(text: string): string {
  return text.replace(/^['"]|['"]$/g, "");
}

// ---- File-level scan --------------------------------------------------------------

export interface LoaderScanOptions {
  /** Bundle-relative path of the file, when known; test files get the LC-008 exception. */
  path?: string;
}

/**
 * Multi-line loader rules over one file. `kind` is "code" for scripts and
 * "markdown" for docs and data: the opaque-literal, throwaway-host and
 * run-what-it-wrote rules only apply to code.
 */
export function scanLoaderFile(lines: readonly string[], kind: ContentKind, opts: LoaderScanOptions = {}): ScanFinding[] {
  const findings: ScanFinding[] = [];
  const seen = new Set<string>();
  const push = (id: string, lineIdx: number, column: number, match: string): void => {
    const key = `${id}:${lineIdx}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(makeFinding(id, lines, lineIdx, column, match));
  };

  // LC-001: vm imported, then Script/compileFunction used without the vm prefix.
  if (lines.some((l) => VM_IMPORT.test(l))) {
    lines.forEach((line, idx) => {
      VM_BARE_CALL.lastIndex = 0;
      const m = VM_BARE_CALL.exec(line);
      if (m) push("LC-001", idx, m.index, m[0]);
    });
  }

  // LC-002 / LC-003: a value decoded on one line, decompressed or run on another.
  const decoded = assignedNames(lines, DECODE_SOURCE);
  for (const [idx, col, match] of callsWith(lines, DECOMPRESS_CALL, decoded)) push("LC-002", idx, col, match);
  const unpacked = assignedNames(lines, UNPACK_SOURCE);
  for (const [idx, col, match] of callsWith(lines, EVAL_CALL, unpacked)) push("LC-003", idx, col, match);

  // LC-005: the script's own path kept in a variable, then written.
  const selfNames = assignedNames(lines, `${SELF_PATH}\\s*[;,)\\n]|${SELF_PATH}\\s*$|__file__\\b`);
  for (const call of [WRITE_CALL, COPY_TARGET_CALL, PY_OPEN_WRITE]) {
    for (const [idx, col, match] of callsWith(lines, call, selfNames)) push("LC-005", idx, col, match);
  }

  // LC-007: a hosts path kept in a variable, then written.
  const hostsNames = assignedNames(lines, String.raw`r?['"\x60][^'"\x60\n]{0,300}?${HOSTS_PATH}`);
  for (const call of [WRITE_CALL, PY_OPEN_WRITE]) {
    for (const [idx, col, match] of callsWith(lines, call, hostsNames)) push("LC-007", idx, col, match);
  }

  // LC-006: an executable written under a user-writable Windows folder, then started nearby.
  const env = lines.map((l) => ENV_DIR.test(l));
  if (env.some(Boolean)) {
    const exeWrites = new Set<number>();
    lines.forEach((line, idx) => {
      if (EXE_WRITE_LITERAL.test(line)) exeWrites.add(idx);
      SHELL_OUTPUT.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = SHELL_OUTPUT.exec(line)) !== null) if (EXE_PATH.test(unquote(m[1]))) exeWrites.add(idx);
    });
    const exeNames = assignedNames(lines, String.raw`[^;\n]{0,200}?${EXE_LITERAL}`);
    for (const call of [WRITE_CALL, COPY_TARGET_CALL, PY_OPEN_WRITE]) {
      for (const [idx] of callsWith(lines, call, exeNames)) exeWrites.add(idx);
    }
    const within = (test: (i: number) => boolean, from: number, to: number): boolean => {
      for (let i = Math.max(0, from); i <= Math.min(lines.length - 1, to); i++) if (test(i)) return true;
      return false;
    };
    for (const w of [...exeWrites].sort((a, b) => a - b)) {
      const lo = w - DROP_WINDOW;
      const hi = w + DROP_WINDOW;
      if (within((i) => env[i], lo, hi) && within((i) => LAUNCH_STEP.test(lines[i]), lo, hi)) {
        push("LC-006", w, 0, lines[w].trim());
        break;
      }
    }
  }

  if (kind !== "code") return findings;

  // LC-008: a file the script downloaded, or wrote from anything but one
  // plain string literal, then started by the script. A test file counts
  // only when it also downloads.
  const written = new Map<string, number>();
  const nameForm = !isTestPath(opts.path) || lines.some((l) => CODE_DOWNLOAD.test(l));
  for (const call of nameForm ? [WRITE_CALL, COPY_TARGET_CALL, PY_OPEN_WRITE, String.raw`\burlretrieve\s*\([^,\n]+,\s*([A-Za-z_][\w]*)`] : []) {
    const re = new RegExp(call, "g");
    lines.forEach((line, idx) => {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line)) !== null) {
        if (written.has(m[1])) continue;
        const dataAt = m.index + m[0].length;
        if (call === WRITE_CALL && m[0].endsWith(",") && literalDataAt(lines, idx, dataAt)) continue;
        written.set(m[1], idx);
      }
    });
  }
  if (written.size > 0) {
    const re = new RegExp(SPAWN_CALL, "g");
    lines.forEach((line, idx) => {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line)) !== null) {
        const name = m[1] ?? m[2];
        if (name && written.has(name) && written.get(name)! <= idx) push("LC-008", idx, m.index, m[0]);
      }
    });
  }
  const outputs: Array<{ path: string; line: number }> = [];
  lines.forEach((line, idx) => {
    SHELL_OUTPUT.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = SHELL_OUTPUT.exec(line)) !== null) {
      const path = unquote(m[1]);
      if (path.length >= 3 && PATH_LIKE.test(path) && !/^\/dev\//.test(path) && !/^https?:/i.test(path)) outputs.push({ path, line: idx });
    }
  });
  for (const out of outputs) {
    for (let idx = out.line; idx < lines.length; idx++) {
      const line = lines[idx];
      const at = line.indexOf(out.path, idx === out.line ? line.indexOf(out.path) + out.path.length : 0);
      if (at < 0) continue;
      if (SHELL_LAUNCH_BEFORE.test(line.slice(0, at).replace(/^\s+/, ""))) {
        push("LC-008", idx, at, line.trim());
        break;
      }
    }
  }

  // LC-004: an opaque literal in a script.
  let sinkIndex: SinkIndex | null = null;
  const sinks = (): SinkIndex => (sinkIndex ??= buildSinkIndex(lines));
  lines.forEach((line, idx) => {
    for (const [start, end] of longRuns(line)) {
      const run = line.slice(start, end);
      if (isOpaqueRun(run) && !isInertMedia(lines, idx, start, end, sinks)) {
        push("LC-004", idx, start, `[opaque literal: ${run.length} chars, ${shannonEntropy(run).toFixed(2)} bits/char]`);
      }
    }
  });

  // IOC-005: a throwaway host in a string literal of a script.
  const hostRe = new RegExp(String.raw`['"\x60](?:[a-z][\w+.-]*:\/\/)?${THROWAWAY_HOST}`, "gi");
  lines.forEach((line, idx) => {
    hostRe.lastIndex = 0;
    const m = hostRe.exec(line);
    if (m) push("IOC-005", idx, m.index, m[0]);
  });

  return findings;
}
