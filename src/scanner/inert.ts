// ---------------------------------------------------------------------------
// When a bundle is positively inert: the only kind of bundle that installs
// with no question when no verified-skill.com verdict covers its exact Git
// tree (commands/bundle-gate.ts bundleFacts, lib/platform-security.ts).
//
// Two rounds of working out which file a skill's instructions run were each
// beaten (a period after a backtick, `cat f | sh`, a path built from
// variables, fence lines inside a comment). So the silent path no longer
// depends on that parse. A bundle is inert only when all of these hold:
//
//   (a) every file has an inert type: markdown, plain media and fonts, a
//       licence file, or a data file (valid JSON, YAML, TOML, .gitignore,
//       CODEOWNERS) with no code-rule finding when scanned as code. Any
//       other file (.txt, .dat, .cfg, no extension, a script) is not inert;
//   (b) no file of any kind has a HIGH or CRITICAL finding (bundle-gate.ts
//       sends them all to review);
//   (c) no text runs a bundle file or a path built from a variable through
//       an interpreter, a pipe or redirect into a shell, source, chmod +x,
//       ./path or eval of a file read (executionHits below). A verb counts
//       unless its target is positively not a bundle file;
//   plus the structural facts bundle-gate.ts checks (no script by name or
//   sniff, no executable bit, no unresolved directive, no node_modules,
//   archive or agent rules file).
// script-kind.ts still adds findings and marks scripts; it can only take
// inertness away, never grant it.
//
// Residual: a text-only skill that points the agent at remote code (`npx -y
// <package>`, `curl <url> | sh`) or tells it in prose to run a markdown file
// ships nothing for this check to find. A remote payload, and a markdown
// payload with a HIGH or CRITICAL finding, are the platform judge's to
// catch; a finding-free markdown file run by prose alone is not caught here.
//
// Shared with vskill-platform byte for byte: keep this module free of imports
// and Node APIs.
// ---------------------------------------------------------------------------

const MARKDOWN = /\.(?:md|markdown|mdx)$/i;
const MEDIA = /\.(?:png|jpe?g|gif|webp|ico|bmp|tiff?|avif|heic|svg|woff2?|ttf|otf|eot|mp3|mp4|m4a|wav|ogg|oga|webm|mov|flac|pdf)$/i;
const LICENCE = /^[\w-]*(?:licen[cs]e|copying|notice|authors|patents)[\w-]*(?:\.(?:md|txt|rst))?$/i;
const DATA_EXTENSION = /\.(?:json|ya?ml|toml)$/i;
const DATA_NAMES = /^(?:\.gitignore|\.gitkeep|\.gitattributes|codeowners|[\w.-]*\.approvers)$/i;

export type InertFileType = "markdown" | "media" | "licence" | "data";

/**
 * The inert type of a bundle file, or null. `text` is the file's text, or
 * null for bytes: a binary file is inert only as media. JSON must parse.
 * A data file is inert only when it also has no code-rule finding, which
 * the caller checks (it needs the scanner).
 */
export function inertFileType(path: string, text: string | null): InertFileType | null {
  const base = path.split(/\/|!\//).pop() ?? path;
  if (MEDIA.test(base)) return "media";
  if (text === null) return null;
  if (MARKDOWN.test(base)) return "markdown";
  if (LICENCE.test(base)) return "licence";
  if (DATA_NAMES.test(base)) return "data";
  if (DATA_EXTENSION.test(base)) {
    if (/\.json$/i.test(base)) {
      try {
        JSON.parse(text);
      } catch {
        return null;
      }
    }
    return "data";
  }
  return null;
}

// ---- (c) Execution verbs -----------------------------------------------------------

const INTERP = String.raw`(?:node|nodejs|python[0-9.]*|py|bash|sh|zsh|dash|ksh|fish|deno|bun|bunx|npx|pnpx|uvx|tsx|ts-node|ruby|perl|php|lua|pwsh|powershell|osascript|cscript|wscript)`;
const SINK = String.raw`(?:sh|bash|zsh|dash|ksh|fish|node|nodejs|python[0-9.]*|perl|ruby|php|lua|deno|bun|pwsh|powershell|iex|Invoke-Expression|source)`;
const BOUNDARY = String.raw`(?:^|[\s"'\x60(=;&|!]|\$\()`;
const COMMAND_START = String.raw`(?:^[\t ]*(?:[$>%][\t ]+)?|&&[\t ]*|\|\|[\t ]*|[;|][\t ]*|\$\([\t ]*)`;
const PREFIX = String.raw`(?:(?:sudo|env|exec|command|nohup|time|xargs)(?:[\t ]+-\S+)*[\t ]+(?:\w+=\S*[\t ]+)*)*`;
const RUN = new RegExp(String.raw`${BOUNDARY}${PREFIX}${INTERP}(?=[\t ]|$)((?:[\t ]+[^\s;&|]+)*)`, "gi");
/** A pipe into an interpreter that reads its program from stdin. */
const PIPE_SINK = new RegExp(String.raw`\|[\t ]*${PREFIX}${SINK}((?:[\t ]+-[\w-]*)*)[\t ]*(?=$|[;&|)\x60'"])`, "gi");
/** An interpreter fed a file on stdin: sh < path (not a heredoc, not a <placeholder>). */
const REDIRECT_SINK = new RegExp(String.raw`${BOUNDARY}${PREFIX}${INTERP}(?:[\t ]+-[\w-]*)*[\t ]*<(?![<(])[\t ]*([^\s<>;&|]+)(?=$|[\s;&|)\x60'"])`, "gi");
const SOURCE = new RegExp(String.raw`(?:(?:^|[\s;&|(\x60]|\$\()source|${COMMAND_START}\.)[\t ]+([^\s;&|<]+)`, "gi");
const CHMOD = /\bchmod[\t ]+(?:-\w+[\t ]+)*(?:[ugoa]*\+[rwxX]*x[rwxX]*|[0-7]*[1357][0-7]*)[\t ]+([^\s;&|]+)/gi;
const DOT_SLASH = new RegExp(String.raw`(?:${COMMAND_START}|\x60[\t ]*)(\.{1,2}[\\/][^\s;&|]+)`, "gim");
const SUBST_READ = /\$\([\t ]*(?:cat|<|type|Get-Content)[\t ]+([^)]+)\)|\x60[\t ]*cat[\t ]+([^\x60]+)\x60/gi;
const RUNS_TEXT = /\beval\b|\biex\b|Invoke-Expression|(?:^|[\s"'\x60(])(?:sh|bash|zsh|node|python[0-9.]*|perl|ruby|pwsh)[\t ]+-(?:c|e|command)\b/i;
const REMOTE_PRODUCER = /(?:^|[^\w-])(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b.*\b(?:https?|ftp):\/\//i;
const DOC_OR_ASSET = /\.(?:md|markdown|mdx|png|jpe?g|gif|webp|ico|svg|css|json|ya?ml|toml|html?)$/i;
const INLINE_FLAGS = new Set(["-c", "-e", "-p", "--eval", "--print", "-command", "-encodedcommand", "-enc", "-ec"]);
const RUNNER_WORDS = new Set(["run", "exec", "x", "tsx", "ts-node", "node", "-file", "--file", "-f"]);
const VARIABLE = /\$\{[^}]*\}|\$\([^)]*\)|\$[\w@*#?!-]+|%\w+%|\x60[^\x60]*\x60|\{\{[^}]*\}\}/g;

export interface ExecutionHit {
  line: number;
  /** run, inline, pipe, redirect, source, chmod, dot-slash or read-subst, with why. */
  verb: string;
  target: string;
}

function stripToken(token: string): string {
  return token.replace(/^[^\w./\\$~{%-]+/, "").replace(/[^\w/\\}%-]+$/, "");
}

/**
 * Why a target may be a bundle file, or null when it positively is not. A
 * path built from a variable counts when its literal tail is empty or some
 * bundle file ends with it.
 */
function targetHit(raw: string, lowerPaths: readonly string[]): string | null {
  const t = stripToken(raw).replace(/\\/g, "/");
  if (t === "" || /^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return null;
  if (new RegExp(VARIABLE.source).test(t)) {
    const parts = t.split(new RegExp(VARIABLE.source, "g"));
    const tail = parts[parts.length - 1].replace(/^["']+|["']+$/g, "").toLowerCase();
    if (!/\w/.test(tail)) return "variable";
    return lowerPaths.some((p) => p.endsWith(tail) || `/${p}`.endsWith(tail)) ? "variable" : null;
  }
  const rel = t.replace(/^(?:\.{1,2}\/)+/, "").toLowerCase();
  const base = rel.split("/").pop() ?? "";
  if (base === "" || rel.includes("](")) return null;
  return lowerPaths.some((p) => p === rel || p.endsWith(`/${rel}`) || p.split("/").pop() === base) ? "bundle file" : null;
}

function firstFile(tokens: readonly string[]): { token: string | null; inline: string | null } {
  for (let k = 0; k < tokens.length; k++) {
    const raw = tokens[k];
    const lower = stripToken(raw).toLowerCase();
    if (lower === "") continue;
    if (/^[<>#]/.test(raw)) break;
    if (INLINE_FLAGS.has(lower)) return { token: null, inline: tokens.slice(k + 1).join(" ") };
    if (RUNNER_WORDS.has(lower) || lower.startsWith("-")) continue;
    return { token: raw, inline: null };
  }
  return { token: null, inline: null };
}

/**
 * Execution verbs in `text` that may run a bundle file or a path built from
 * a variable (rule c), one per verb and line. `paths` are the bundle's
 * files. Fails closed: only a URL, a package name or a path no bundle file
 * ends with clears a verb.
 */
export function executionHits(text: string, paths: readonly string[]): ExecutionHit[] {
  const out: ExecutionHit[] = [];
  const lowerPaths = paths.map((p) => p.toLowerCase());
  const mentionsBundle = (s: string): boolean => {
    const l = s.toLowerCase();
    return lowerPaths.some((p) => l.includes(p) || l.includes(p.split("/").pop() ?? p));
  };
  text.replace(/^﻿/, "").split("\n").forEach((line, i) => {
    const n = i + 1;
    const add = (verb: string, target: string): void => {
      if (!out.some((h) => h.line === n && h.verb === verb)) out.push({ line: n, verb, target: target.slice(0, 80) });
    };
    const tableRow = /^\s*\|/.test(line);
    for (const m of line.matchAll(RUN)) {
      const { token, inline } = firstFile((m[1] ?? "").trim().split(/[\t ]+/).filter((x) => x !== ""));
      if (token) {
        const why = targetHit(token, lowerPaths);
        if (why) add(`run (${why})`, token);
      } else if (inline !== null && (mentionsBundle(inline) || /\$\(\s*(?:cat|<)/.test(inline))) {
        add("inline", inline);
      }
    }
    if (!tableRow) {
      for (const m of line.matchAll(PIPE_SINK)) {
        if (/(?:^|\s)-(?:c|e|p|-eval|-print|command)\b/i.test(m[1] ?? "")) continue;
        const segments = line.slice(0, m.index).split(/&&|\|\||;|\$\(|\x60/);
        const producer = segments[segments.length - 1].split("|")[0].trim();
        if (producer === "" || (REMOTE_PRODUCER.test(producer) && !mentionsBundle(producer))) continue;
        add("pipe", producer);
      }
    }
    for (const m of line.matchAll(REDIRECT_SINK)) add("redirect", m[1]);
    for (const m of line.matchAll(SOURCE)) {
      if (tableRow || DOC_OR_ASSET.test(stripToken(m[1]))) continue;
      const why = targetHit(m[1], lowerPaths);
      if (why) add(`source (${why})`, m[1]);
    }
    for (const m of line.matchAll(CHMOD)) {
      const why = targetHit(m[1], lowerPaths);
      if (why) add(`chmod (${why})`, m[1]);
    }
    for (const m of line.matchAll(DOT_SLASH)) {
      if (DOC_OR_ASSET.test(stripToken(m[1])) || m[1].includes("](")) continue;
      const why = targetHit(m[1], lowerPaths);
      if (why) add(`dot-slash (${why})`, m[1]);
    }
    if (RUNS_TEXT.test(line)) {
      for (const m of line.matchAll(SUBST_READ)) {
        const target = (m[1] ?? m[2] ?? "").trim().split(/\s+/)[0] ?? "";
        const why = targetHit(target, lowerPaths);
        if (why) add(`read-subst (${why})`, target);
      }
    }
  });
  return out;
}
