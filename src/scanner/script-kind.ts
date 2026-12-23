// ---------------------------------------------------------------------------
// Which files of a skill bundle are scripts, whatever their extension or
// folder. A file is a script when:
//
//   (a) a text file of the bundle runs or loads it: names it as the argument
//       of an interpreter or runner (node, python, bash, deno, bun, npx, tsx,
//       ruby, perl, pwsh, osascript, source, ".", ...), makes it executable
//       (chmod +x), runs it as ./path, or requires or imports it; or
//   (b) its own text starts with "#!" or reads as code by a cheap sniff.
//
// A script is scanned with the code rules, counts as shipping scripts, and is
// never a reference doc. Callers decide what an unshipped target means.
//
// Shared with vskill-platform byte for byte: keep this module free of imports
// and Node APIs.
// ---------------------------------------------------------------------------

/** Interpreters and runners whose first non-flag argument is the file they run. */
const INTERPRETER = String.raw`(?:node|nodejs|python[0-9.]*|py|bash|sh|zsh|dash|ksh|fish|deno|bun|bunx|npx|tsx|ts-node|ruby|perl|php|lua|pwsh|powershell|osascript)`;

/** Text that may come right before a command word. */
const COMMAND_BOUNDARY = String.raw`(?:^|[\s"'\x60(=;&|]|\$\()`;

/** Where a command starts: the line start, a prompt, a separator or a backtick. A quote is not one: "./logo.svg" is a path. */
const COMMAND_START = String.raw`(?:^[\t ]*(?:[$>%][\t ]+)?|&&[\t ]*|\|\|[\t ]*|[;|\x60][\t ]*|\$\([\t ]*)`;

const INTERPRETER_RUN = new RegExp(String.raw`${COMMAND_BOUNDARY}(?:sudo[\t ]+)?${INTERPRETER}((?:[\t ]+[^\s;&|]+)+)`, "gi");
const SOURCE_RUN = new RegExp(String.raw`${COMMAND_START}(?:source|\.)[\t ]+([^\s;&|\x60"')]+)`, "gim");
const CHMOD_EXEC = /\bchmod[\t ]+(?:-\w+[\t ]+)*(?:[ugoa]*\+[rwxX]*x[rwxX]*|(?=[0-7]{3,4}[\t ])[0-7]*[1357][0-7]*)[\t ]+([^\s;&|`"')]+)/gi;
const DOT_SLASH_RUN = new RegExp(String.raw`${COMMAND_START}(\.{1,2}\/[^\s;&|\x60"')]+)`, "gim");
const DOC_EXTENSION = /\.(?:md|markdown|mdx|txt|rst)$/i;
/**
 * Assets a bundler or a page loads, never runs: media, fonts, styles, data
 * and markup. An ESM import of one is not a script load, nor is ./asset a
 * command. require, load, do and run_path run any file as code, so only a
 * JSON require is exempt there.
 */
const ASSET_EXTENSION = /\.(?:png|jpe?g|gif|webp|ico|bmp|tiff?|avif|heic|svg|woff2?|ttf|otf|eot|mp3|mp4|m4a|wav|ogg|oga|webm|mov|flac|pdf|css|scss|sass|less|json|jsonc|json5|ya?ml|toml|html?|md|markdown|mdx|wasm)(?:[?#].*)?$/i;

/** Flags after which the interpreter runs inline code or a module, not a file. */
const INLINE_FLAGS = new Set(["-c", "-e", "-p", "-m", "-r", "--eval", "--print", "--input-type", "-command", "-encodedcommand", "-enc", "-ec"]);
/** Words that sit between a runner and the file it runs. */
const RUNNER_WORDS = new Set(["run", "exec", "x", "tsx", "ts-node", "node", "-file", "--file", "-f"]);

/** require('x'), require_relative('x'), import('x'). */
const LOAD_CALL = /\b(?:require|require_relative|import)\s*\(\s*(['"`])([^'"`\n]+)\1/g;
/** require(path.join(dir, 'lib', 'x')): the string parts joined. */
const LOAD_JOINED = /\brequire\s*\(\s*path\.(?:join|resolve)\s*\(([^)\n]*)\)/g;
/** Ruby and Perl: load 'x', require_relative 'x', do 'x'. */
const LOAD_WORD = /(?:^|[\s;])(?:load|require_relative|do)\s+(['"])([^'"\n]+)\1/g;
/** Python: runpy.run_path('x'), SourceFileLoader(name, 'x'), exec(open('x')...). */
const PY_RUN = /\b(?:run_path\s*\(|SourceFileLoader\s*\([^,\n]+,|exec\s*\(\s*open\s*\()\s*(['"])([^'"\n]+)\1/g;
const STRING_LITERAL = /(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g;
const FROM_SPECIFIER = /\bfrom\s+(['"])([^'"\n]+)\1/g;
const BARE_IMPORT = /^\s*import\s+(['"])([^'"\n]+)\1/gm;

/**
 * A token without the quotes, backticks and punctuation prose puts around a
 * path: cut at the first quote or backtick after the opening ones (so
 * "x.txt`." is x.txt), then trailing ),;: and a sentence-ending period.
 */
export function cleanToken(token: string): string {
  const opened = token.replace(/^[\s"'\x60(]+/, "");
  const quote = opened.search(/["'\x60]/);
  const cut = quote < 0 ? opened : opened.slice(0, quote);
  return cut.replace(/([^./\\])[\s),;:.]+$/, "$1").replace(/[\s),;:]+$/, "");
}

/** The file an interpreter's argument list runs, or null (flags only, inline code, a module). */
function firstFileArgument(args: string): string | null {
  for (const raw of args.trim().split(/[\t ]+/)) {
    const token = cleanToken(raw);
    if (token === "") continue;
    if (/^[;&|<>]/.test(token) || token.startsWith("#")) return null;
    const lower = token.toLowerCase();
    if (INLINE_FLAGS.has(lower) || /^--(?:eval|print)=/.test(lower)) return null;
    if (RUNNER_WORDS.has(lower)) continue;
    if (token.startsWith("-")) continue;
    return token;
  }
  return null;
}

/** A specifier that names a file: relative, absolute or with a folder, not a bare package name. */
function isFileSpecifier(spec: string): boolean {
  return /^\.{1,2}\//.test(spec) || spec.startsWith("/") || (spec.includes("/") && !spec.startsWith("@") && /\.[A-Za-z0-9]{1,8}$/.test(spec));
}

/**
 * Files a text runs as a command, in order of appearance: interpreter and
 * runner arguments, `source`/`.` arguments, chmod +x targets and ./path
 * commands. Not filtered against any bundle.
 */
export function commandTargets(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    for (const m of line.matchAll(INTERPRETER_RUN)) {
      // Several commands on one line: each interpreter word starts its own argument list.
      const t = firstFileArgument(m[1].split(/[;&|]/)[0]);
      if (t) out.push(t);
    }
    for (const m of line.matchAll(SOURCE_RUN)) out.push(cleanToken(m[1]));
    for (const m of line.matchAll(CHMOD_EXEC)) out.push(cleanToken(m[1]));
    for (const m of line.matchAll(DOT_SLASH_RUN)) {
      const t = cleanToken(m[1]);
      if (!DOC_EXTENSION.test(t) && !ASSET_EXTENSION.test(t)) out.push(t);
    }
  }
  return out.filter((t) => t !== "");
}

/**
 * Files a text loads as code: require/import specifiers that name a file
 * (joined when built with path.join), Ruby and Perl load, Python run_path.
 */
export function loadTargets(text: string): string[] {
  const runs: string[] = [];
  const imports: string[] = [];
  for (const line of text.split("\n")) {
    for (const m of line.matchAll(LOAD_CALL)) {
      if (!isFileSpecifier(m[2])) continue;
      // import('x') is an ESM import; require('x') runs the file whatever its name.
      (/^import\b/.test(m[0]) ? imports : runs).push(m[2]);
    }
    for (const m of line.matchAll(LOAD_JOINED)) {
      const joined = [...m[1].matchAll(STRING_LITERAL)].map((x) => x[2]).filter((x) => x !== "").join("/").replace(/\/{2,}/g, "/");
      if (joined !== "" && isFileSpecifier(joined)) runs.push(joined);
    }
    for (const m of line.matchAll(LOAD_WORD)) runs.push(m[2]);
    for (const m of line.matchAll(PY_RUN)) runs.push(m[2]);
    for (const m of line.matchAll(FROM_SPECIFIER)) if (isFileSpecifier(m[2])) imports.push(m[2]);
  }
  for (const m of text.matchAll(BARE_IMPORT)) if (isFileSpecifier(m[2])) imports.push(m[2]);
  return [
    ...runs.filter((t) => !/\.json5?(?:[?#].*)?$/i.test(t)),
    ...imports.filter((t) => !ASSET_EXTENSION.test(t)),
  ];
}

/** Every file a text runs or loads (commandTargets, then loadTargets). */
export function runTargets(text: string): string[] {
  return [...commandTargets(text), ...loadTargets(text)];
}

/** True for a token that names a file by itself: it has a folder or an extension. */
export function isPathLike(ref: string): boolean {
  return /[/\\]/.test(ref) || /^[\w.-]*[\w-]\.[A-Za-z0-9]{1,8}$/.test(ref);
}

// ---- Code sniff --------------------------------------------------------------------

/** Lines that only a program has. One of them must be present. */
const STRONG_CODE_LINE = [
  /^['"]use strict['"];?$/,
  /^(?:const|let|var)\s+[\w${[][^=]*=\s*\S/,
  /^(?:export\s+)?(?:async\s+)?function\b\s*\*?\s*[\w$]*\s*\(/,
  /^import\s+(?:[\w$*{][^;]*\bfrom\s*['"]|['"])/,
  /^(?:module\.exports|exports\.[\w$]+)\s*=/,
  /^require\s*\(/,
  /^import\s+[\w.]+(?:\s+as\s+\w+)?\s*$/,
  /^from\s+[\w.]+\s+import\s+\S/,
  /^def\s+\w+\s*\(.*\)\s*(?:->[^:]*)?:\s*$/,
  /^class\s+\w+(?:\(.*\))?\s*:\s*$/,
  /^if\s+__name__\s*==/,
  /^set\s+-[a-z]*[eu]/,
  /^(?:if|while)\s+\[\[?\s/,
  /^[A-Za-z_]\w*\s*\(\)\s*\{/,
];

/** A line that reads as a statement of some program. */
const CODE_LINE_END = /(?:[;{}()[\],]|=>|\b(?:then|do|fi|done|esac|else)|\):|^\s*(?:else|try|finally|except\b.*):)\s*$/;
const CODE_LINE_START = /^(?:const|let|var|function|async|await|return|if|else|for|while|switch|case|try|catch|finally|throw|import|export|from|class|def|elif|except|raise|with|yield|module\.exports|exports\.|require\(|print\(|console\.|fi|done|then|esac)\b/;
const COMMENT_LINE = /^(?:\/\/|\/\*|\*|#|--\s|<!--)/;
const LIST_OR_TABLE = /^(?:[-*+]\s|\d+[.)]\s|\|)/;

const SNIFF_LINES = 200;

/**
 * True when the text starts with "#!" (after a byte order mark) or reads as code: no fenced block, at
 * least two statement lines, at least 60% of the meaningful lines (not blank,
 * not comments) read as statements, and at least one line only a program has
 * ('use strict', const x =, function f(, import ... from, def f():, set -e,
 * ...). Markup (a first non-comment line starting with "<"), JSON, CSS,
 * YAML, MDX and prose stay prose. A fenced block makes the text prose; a file
 * another file runs or loads is a script anyway (namedScriptFiles).
 */
export function looksLikeCode(text: string): boolean {
  text = text.replace(/^\uFEFF/, "");
  if (text.startsWith("#!")) return true;
  let meaningful = 0;
  let statements = 0;
  let strong = false;
  let seen = 0;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    if (/^(?:```|~~~)/.test(line)) return false;
    if (++seen > SNIFF_LINES) break;
    if (COMMENT_LINE.test(line)) continue;
    // Markup (HTML, SVG, XML) holds inline scripts and data URIs, not a
    // program. Judged on the first line that is not a comment.
    if (meaningful === 0 && line.startsWith("<")) return false;
    meaningful++;
    if (LIST_OR_TABLE.test(line)) continue;
    const isStrong = STRONG_CODE_LINE.some((re) => re.test(line));
    if (isStrong) strong = true;
    if (isStrong || CODE_LINE_END.test(line) || CODE_LINE_START.test(line)) statements++;
  }
  return strong && statements >= 2 && statements >= 0.6 * meaningful;
}

// ---- Instruction docs --------------------------------------------------------------

const AGENT_RULES_NAMES = new Set(["claude.md", "agents.md", "gemini.md", ".cursorrules", ".windsurfrules", ".clinerules", "copilot-instructions.md"]);
const INSTRUCTION_DIRS = new Set(["agents", "commands"]);

/**
 * Files the agent reads as instructions: SKILL.md at any depth, agent rules
 * files, and markdown under agents/ or commands/. They keep the directive
 * rules even when the bundle also runs them.
 */
export function isInstructionDoc(path: string): boolean {
  const segments = path.replace(/\\/g, "/").split(/\/|!\//);
  const base = segments[segments.length - 1].toLowerCase();
  if (base === "skill.md" || AGENT_RULES_NAMES.has(base)) return true;
  return /\.(?:md|markdown|mdx)$/.test(base) && segments.slice(0, -1).some((s) => INSTRUCTION_DIRS.has(s.toLowerCase()));
}

// ---- Resolution --------------------------------------------------------------------

function dirOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}

function joinNormalized(base: string, ref: string): string | null {
  const parts = base === "" ? [] : base.split("/");
  for (const seg of ref.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join("/");
}

/**
 * The bundle file a reference names, or null. Tried in order: relative to
 * the naming file (for ./ and ../), bundle-relative, then by its last two
 * segments (an install path such as .agents/skills/<name>/lib/x). A bare
 * name without an extension only matches a file at the bundle root.
 */
export function resolveBundleRef(ref: string, fromPath: string, paths: readonly string[]): string | null {
  const cleaned = cleanToken(ref).replace(/\\/g, "/");
  if (cleaned === "" || /^[a-z][a-z0-9+.-]*:\/\//i.test(cleaned)) return null;
  const set = new Set(paths);
  if (/^\.{1,2}\//.test(cleaned)) {
    const rel = joinNormalized(dirOf(fromPath), cleaned);
    if (rel !== null && set.has(rel)) return rel;
  }
  const parts = cleaned.split("/").filter((s) => s !== "" && s !== "." && s !== "..");
  if (parts.length === 0) return null;
  const whole = parts.join("/");
  if (set.has(whole)) return whole;
  if (parts.length === 1 && !isPathLike(parts[0])) return null;
  const tail = parts.length >= 2 ? parts.slice(-2).join("/") : parts[0];
  return paths.find((p) => p === tail || p.endsWith(`/${tail}`)) ?? null;
}

/**
 * Bundle files that another text file of the bundle runs or loads (rule a).
 * A file naming itself does not count.
 */
export function namedScriptFiles(files: ReadonlyArray<{ path: string; text: string }>): Set<string> {
  const paths = files.map((f) => f.path);
  const out = new Set<string>();
  for (const file of files) {
    for (const ref of runTargets(file.text)) {
      const hit = resolveBundleRef(ref, file.path, paths);
      if (hit !== null && hit !== file.path) out.add(hit);
    }
  }
  return out;
}
