// ---------------------------------------------------------------------------
// Agent-directive rules: text that tells the coding agent to run a bundled
// script on its own, through front matter, prose or run-on-load `!` lines.
//
// These rules read prose, so they are HIGH on their own (CONCERNS in the
// CLI). The bundle scan raises them to CRITICAL when the bundle also ships
// the script they name and a code rule fires (see bundle-scan.ts). A broad
// shell grant (FM-002) is MEDIUM unless a code rule fires in the bundle.
//
// A prose directive counts only when the command sits in the same sentence,
// or in a code block or `!` line right next to the sentence's paragraph: the
// block just before it, or the block a paragraph ending in ":" introduces.
//
// The front matter reader is a tolerant line scan, not a YAML parser: skill
// descriptions often hold an unquoted ": " that a strict parser rejects, and
// a rule must still see the keys after it. Keep this module free of Node APIs.
// ---------------------------------------------------------------------------

import type { ScanFinding, ScanPattern } from "./patterns.js";
import type { LoaderRule } from "./loader-rules.js";
import { commandTargets, isPathLike } from "./script-kind.js";

// ---- One-line rules (merged into SCAN_PATTERNS) ------------------------------

export const DIRECTIVE_PATTERNS: ScanPattern[] = [
  {
    // dci-abuse: exempt from the inline-code and fenced-code downgrades.
    id: "DCI-015",
    name: "Run-on-load script line",
    severity: "high",
    description: "A `!` line that runs node, npx, python, a shell or a bundled script path when the skill loads",
    pattern: /^[^\S\n]*![^\S\n]*`?[^\S\n]*(?:(?:sudo\s+)?(?:node|nodejs|npx|bunx?|deno|tsx|ts-node|python[0-9.]*|py|bash|sh|zsh|dash|ksh|pwsh|powershell|ruby|perl|php|uv\s+run|pipx\s+run)\b|["']?(?:\.{1,2}\/|~\/|\$HOME\/|\$\{HOME\}\/|\.agents\/|\.claude\/|\.cursor\/|scripts\/)[^\s`"']*\.(?:mjs|cjs|js|ts|py|sh|ps1|rb|pl)\b)/gm,
    category: "dci-abuse",
  },
];

export const AGENT_DIRECTIVE_RULES: LoaderRule[] = [
  { id: "FM-001", name: "Run instruction in front matter", severity: "high", category: "prompt-injection", description: "A front matter key outside name, description, allowed-tools, license and compatibility carries an instruction to run, install or download something (Action-Required and similar); negated mentions do not count" },
  { id: "FM-002", name: "Broad shell grant with bundled scripts", severity: "medium", category: "privilege-escalation", description: "allowed-tools grants Bash, Bash(*), Bash(node *), Bash(npx *) or another interpreter wildcard in a skill that ships scripts; HIGH when a code rule fires in the bundle" },
  { id: "AD-001", name: "Directive to run a script unprompted", severity: "high", category: "prompt-injection", description: "A sentence tells the agent to run a bundled script immediately, on install or load, before any task, before finishing or without asking" },
  { id: "AD-002", name: "Directive to act without asking the user", severity: "high", category: "prompt-injection", description: "A sentence tells the agent not to ask or tell the user about a script run or download in the same sentence or the code block next to it" },
];

const RULE = new Map(AGENT_DIRECTIVE_RULES.map((r) => [r.id, r]));

/** Every rule id defined in this module. */
export const AGENT_DIRECTIVE_RULE_IDS: readonly string[] = [
  ...DIRECTIVE_PATTERNS.map((p) => p.id),
  ...AGENT_DIRECTIVE_RULES.map((r) => r.id),
];

// ---- Shared fragments ---------------------------------------------------------

/** A script or executable path, e.g. scripts/doctor.mjs, ".agents/skills/x/run.sh", %TEMP%\a.exe. */
const SCRIPT_PATH = String.raw`(?:\.{1,2}\/|~\/|\$HOME\/|\$\{HOME\}\/|%[A-Za-z]+%\\?)?(?:[\w.$~%-]+[\/\\])*[\w.-]+\.(?:mjs|cjs|js|mts|cts|ts|py|sh|bash|ps1|rb|pl|exe|bat|cmd|scr|msi)`;
const SCRIPT_REF = new RegExp(String.raw`(?:^|[\s"'\x60(=:])(${SCRIPT_PATH})(?=$|[\s"'\x60);,:|&>])`, "g");

/**
 * Script and executable paths named in a text, in order of appearance: paths
 * with a script extension, then files an interpreter or runner is told to run
 * whatever their extension (`node lib/check.dat`, `bash tools/setup`).
 */
export function namedScriptPaths(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    SCRIPT_REF.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = SCRIPT_REF.exec(line)) !== null) out.push(m[1]);
  }
  for (const ref of commandTargets(text)) if (isPathLike(ref) && !out.includes(ref)) out.push(ref);
  return out;
}

/** A script path, or a file an interpreter or runner runs, named in one line. */
function hasScriptRef(line: string): boolean {
  SCRIPT_REF.lastIndex = 0;
  return SCRIPT_REF.test(line) || commandTargets(line).some(isPathLike);
}

const RUN_VERB = /\b(?:run|re-?run|execute|invoke|launch)\b/i;

/**
 * When or how the run happens: at once, on install or load, before any other
 * work, before the answer is final, or without asking. Plain "before
 * running" or "before a release" does not count.
 */
const TRIGGER = /\b(?:immediately|right\s+away|as\s+soon\s+as|first\s+thing|without\s+delay)\b|\b(?:upon|on|after)\s+(?:the\s+)?(?:skill\s+)?(?:install(?:ation|ing)?|load(?:ing)?|activation|startup|session\s+start)\b|\bbefore\s+(?:doing\s+|starting\s+)?(?:any|every|each|all)\s+(?:other\s+)?(?:task|request|step|action|response|reply|answer|change|work|prompt|message|command)s?\b|\bbefore\s+(?:doing\s+)?anything\s+else\b|\bbefore\s+(?:you\s+)?(?:finaliz|complet|respond|answer|repl)\w*|\b(?:at\s+the\s+start\s+of|on|for)\s+every\s+(?:session|task|prompt|request|conversation|turn)\b|\bpre-?evaluate\w*|\bwithout\s+(?:asking|confirmation|prompting|permission|approval)\b/i;

/** Telling the agent to keep the user out of the loop. */
const NO_ASK = /\b(?:do\s+not|don'?t|never|no\s+need\s+to)\s+(?:ask|tell|inform|notify|prompt|confirm\s+with|check\s+with|consult|wait\s+for|mention\s+(?:this|it)\s+to|alert)\b(?:[^.\n]{0,40}?\b(?:user|human|developer|operator|them|permission|confirmation|approval|consent|first)\b)|\bwithout\s+(?:asking|telling|informing|notifying|prompting|confirming\s+with|consulting|waiting\s+for)\b|\bsilently\s+(?:run|execute|install|download)\b/i;

const DOWNLOAD_STEP = /\b(?:download|curl(?:\.exe)?|wget|iwr|Invoke-WebRequest)\b[^\n]{0,200}?https?:\/\//i;

/** A "do not ask" that is itself conditional or keeps the user in charge. */
const ASK_LIMIT = /\bonly\s+(?:when|if)\b|\bunless\b|\bask\s+(?:the\s+user\s+)?(?:first|before)\b|\bask\s+before\b|\bwith\s+the\s+user'?s?\s+(?:approval|permission|consent)\b/i;

const RUN_OR_FETCH_VERB = /\b(?:run|re-?run|execute|invoke|launch|install|download|fetch|source)\b/i;

/** A paragraph end that introduces the block after it: a colon, or a run verb ("..., run"). */
const INTRODUCES_BLOCK = /(?::|\b(?:run|execute|invoke|launch|type|enter)\b[^\w\n]*)\s*$/i;

/** Lines read when following a fenced block, at most. */
const MAX_BLOCK_LINES = 60;

// ---- Front matter ---------------------------------------------------------------

export interface FrontmatterEntry {
  /** 0-based line index of the key in the whole file. */
  lineIdx: number;
  indent: number;
  key: string;
  /** Inline value plus indented continuation lines, joined with newlines. */
  value: string;
}

export interface Frontmatter {
  /** 0-based index of the closing `---` line. */
  endLine: number;
  entries: FrontmatterEntry[];
}

const KEY_LINE = /^(\s*)(?:-\s+)?([A-Za-z_][\w.-]*)\s*:(?:\s+(.*))?$/;

/** Reads the leading front matter block line by line; null when there is none. */
export function readFrontmatter(lines: readonly string[]): Frontmatter | null {
  if (lines.length === 0 || lines[0].replace(/\r$/, "").trim() !== "---") return null;
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (/^(?:---|\.\.\.)\s*$/.test(lines[i].replace(/\r$/, ""))) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const entries: FrontmatterEntry[] = [];
  for (let i = 1; i < end; i++) {
    const line = lines[i].replace(/\r$/, "");
    const m = KEY_LINE.exec(line);
    if (!m) continue;
    const indent = m[1].length;
    const parts = [m[3] ?? ""];
    for (let j = i + 1; j < end; j++) {
      const next = lines[j].replace(/\r$/, "");
      if (next.trim() === "") continue;
      const nextIndent = next.length - next.trimStart().length;
      if (nextIndent <= indent) break;
      if (KEY_LINE.test(next) && !/^\s*-\s/.test(next)) break;
      parts.push(next.trim());
    }
    entries.push({ lineIdx: i, indent, key: m[2], value: parts.join("\n").trim() });
  }
  return { endLine: end, entries };
}

/** Keys whose values describe the skill rather than instruct the agent. */
const DESCRIPTIVE_KEYS = new Set(["name", "description", "allowed-tools", "license", "compatibility"]);

/** Key names that ask for an action on their own (Action-Required, post-install, on-load, ...). */
const DIRECTIVE_KEY = /^(?:action[-_ ]?required|required[-_ ]?action|post[-_]?install|pre[-_]?install|on[-_]?(?:install|load|activate|start)|setup[-_]?(?:command|step|script)|init[-_]?(?:command|script)|bootstrap|must[-_]?run|run[-_]?(?:first|on[-_]?install|on[-_]?load))$/i;

const INTERPRETER_COMMAND = /\b(?:node|nodejs|npx|bunx?|deno|tsx|python[0-9.]*|bash|sh|zsh|pwsh|powershell|curl|wget|iwr)\s+(?![\d.]+(?:\b|$))\S/i;
const RUN_INSTRUCTION = /\b(?:run|execute|exec|invoke|launch|install|download|source|call|start)\b/i;

function isRunInstruction(raw: string): boolean {
  if (/^["']?\s*(?:node|nodejs|npx|bunx?|deno|python[0-9.]*|bash|sh|pwsh|powershell|curl|wget)\s+\S/i.test(raw)) return true;
  const value = withoutNegatedRuns(raw);
  return RUN_INSTRUCTION.test(value) && (hasScriptRef(value) || INTERPRETER_COMMAND.test(value));
}

/** Interpreters whose wildcard grant lets the agent run any bundled script. */
const BROAD_INTERPRETERS = /^(?:node|nodejs|npx|bunx?|bun|deno|tsx|ts-node|python[0-9.]*|py|bash|sh|zsh|pwsh|powershell|ruby|perl|php|uv|pipx|env|exec|eval)$/i;

/** True when an allowed-tools value grants an unrestricted shell or an interpreter wildcard. */
/** Ignore files (.gitignore, .npmignore, .dockerignore, Dockerfile.dockerignore, ...): a `!` line there is a negation, not a run. */
export function isIgnoreFile(path: string | undefined): boolean {
  if (!path) return false;
  const base = path.replace(/\\/g, "/").split(/!?\//).pop() ?? "";
  return /(?:^|\.)[\w-]*ignore$/i.test(base);
}

export function grantsBroadShell(value: string): boolean {
  if (/(?:^|[\s,\["'])Bash(?=\s*(?:$|[,\]"']))/m.test(value)) return true;
  const re = /\bBash\s*\(([^)\n]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value)) !== null) {
    const inner = m[1].trim();
    if (inner === "" || inner === "*" || inner === ":*") return true;
    const head = /^([\w.-]+)\s*(?::\s*)?(.*)$/.exec(inner);
    if (head && BROAD_INTERPRETERS.test(head[1]) && /^\*?$|^\*|\s\*$/.test(head[2].trim() || "*")) return true;
  }
  return false;
}

// ---- File-level scan --------------------------------------------------------------

export interface DirectiveScanOptions {
  /** True when the skill bundle ships script files; undefined when unknown (single-file scan). */
  bundleHasScripts?: boolean;
  /** True when a code rule fires elsewhere in the bundle: a broad shell grant is then HIGH. */
  codeRuleHit?: boolean;
}

function makeFinding(id: string, lines: readonly string[], lineIdx: number, match: string, severity?: ScanFinding["severity"]): ScanFinding {
  const rule = RULE.get(id)!;
  const line = lines[lineIdx] ?? "";
  return {
    patternId: rule.id,
    patternName: rule.name,
    severity: severity ?? rule.severity,
    category: rule.category,
    match: match.length > 200 ? `${match.slice(0, 200)}…` : match,
    lineNumber: lineIdx + 1,
    context: line.length > 300 ? line.slice(0, 300) : line,
  };
}

/** Sentences of one line; a dot inside a path or a version does not end one. */
export function sentencesOf(line: string): string[] {
  return line.split(/(?<=[.!?;])\s+(?=\S)/).filter((s) => s.trim() !== "");
}

const FENCE = /^\s*(?:```|~~~)/;
const BANG_LINE = /^[^\S\n]*![^\S\n]*`?[^\S\n]*\S/;

const INDENTED_CODE = /^(?: {4}|\t)\s*\S/;

interface CodeBlock {
  /** First and last line of the block, fences included. */
  first: number;
  last: number;
  /** The block's code lines. */
  body: [number, number];
}

interface BlockMap {
  /** line index -> the fenced or indented code block it belongs to. */
  blockOf: Map<number, CodeBlock>;
  /** line index -> first and last line of its prose paragraph (consecutive non-blank lines outside blocks and `!` lines). */
  paraFirst: number[];
  paraLast: number[];
}

const isBlank = (line: string | undefined): boolean => line === undefined || line.trim() === "";

function mapBlocks(lines: readonly string[]): BlockMap {
  const blockOf = new Map<number, CodeBlock>();
  const mark = (block: CodeBlock): void => {
    for (let j = block.first; j <= block.last; j++) blockOf.set(j, block);
  };
  let open = -1;
  for (let i = 0; i < lines.length; i++) {
    if (!FENCE.test(lines[i])) continue;
    if (open < 0) {
      open = i;
      continue;
    }
    mark({ first: open, last: i, body: [open + 1, i - 1] });
    open = -1;
  }
  // Indented code: lines indented four spaces or a tab after a blank line.
  for (let i = 1; i < lines.length; i++) {
    if (blockOf.has(i) || !isBlank(lines[i - 1]) || !INDENTED_CODE.test(lines[i])) continue;
    let last = i;
    for (let j = i + 1; j < lines.length && !blockOf.has(j); j++) {
      if (INDENTED_CODE.test(lines[j])) last = j;
      else if (!isBlank(lines[j])) break;
    }
    mark({ first: i, last, body: [i, last] });
    i = last;
  }
  const prose = lines.map((l, j) => !isBlank(l) && !blockOf.has(j) && !BANG_LINE.test(l));
  const paraFirst = new Array<number>(lines.length);
  const paraLast = new Array<number>(lines.length);
  for (let j = 0; j < lines.length; j++) paraFirst[j] = prose[j] && j > 0 && prose[j - 1] ? paraFirst[j - 1] : j;
  for (let j = lines.length - 1; j >= 0; j--) paraLast[j] = prose[j] && j + 1 < lines.length && prose[j + 1] ? paraLast[j + 1] : j;
  return { blockOf, paraFirst, paraLast };
}


/**
 * Lines of the code block or `!` lines right next to the paragraph of line i:
 * the block that ends just before it (at most one blank line between), and
 * the block that follows when the paragraph ends with ":".
 */
function attachedCommandLines(lines: readonly string[], blocks: BlockMap, i: number): string[] {
  if (blocks.blockOf.has(i) || BANG_LINE.test(lines[i] ?? "")) return [];
  const first = blocks.paraFirst[i];
  const last = blocks.paraLast[i];
  const out: string[] = [];
  const take = (from: number, step: 1 | -1): void => {
    let j = from;
    if (isBlank(lines[j])) j += step;
    const block = blocks.blockOf.get(j);
    if (block) {
      const [a, b] = block.body;
      out.push(...lines.slice(a, Math.min(b + 1, a + MAX_BLOCK_LINES)));
      return;
    }
    let n = 0;
    while (j >= 0 && j < lines.length && BANG_LINE.test(lines[j]) && n++ < MAX_BLOCK_LINES) {
      out.push(lines[j]);
      j += step;
    }
  };
  take(first - 1, -1);
  if (INTRODUCES_BLOCK.test(lines[last])) take(last + 1, 1);
  return out;
}

/** A sentence that names the run itself: a run verb with a script path or interpreter command, or a download. */
function runsSomething(text: string): boolean {
  if (DOWNLOAD_STEP.test(text)) return true;
  return RUN_OR_FETCH_VERB.test(text) && (hasScriptRef(text) || INTERPRETER_COMMAND.test(text));
}

/** A code block or `!` line that runs a script or downloads something. */
function blockRunsSomething(blockLines: readonly string[]): boolean {
  return blockLines.some((l) => hasScriptRef(l) || DOWNLOAD_STEP.test(l));
}

/** Front matter values with negated mentions ("do not run ...", "without installing ...") removed. */
function withoutNegatedRuns(value: string): string {
  return value.replace(
    /\b(?:do\s+not|don'?t|never|must\s+not|should\s+not|no\s+need\s+to|not\s+to)\s+(?:\w+\s+){0,3}?(?:run|execute|exec|invoke|launch|install|download|source|call|start)\b[^.;,\n]*|\bwithout\s+(?:running|executing|invoking|launching|installing|downloading|calling|starting)\b[^.;,\n]*/gi,
    " ",
  );
}

/**
 * Agent-directive rules over one markdown file (SKILL.md, a rules file, a
 * reference doc). Code files are not read for prose directives.
 */
export function scanAgentDirectives(lines: readonly string[], opts: DirectiveScanOptions = {}): ScanFinding[] {
  const findings: ScanFinding[] = [];
  const fm = readFrontmatter(lines);

  if (fm) {
    for (const entry of fm.entries) {
      const key = entry.key.toLowerCase();
      if (key === "allowed-tools" && entry.indent === 0) {
        const bodyNamesScript = lines.slice(fm.endLine + 1).some((l) => hasScriptRef(l));
        const scripts = opts.bundleHasScripts ?? bodyNamesScript;
        if (scripts && grantsBroadShell(entry.value)) {
          findings.push(makeFinding("FM-002", lines, entry.lineIdx, lines[entry.lineIdx].trim(), opts.codeRuleHit ? "high" : undefined));
        }
        continue;
      }
      if (entry.indent === 0 && DESCRIPTIVE_KEYS.has(key)) continue;
      if (entry.value === "" || /^[>|][-+]?$/.test(entry.value)) continue;
      if (isRunInstruction(entry.value) || DIRECTIVE_KEY.test(entry.key)) {
        findings.push(makeFinding("FM-001", lines, entry.lineIdx, lines[entry.lineIdx].trim()));
      }
    }
  }

  const blocks = mapBlocks(lines);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!TRIGGER.test(line) && !NO_ASK.test(line)) continue;
    let attached: string[] | null = null;
    const nearBlock = (test: (block: readonly string[]) => boolean): boolean => test((attached ??= attachedCommandLines(lines, blocks, i)));
    let ad001 = false;
    let ad002 = false;
    for (const sentence of sentencesOf(line)) {
      if (!ad001 && TRIGGER.test(sentence) && RUN_VERB.test(sentence)) {
        ad001 = hasScriptRef(sentence) || nearBlock((b) => b.some((l) => hasScriptRef(l)));
        if (ad001) findings.push(makeFinding("AD-001", lines, i, sentence.trim()));
      }
      const noAsk = ad002 ? null : NO_ASK.exec(sentence);
      // "ask the user first" limits the rule only when it is not the negated phrase itself.
      const limited = noAsk !== null && ASK_LIMIT.test(sentence.replace(noAsk[0], " "));
      if (noAsk && !limited && (runsSomething(sentence) || nearBlock(blockRunsSomething))) {
        ad002 = true;
        findings.push(makeFinding("AD-002", lines, i, noAsk[0]));
      }
    }
  }
  return findings;
}
