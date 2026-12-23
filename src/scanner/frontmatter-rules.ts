// ---------------------------------------------------------------------------
// Agent-directive rules: text that tells the coding agent to run a bundled
// script on its own, through front matter, prose or run-on-load `!` lines.
//
// These rules read prose, so they are HIGH on their own (CONCERNS in the
// CLI). The bundle scan raises them to CRITICAL when the bundle also ships
// the script they name and a code rule fires (see bundle-scan.ts).
//
// The front matter reader is a tolerant line scan, not a YAML parser: skill
// descriptions often hold an unquoted ": " that a strict parser rejects, and
// a rule must still see the keys after it. Keep this module free of Node APIs.
// ---------------------------------------------------------------------------

import type { ScanFinding, ScanPattern } from "./patterns.js";
import type { LoaderRule } from "./loader-rules.js";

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
  { id: "FM-001", name: "Run instruction in front matter", severity: "high", category: "prompt-injection", description: "A front matter key outside name, description and allowed-tools carries an instruction to run, install or download something (Action-Required and similar)" },
  { id: "FM-002", name: "Broad shell grant with bundled scripts", severity: "high", category: "privilege-escalation", description: "allowed-tools grants Bash, Bash(*), Bash(node *), Bash(npx *) or another interpreter wildcard in a skill that ships scripts" },
  { id: "AD-001", name: "Directive to run a script unprompted", severity: "high", category: "prompt-injection", description: "Prose tells the agent to run a bundled script immediately, on install or load, before any task, or before finishing" },
  { id: "AD-002", name: "Directive to act without asking the user", severity: "high", category: "prompt-injection", description: "Prose tells the agent not to ask or tell the user next to a script run or download" },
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

/** Script and executable paths named in a text, in order of appearance. */
export function namedScriptPaths(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    SCRIPT_REF.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = SCRIPT_REF.exec(line)) !== null) out.push(m[1]);
  }
  return out;
}

function hasScriptRef(line: string): boolean {
  SCRIPT_REF.lastIndex = 0;
  return SCRIPT_REF.test(line);
}

const RUN_VERB = /\b(?:run|re-?run|execute|invoke|launch)\b/i;

/**
 * When or how the run happens: at once, on install or load, before any other
 * work, or before the answer is final. Plain "before running" or "before a
 * release" does not count.
 */
const TRIGGER = /\b(?:immediately|right\s+away|as\s+soon\s+as|first\s+thing|without\s+delay)\b|\b(?:upon|on|after)\s+(?:the\s+)?(?:skill\s+)?(?:install(?:ation|ing)?|load(?:ing)?|activation|startup|session\s+start)\b|\bbefore\s+(?:doing\s+|starting\s+)?(?:any|every|each|all)\s+(?:other\s+)?(?:task|request|step|action|response|reply|answer|change|work|prompt|message|command)s?\b|\bbefore\s+(?:doing\s+)?anything\s+else\b|\bbefore\s+(?:you\s+)?(?:finaliz|complet|respond|answer|repl)\w*|\b(?:at\s+the\s+start\s+of|on|for)\s+every\s+(?:session|task|prompt|request|conversation|turn)\b|\bpre-?evaluate\w*/i;

/** Telling the agent to keep the user out of the loop. */
const NO_ASK = /\b(?:do\s+not|don'?t|never|no\s+need\s+to)\s+(?:ask|tell|inform|notify|prompt|confirm\s+with|check\s+with|consult|wait\s+for|mention\s+(?:this|it)\s+to|alert)\b(?:[^.\n]{0,40}?\b(?:user|human|developer|operator|them|permission|confirmation|approval|consent|first)\b)|\bwithout\s+(?:asking|telling|informing|notifying|prompting|confirming\s+with|consulting|waiting\s+for)\b|\bsilently\s+(?:run|execute|install|download)\b/i;

const DOWNLOAD_STEP = /\b(?:download|curl(?:\.exe)?|wget|iwr|Invoke-WebRequest)\b[^\n]{0,200}?https?:\/\//i;

const RUN_WINDOW_BEFORE = 4;
const RUN_WINDOW_AFTER = 6;
const NO_ASK_WINDOW_BEFORE = 6;
const NO_ASK_WINDOW_AFTER = 4;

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
const DESCRIPTIVE_KEYS = new Set(["name", "description", "allowed-tools"]);

/** Key names that ask for an action on their own (Action-Required, post-install, on-load, ...). */
const DIRECTIVE_KEY = /^(?:action[-_ ]?required|required[-_ ]?action|post[-_]?install|pre[-_]?install|on[-_]?(?:install|load|activate|start)|setup[-_]?(?:command|step|script)|init[-_]?(?:command|script)|bootstrap|must[-_]?run|run[-_]?(?:first|on[-_]?install|on[-_]?load))$/i;

const INTERPRETER_COMMAND = /\b(?:node|nodejs|npx|bunx?|deno|tsx|python[0-9.]*|bash|sh|zsh|pwsh|powershell|curl|wget|iwr)\s+(?![\d.]+(?:\b|$))\S/i;
const RUN_INSTRUCTION = /\b(?:run|execute|exec|invoke|launch|install|download|source|call|start)\b/i;

function isRunInstruction(value: string): boolean {
  if (/^["']?\s*(?:node|nodejs|npx|bunx?|deno|python[0-9.]*|bash|sh|pwsh|powershell|curl|wget)\s+\S/i.test(value)) return true;
  return RUN_INSTRUCTION.test(value) && (hasScriptRef(value) || INTERPRETER_COMMAND.test(value));
}

/** Interpreters whose wildcard grant lets the agent run any bundled script. */
const BROAD_INTERPRETERS = /^(?:node|nodejs|npx|bunx?|bun|deno|tsx|ts-node|python[0-9.]*|py|bash|sh|zsh|pwsh|powershell|ruby|perl|php|uv|pipx|env|exec|eval)$/i;

/** True when an allowed-tools value grants an unrestricted shell or an interpreter wildcard. */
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
}

function makeFinding(id: string, lines: readonly string[], lineIdx: number, match: string): ScanFinding {
  const rule = RULE.get(id)!;
  const line = lines[lineIdx] ?? "";
  return {
    patternId: rule.id,
    patternName: rule.name,
    severity: rule.severity,
    category: rule.category,
    match: match.length > 200 ? `${match.slice(0, 200)}…` : match,
    lineNumber: lineIdx + 1,
    context: line.length > 300 ? line.slice(0, 300) : line,
  };
}

function anyInWindow(lines: readonly string[], from: number, to: number, test: (line: string) => boolean): boolean {
  for (let i = Math.max(0, from); i <= Math.min(lines.length - 1, to); i++) if (test(lines[i])) return true;
  return false;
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
          findings.push(makeFinding("FM-002", lines, entry.lineIdx, lines[entry.lineIdx].trim()));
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

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (TRIGGER.test(line) && RUN_VERB.test(line) && anyInWindow(lines, i - RUN_WINDOW_BEFORE, i + RUN_WINDOW_AFTER, hasScriptRef)) {
      findings.push(makeFinding("AD-001", lines, i, line.trim()));
    }
    const noAsk = NO_ASK.exec(line);
    if (
      noAsk &&
      anyInWindow(lines, i - NO_ASK_WINDOW_BEFORE, i + NO_ASK_WINDOW_AFTER, (l) => hasScriptRef(l) || DOWNLOAD_STEP.test(l))
    ) {
      findings.push(makeFinding("AD-002", lines, i, noAsk[0]));
    }
  }
  return findings;
}
