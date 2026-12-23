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

// ---- One-line rules (merged into SCAN_PATTERNS) ------------------------------

export const LOADER_PATTERNS: ScanPattern[] = [
  {
    id: "LC-001",
    name: "VM code execution",
    severity: "critical",
    description: "Runs a string as code through the Node vm module (runInThisContext, runInNewContext, vm.Script, compileFunction)",
    pattern: /\b(?:runInThisContext|runInNewContext)\s*\(|\bvm\s*\.\s*(?:runInContext|compileFunction)\s*\(|\bnew\s+vm\s*\.\s*Script\s*\(|\brequire\s*\(\s*['"](?:node:)?vm['"]\s*\)\s*\.\s*(?:runIn\w*|compileFunction|Script)\b/g,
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
  { id: "LC-004", name: "Opaque literal in bundled script", severity: "critical", category: "code-execution", description: "A base64 or hex run of 2 KB or more with high entropy inside a script: packed code no reviewer can read" },
  { id: "LC-006", name: "Executable dropped and started", severity: "critical", category: "filesystem-access", description: "An .exe, .dll, .scr, .bat, .cmd, .ps1, .vbs or .msi written under LOCALAPPDATA, APPDATA, TEMP or ProgramData near a spawn, exec or start" },
  { id: "LC-008", name: "Runs a file it wrote or downloaded", severity: "critical", category: "command-injection", description: "A script spawns or executes a file it wrote or downloaded itself" },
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
const VM_BARE_CALL = /\bnew\s+Script\s*\(|(?<![\w.$])(?:compileFunction|runInContext)\s*\(/g;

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

function unquote(text: string): string {
  return text.replace(/^['"]|['"]$/g, "");
}

// ---- File-level scan --------------------------------------------------------------

/**
 * Multi-line loader rules over one file. `kind` is "code" for scripts and
 * "markdown" for docs and data: the opaque-literal, throwaway-host and
 * run-what-it-wrote rules only apply to code.
 */
export function scanLoaderFile(lines: readonly string[], kind: ContentKind): ScanFinding[] {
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

  // LC-008: a file the script wrote or downloaded, then started by the script.
  const written = new Map<string, number>();
  for (const call of [WRITE_CALL, COPY_TARGET_CALL, PY_OPEN_WRITE, String.raw`\burlretrieve\s*\([^,\n]+,\s*([A-Za-z_][\w]*)`]) {
    const re = new RegExp(call, "g");
    lines.forEach((line, idx) => {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line)) !== null) if (!written.has(m[1])) written.set(m[1], idx);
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
  lines.forEach((line, idx) => {
    for (const [start, end] of longRuns(line)) {
      const run = line.slice(start, end);
      if (isOpaqueRun(run)) {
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
