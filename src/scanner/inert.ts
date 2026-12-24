// ---------------------------------------------------------------------------
// When a bundle is positively inert: the only kind of bundle that installs
// with no question when no verified-skill.com verdict covers its exact Git
// tree (commands/bundle-gate.ts bundleFacts, lib/platform-security.ts).
//
// Every round of working out which file a skill's instructions run was
// beaten by another way to write the same command. So whether a bundle may
// install silently is decided from file names and bytes alone, never from
// what SKILL.md says about a file. A bundle is inert only when all of these
// hold:
//
//   (a) every file is a markdown text by extension (.md, .mdx, .markdown)
//       or well-formed media (inertFileType, notInertByType). Media is
//       well formed only when its magic number matches its extension and no
//       byte follows its end marker (PNG IEND, JPEG EOI, GIF trailer, the
//       RIFF length, and so on; mediaNotInert below); a format whose end
//       cannot be checked is not inert, nor is a PNG with a compressed
//       text chunk, nor media whose printable text runs have a HIGH or
//       CRITICAL finding (mediaTextRuns). An SVG is inert only without a
//       script, event handler, foreignObject, internal DTD subset,
//       javascript:/vbscript:/data: link or animation of a link. Every
//       other file is not inert: LICENSE, NOTICE and any name without an
//       extension, .txt, JSON, YAML, TOML and other data or config, and
//       every script. This rule alone keeps every byte that is not
//       markdown or media off the silent path; the checks below can only
//       add reasons, never grant;
//   (b) no file of any kind has a HIGH or CRITICAL finding, including one in
//       a markdown code block (bundle-gate.ts sends them all to review; the
//       info downgrade inside fences applies to the score and listing only);
//   (c) no text runs a bundle file or a path built from a variable
//       (executionHits below). In code (a fenced block line, an inline code
//       span, a `!` command line, front matter) this ignores grammar: any
//       execution word next to the name of another bundle file counts, and
//       so does a run command whose target is a glob matching a bundle file,
//       a path that leaves the skill folder (`../`), or a command word with
//       a non-ASCII or zero-width character (oddRunHits). In prose,
//       interpreter runs, pipes and redirects into a shell, source,
//       chmod +x, ./path and eval of a file read count unless their target
//       is positively not a bundle file (a URL, a package name, a path no
//       bundle file ends with). These are extra reasons only: with (a) in
//       place, none of them is what keeps a shipped script off the silent
//       path;
//   plus the structural facts bundle-gate.ts checks (no script by name or
//   sniff, no executable bit, no unresolved directive, no node_modules,
//   archive or agent rules file). When several skills install together
//   (plugins, marketplaces, discovery), a reference from one into a sibling
//   makes both not inert, and the siblings are scanned as one bundle for
//   hard-fail findings (commands/sibling-gate.ts).
// script-kind.ts, (b), (c) and the sibling check can only take inertness
// away, never grant it.
//
// Residual, kept on purpose and pinned by tests: a markdown-only bundle
// whose prose or fenced text tells the agent to fetch or write code and run
// it (`npx -y <package>`, `curl <url> | sh`, "save this block as x.sh and
// run it") ships nothing executable. With a HIGH or CRITICAL finding that is
// a review finding (b); without one it installs, and is left to the
// platform judge. A script kept inside a .md file and run because the prose
// says so is the same residual: (c) and the sniff catch some such cases,
// but no new prose rule is added for it. Data hidden inside compressed or
// pixel data of a media file, or encoded in its text, is the same residual:
// it needs prose telling the agent to extract, decode and run it.
// Well-formed media can also carry plain text that prose tells the agent to
// run: the media text pass flags only text that matches a scan rule, so
// such a file is the same residual.
//
// Keep this module free of imports and Node APIs so vskill-platform can
// share it; its copy there predates the round 7 media and run-command rules.
// ---------------------------------------------------------------------------

const MARKDOWN = /\.(?:md|markdown|mdx)$/i;
const MEDIA = /\.(?:png|jpe?g|gif|webp|ico|bmp|tiff?|avif|heic|svg|woff2?|ttf|otf|eot|mp3|mp4|m4a|wav|ogg|oga|webm|mov|flac|pdf)$/i;

export type InertFileType = "markdown" | "media";

/**
 * The inert type of a bundle file, or null: the allowlist (a) in the header.
 * `content` is the file's text, or its bytes when it is not UTF-8 text. A
 * markdown name is inert only as text; a media name only as media that
 * passes mediaNotInert. Every other name is null, whatever its content:
 * this decision reads only the name and the bytes, never another file.
 */
export function inertFileType(path: string, content: string | Uint8Array | null): InertFileType | null {
  const base = path.split(/\/|!\//).pop() ?? path;
  if (MEDIA.test(base)) return mediaNotInert(path, content) === null ? "media" : null;
  if (MARKDOWN.test(base)) return typeof content === "string" ? "markdown" : null;
  return null;
}

/**
 * Why one bundle file keeps the bundle from being inert by name and bytes
 * alone, or null when it is a markdown text or well-formed media. The
 * caller adds the checks that need the scanner (media text, findings).
 */
export function notInertByType(path: string, content: string | Uint8Array | null): string | null {
  const base = path.split(/\/|!\//).pop() ?? path;
  if (MEDIA.test(base)) return mediaNotInert(path, content);
  if (MARKDOWN.test(base)) return typeof content === "string" ? null : "markdown name on a file that is not text";
  return "not markdown or media";
}

// ---- Media ---------------------------------------------------------------------------
//
// SVG is markup a browser runs: inert only without a script element, an
// event-handler attribute, foreignObject (under any namespace prefix), an
// internal DTD subset, a javascript:, vbscript: or data: link, a script
// scheme anywhere in an attribute value, or an animation of a link. Other
// media is inert only when its magic number matches its extension and its
// structure, walked from the header, ends exactly at the end of the file:
// PNG at IEND, JPEG at EOI (segments and scan data walked, so an embedded
// thumbnail's EOI does not count), GIF at its trailer (blocks walked), WebP, WAV and AVI at their RIFF length, BMP and EOT at their
// header length, ICO at its last image, WOFF and WOFF2 at their header
// length, TrueType and OpenType at their last table, PDF at its last %%EOF
// (whitespace after it only), MP4, MOV, M4A, AVIF and HEIC at their last
// box, Ogg at its last page, WebM at its last top-level element. Formats
// with no end this module can check (MP3, FLAC, TIFF, font collections)
// are not inert. A media name that arrives as text (other than SVG), or an
// SVG that arrives as bytes, is not inert either.

const SVG_ACTIVE = /<\s*(?:[^\s<>/:]+:)?(?:script|foreignObject|handler)\b|[\s"'/:]on[a-z]+\s*=|=\s*["']?\s*(?:javascript|vbscript|data)\s*:|url\(\s*["']?\s*(?:javascript|vbscript|data)\s*:/i;
/** An internal DTD subset can define entities that build a link scheme from parts. */
const SVG_DTD_SUBSET = /<!ENTITY\b|<!DOCTYPE[^>]*\[/i;
/** An animation that sets a link (href, xlink:href) under any namespace prefix. */
const SVG_ANIMATES_LINK = /<\s*(?:[^\s<>/:]+:)?(?:animate\w*|set)\b[^>]*\battributeName\s*=\s*["']?\s*(?:[^\s"'>:]+:)?href\b/i;
/** A script scheme anywhere inside an attribute value (values="#;javascript:...", to, from, by). */
const SVG_SCHEME_IN_VALUE = /=\s*(?:"[^"]*|'[^']*|[^\s"'>]*)(?<![a-z])(?:javascript|vbscript)\s*:/i;

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(Math.min(parseInt(d, 10), 0x10ffff)))
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n")
    .replace(/&colon;/gi, ":");
}

/**
 * True when an SVG's text holds nothing a browser runs: no script,
 * foreignObject or handler element under any namespace prefix, no event
 * handler attribute, no javascript:, vbscript: or data: link, no
 * javascript: or vbscript: anywhere in an attribute value, no animation
 * (animate, set, ...) that targets href or xlink:href (all checked again
 * with tabs and line breaks removed, as URL parsers drop them inside a
 * scheme), and no internal DTD subset.
 */
export function svgIsInert(text: string): boolean {
  const flat = decodeEntities(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
  if (SVG_DTD_SUBSET.test(flat)) return false;
  const tight = flat.replace(/[\t\n\r]/g, "");
  return ![SVG_ACTIVE, SVG_ANIMATES_LINK, SVG_SCHEME_IN_VALUE].some((re) => re.test(flat) || re.test(tight));
}

const u16be = (b: Uint8Array, o: number): number => (b[o] << 8) | b[o + 1];
const u32be = (b: Uint8Array, o: number): number => ((b[o] << 24) >>> 0) + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
const u16le = (b: Uint8Array, o: number): number => b[o] | (b[o + 1] << 8);
const u32le = (b: Uint8Array, o: number): number => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + ((b[o + 3] << 24) >>> 0);
const ascii = (b: Uint8Array, o: number, n: number): string => String.fromCharCode(...b.subarray(o, o + n));
const startsWith = (b: Uint8Array, sig: readonly number[]): boolean => b.length >= sig.length && sig.every((x, i) => b[i] === x);

/** Byte offset where a PNG ends (after IEND's CRC), or -1. */
function pngEnd(b: Uint8Array): number {
  if (!startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return -1;
  let o = 8;
  while (o + 12 <= b.length) {
    const len = u32be(b, o);
    const type = ascii(b, o + 4, 4);
    const next = o + 12 + len;
    if (next > b.length) return -1;
    if (type === "IEND") return next;
    o = next;
  }
  return -1;
}

/** Byte offset just after a JPEG's EOI, walking segments and scan data, or -1. */
function jpegEnd(b: Uint8Array): number {
  if (!startsWith(b, [0xff, 0xd8])) return -1;
  let o = 2;
  while (o + 2 <= b.length) {
    if (b[o] !== 0xff) return -1;
    let m = b[o + 1];
    while (m === 0xff && o + 2 < b.length) { o++; m = b[o + 1]; } // fill bytes
    o += 2;
    if (m === 0xd9) return o;
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) continue;
    if (o + 2 > b.length) return -1;
    const len = u16be(b, o);
    if (len < 2 || o + len > b.length) return -1;
    o += len;
    if (m === 0xda) {
      // Entropy-coded data runs to the next marker that is not a stuffed 00 or a restart.
      while (o + 1 < b.length && !(b[o] === 0xff && b[o + 1] !== 0x00 && !(b[o + 1] >= 0xd0 && b[o + 1] <= 0xd7))) o++;
      if (o + 1 >= b.length) return -1;
    }
  }
  return -1;
}

/** Byte offset just after a GIF's trailer, walking its blocks, or -1. */
function gifEnd(b: Uint8Array): number {
  const sig = ascii(b, 0, 6);
  if (b.length < 13 || (sig !== "GIF87a" && sig !== "GIF89a")) return -1;
  let o = 13;
  if (b[10] & 0x80) o += 3 * (1 << ((b[10] & 0x07) + 1));
  const subBlocks = (): boolean => {
    while (o < b.length) {
      const n = b[o++];
      if (n === 0) return true;
      o += n;
    }
    return false;
  };
  while (o < b.length) {
    const t = b[o++];
    if (t === 0x3b) return o;
    if (t === 0x21) {
      o++; // label
      if (!subBlocks()) return -1;
    } else if (t === 0x2c) {
      if (o + 9 > b.length) return -1;
      const packed = b[o + 8];
      o += 9;
      if (packed & 0x80) o += 3 * (1 << ((packed & 0x07) + 1));
      o++; // LZW minimum code size
      if (!subBlocks()) return -1;
    } else return -1;
  }
  return -1;
}

/** End of a RIFF file of the given form type (WEBP, WAVE, AVI ), or -1. */
function riffEnd(b: Uint8Array, form: string): number {
  if (b.length < 12 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== form) return -1;
  const size = u32le(b, 4);
  return 8 + size + (size % 2);
}

/** End of an ISO base media file (MP4, MOV, M4A, AVIF, HEIC), walking top-level boxes, or -1. */
function bmffEnd(b: Uint8Array): number {
  const KNOWN = /^(?:ftyp|moov|mdat|free|skip|wide|meta|uuid|pnot|moof|mfra|sidx|styp|pdin|udta)$/;
  if (b.length < 8 || !KNOWN.test(ascii(b, 4, 4))) return -1;
  let o = 0;
  while (o + 8 <= b.length) {
    let size = u32be(b, o);
    const type = ascii(b, o + 4, 4);
    if (!/^[\x20-\x7e]{4}$/.test(type)) return -1;
    if (size === 1) {
      if (o + 16 > b.length) return -1;
      size = u32be(b, o + 8) * 2 ** 32 + u32be(b, o + 12);
    } else if (size === 0) {
      size = b.length - o;
    }
    if (size < 8 || o + size > b.length) return -1;
    o += size;
  }
  return o === b.length ? o : -1;
}

/** End of an Ogg stream, walking its pages, or -1. */
function oggEnd(b: Uint8Array): number {
  let o = 0;
  while (o < b.length) {
    if (o + 27 > b.length || ascii(b, o, 4) !== "OggS") return -1;
    const n = b[o + 26];
    if (o + 27 + n > b.length) return -1;
    let body = 0;
    for (let k = 0; k < n; k++) body += b[o + 27 + k];
    o += 27 + n + body;
  }
  return o === b.length ? o : -1;
}

/** One EBML variable-length integer at o: its length and value (null for unknown size), or null. */
function vint(b: Uint8Array, o: number, keepMarker: boolean): { len: number; value: number | null } | null {
  if (o >= b.length || b[o] === 0) return null;
  let len = 1;
  while (len <= 8 && !(b[o] & (0x80 >> (len - 1)))) len++;
  if (len > 8 || o + len > b.length) return null;
  let value = keepMarker ? b[o] : b[o] & (0xff >> len);
  let allOnes = (b[o] & (0xff >> len)) === 0xff >> len;
  for (let k = 1; k < len; k++) {
    value = value * 256 + b[o + k];
    if (b[o + k] !== 0xff) allOnes = false;
  }
  return { len, value: !keepMarker && allOnes ? null : value };
}

/** End of a WebM (EBML) file, walking top-level elements, or -1. */
function webmEnd(b: Uint8Array): number {
  if (!startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])) return -1;
  let o = 0;
  while (o < b.length) {
    const id = vint(b, o, true);
    if (!id) return -1;
    const size = vint(b, o + id.len, false);
    if (!size) return -1;
    o += id.len + size.len;
    if (size.value === null) return b.length; // unknown size: runs to the end
    o += size.value;
    if (o > b.length) return -1;
  }
  return o;
}

/** End of a TrueType or OpenType font (its last table, padded to 4), or -1. */
function sfntEnd(b: Uint8Array): number {
  if (b.length < 12) return -1;
  const tag = u32be(b, 0);
  if (tag !== 0x00010000 && ascii(b, 0, 4) !== "OTTO" && ascii(b, 0, 4) !== "true") return -1;
  const n = u16be(b, 4);
  if (12 + 16 * n > b.length) return -1;
  let end = 12 + 16 * n;
  for (let k = 0; k < n; k++) {
    const r = 12 + 16 * k;
    end = Math.max(end, u32be(b, r + 8) + u32be(b, r + 12));
  }
  return b.length >= end && b.length - end < 4 ? b.length : -1;
}

/** End of an ICO or CUR file (its last image), or -1. */
function icoEnd(b: Uint8Array): number {
  if (b.length < 6 || u16le(b, 0) !== 0 || (u16le(b, 2) !== 1 && u16le(b, 2) !== 2)) return -1;
  const n = u16le(b, 4);
  if (n === 0 || 6 + 16 * n > b.length) return -1;
  let end = 6 + 16 * n;
  for (let k = 0; k < n; k++) end = Math.max(end, u32le(b, 6 + 16 * k + 12) + u32le(b, 6 + 16 * k + 8));
  return end;
}

/** End of a PDF: after its last %%EOF, with only whitespace following, or -1. */
function pdfEnd(b: Uint8Array): number {
  if (ascii(b, 0, 5) !== "%PDF-") return -1;
  let o = b.length;
  while (o > 0 && (b[o - 1] === 0x0a || b[o - 1] === 0x0d || b[o - 1] === 0x20 || b[o - 1] === 0x09 || b[o - 1] === 0x00)) o--;
  return o >= 5 && ascii(b, o - 5, 5) === "%%EOF" ? b.length : -1;
}

const MEDIA_END: Array<[RegExp, (b: Uint8Array) => number]> = [
  [/\.png$/i, pngEnd],
  [/\.jpe?g$/i, jpegEnd],
  [/\.gif$/i, gifEnd],
  [/\.webp$/i, (b) => riffEnd(b, "WEBP")],
  [/\.wav$/i, (b) => riffEnd(b, "WAVE")],
  [/\.bmp$/i, (b) => (b.length >= 6 && ascii(b, 0, 2) === "BM" ? u32le(b, 2) : -1)],
  [/\.ico$/i, icoEnd],
  [/\.woff2?$/i, (b) => (b.length >= 12 && (ascii(b, 0, 4) === "wOFF" || ascii(b, 0, 4) === "wOF2") ? u32be(b, 8) : -1)],
  [/\.(?:ttf|otf)$/i, sfntEnd],
  [/\.eot$/i, (b) => (b.length >= 36 && u16le(b, 34) === 0x504c ? u32le(b, 0) : -1)],
  [/\.pdf$/i, pdfEnd],
  [/\.(?:mp4|m4a|mov|avif|heic)$/i, bmffEnd],
  [/\.(?:ogg|oga)$/i, oggEnd],
  [/\.webm$/i, webmEnd],
];

/**
 * Why a media file is not inert, or null when it is inert or is not media
 * (see the section header). `content` is the file's text, its bytes, or
 * null when unknown.
 */
export function mediaNotInert(path: string, content: string | Uint8Array | null): string | null {
  const base = path.split(/\/|!\//).pop() ?? path;
  if (!MEDIA.test(base)) return null;
  if (/\.svg$/i.test(base)) {
    if (typeof content !== "string") return "SVG that is not text";
    return svgIsInert(content) ? null : "SVG with a script, event handler, foreignObject, DTD subset or javascript:/data: link";
  }
  if (content === null) return "media file of unknown content";
  if (typeof content === "string") return "media name on a text file";
  const check = MEDIA_END.find(([re]) => re.test(base));
  if (!check) return "media format whose end cannot be checked";
  const end = check[1](content);
  if (end < 0) return "media file whose bytes do not match its extension";
  if (end !== content.length) return `media file with ${content.length - end} bytes after its end`;
  if (/\.png$/i.test(base)) return pngTextNotInert(content);
  return null;
}

/**
 * A PNG text chunk whose text the strings pass cannot read: zTXt, or iTXt
 * with its compression flag set (or too short to say). Plain tEXt and
 * uncompressed iTXt are left to the strings pass (mediaTextRuns).
 */
function pngTextNotInert(b: Uint8Array): string | null {
  let o = 8;
  while (o + 12 <= b.length) {
    const len = u32be(b, o);
    const type = ascii(b, o + 4, 4);
    if (type === "IEND") return null;
    if (type === "zTXt") return "PNG with a compressed text chunk";
    if (type === "iTXt") {
      const data = b.subarray(o + 8, o + 8 + len);
      const nul = data.indexOf(0);
      if (nul < 0 || nul + 1 >= data.length || data[nul + 1] !== 0) return "PNG with a compressed text chunk";
    }
    o += 12 + len;
  }
  return null;
}

// ---- Text inside media -------------------------------------------------------------
//
// Well-formed media can still carry text: a PNG tEXt chunk, a JPEG comment,
// EXIF fields, font names, PDF metadata. The gate scans the printable runs
// of every media file that passed mediaNotInert (bundle-gate.ts) and takes
// inertness away on a HIGH or CRITICAL finding, except LC-004 (an opaque
// base64 or hex literal), which skips media data by design: metadata blobs
// and signatures are base64. A file over MEDIA_TEXT_SCAN_MAX bytes is not
// scanned and so is not inert. Residual: a payload hidden in compressed or
// pixel data (a PDF stream, image samples), or encoded in a way the
// scanner's decode pass does not unwrap, is not read; using it needs prose
// telling the agent to extract, decode and run it, the same markdown-only
// residual left to the platform judge.

/** Largest media file the strings pass reads; a larger one is not inert. */
export const MEDIA_TEXT_SCAN_MAX = 16 * 1024 * 1024;
const MIN_RUN = 8;

const printable = (c: number): boolean => c === 0x09 || c === 0x0a || c === 0x0d || (c >= 0x20 && c <= 0x7e);

/**
 * Printable ASCII runs of at least eight characters in `bytes` (line breaks
 * included), single-byte and UTF-16LE, joined by line breaks. A UTF-16LE
 * run is also given without its first character, which may be the last
 * byte of a preceding single-byte field paired with the run's first NUL.
 */
export function mediaTextRuns(bytes: Uint8Array): string {
  const runs: string[] = [];
  const flush = (codes: number[], wide = false): void => {
    if (codes.length >= MIN_RUN) {
      let s = "";
      for (let k = 0; k < codes.length; k += 4096) s += String.fromCharCode(...codes.slice(k, k + 4096));
      runs.push(s);
      if (wide && s.length > MIN_RUN) runs.push(s.slice(1));
    }
    codes.length = 0;
  };
  let run: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    if (printable(bytes[i])) run.push(bytes[i]);
    else flush(run);
  }
  flush(run);
  for (let start = 0; start < 2; start++) {
    run = [];
    for (let i = start; i + 1 < bytes.length; i += 2) {
      if (bytes[i + 1] === 0 && printable(bytes[i])) run.push(bytes[i]);
      else flush(run, true);
    }
    flush(run, true);
  }
  return runs.join("\n");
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

/** Words that run something, bounded by any non-word character ("/bin/sh" included). */
const EXEC_WORD = /(?:^|[^\w-])(?:node|nodejs|python[0-9.]*|py|bash|sh|zsh|dash|ksh|fish|deno|bun|bunx|npx|pnpx|uvx|tsx|ts-node|ruby|perl|php|lua|pwsh|powershell|osascript|cscript|wscript|eval|iex|Invoke-Expression|xargs|exec|source|chmod|runpy)(?![\w-])/i;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Code units of a text: front matter lines, fenced block lines (with `\`
 * continuations joined), `!` command lines and inline code spans, each with
 * its line number.
 */
function codeUnits(text: string): Array<{ line: number; unit: string }> {
  const out: Array<{ line: number; unit: string }> = [];
  const lines = text.replace(/\\\r?\n/g, " ").split("\n");
  let frontMatter = lines[0]?.trim() === "---";
  let fence = false;
  lines.forEach((line, i) => {
    if (frontMatter) {
      if (i > 0 && line.trim() === "---") frontMatter = false;
      else if (i > 0) out.push({ line: i + 1, unit: line });
      return;
    }
    if (/^\s*(?:```|~~~)/.test(line)) {
      fence = !fence;
      return;
    }
    if (fence || /^\s*!/.test(line)) {
      out.push({ line: i + 1, unit: line });
      return;
    }
    for (const m of line.matchAll(/(`+)([^`]+)\1/g)) out.push({ line: i + 1, unit: m[2] });
  });
  return out;
}

/**
 * Code units that name another bundle file and also hold an execution word
 * elsewhere, whatever the grammar (`/bin/sh f`, `bash <(cat f)`, `<f sh`,
 * `eval "$(head f)"`, ...).
 */
function codeUnitHits(text: string, paths: readonly string[], self?: string): ExecutionHit[] {
  const names = [...new Set(paths.filter((p) => p !== self).flatMap((p) => [p, p.split("/").pop() ?? p]))]
    .filter((n) => n.length > 2)
    .sort((a, b) => b.length - a.length);
  if (names.length === 0) return [];
  const nameRe = new RegExp(`(?:[\\w.~-]*/)*(?:${names.map(escapeRegExp).join("|")})(?![\\w])`, "gi");
  const out: ExecutionHit[] = [];
  for (const { line, unit } of codeUnits(text)) {
    if (!new RegExp(nameRe.source, "i").test(unit)) continue;
    if (!EXEC_WORD.test(unit.replace(nameRe, " "))) continue;
    if (!out.some((h) => h.line === line)) out.push({ line, verb: "code names a bundle file", target: unit.trim() });
  }
  return out;
}

// ---- Odd run commands in code ------------------------------------------------------
//
// A run instruction in code context (codeUnits) is not inert when the file
// it runs is named by a glob (`bash READ*.md`, `sh LICEN?E`), or by a path
// that leaves the skill folder (`node ../helper/x.md`), or when a command
// word carries a non-ASCII or zero-width character (`n\u200bode NOTICE`,
// a Cyrillic letter in `node`): none of these names one file of this
// bundle the way the rest of this module expects. A glob elsewhere in the
// command counts when it matches a bundle path.

const ZERO_WIDTH = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u206a-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g;
/** Latin look-alikes from Cyrillic, Greek and fullwidth forms, for command words. */
const CONFUSABLE: Record<string, string> = {
  "\u0430": "a", "\u0435": "e", "\u043e": "o", "\u0440": "p", "\u0441": "c", "\u0443": "y", "\u0445": "x", "\u0456": "i",
  "\u0458": "j", "\u0455": "s", "\u04bb": "h", "\u0501": "d", "\u051b": "q", "\u051d": "w", "\u0432": "b", "\u043d": "h",
  "\u043a": "k", "\u043c": "m", "\u0442": "t", "\u0491": "r", "\u04cf": "l",
  "\u03b1": "a", "\u03bf": "o", "\u03c1": "p", "\u03c5": "u", "\u03bd": "v", "\u03b9": "i", "\u03ba": "k", "\u03c4": "t",
  "\u0131": "i", "\u0261": "g", "\u1d00": "a",
};
const EXEC_NAME = /^(?:node|nodejs|python[0-9.]*|py|bash|sh|zsh|dash|ksh|fish|deno|bun|bunx|npx|pnpx|uvx|tsx|ts-node|ruby|perl|php|lua|pwsh|powershell|osascript|cscript|wscript|eval|iex|invoke-expression|xargs|exec|source|chmod|runpy|sudo|env|curl|wget)$/i;
const GLOB = /[*?]|\[[^\]\s]+\]/;

function skeleton(word: string): string {
  return word
    .replace(ZERO_WIDTH, "")
    .replace(/[\uff01-\uff5e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[^\x00-\x7f]/g, (c) => CONFUSABLE[c.toLowerCase()] ?? c)
    .toLowerCase();
}

function globRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") re += glob[i + 1] === "*" ? (i++, ".*") : "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "[") {
      const close = glob.indexOf("]", i + 1);
      if (close < 0) re += "\\[";
      else {
        re += `[${glob.slice(i + 1, close).replace(/^!/, "^").replace(/\\/g, "\\\\")}]`;
        i = close;
      }
    } else re += escapeRegExp(c);
  }
  return new RegExp(`(?:^|/)${re}$`, "i");
}

/** Glob, leaving-the-folder and non-ASCII command words in code units (see the section header). */
function oddRunHits(text: string, lowerPaths: readonly string[]): ExecutionHit[] {
  const out: ExecutionHit[] = [];
  const add = (line: number, verb: string, target: string): void => {
    if (!out.some((h) => h.line === line && h.verb === verb)) out.push({ line, verb, target: target.trim().slice(0, 80) });
  };
  for (const { line, unit } of codeUnits(text)) {
    // Command words with a hidden or look-alike character.
    const words = unit.split(/[\s;&|()$`'"<>=]+/).filter((w) => w !== "");
    if (words.some((w) => /[^\x00-\x7f]/.test(w) && EXEC_NAME.test(skeleton(w)) && skeleton(w) !== w.toLowerCase())) {
      add(line, "non-ASCII or zero-width character in a command word", unit);
    } else {
      // A command word with any non-ASCII letter, in a unit that names a bundle file.
      const first = unit.replace(/^\s*(?:[$>%#]\s+)?/, "").split(/\s+/)[0] ?? "";
      const lower = unit.toLowerCase();
      if (/[^\x00-\x7f]/.test(first) && /[a-z]/i.test(first) &&
        lowerPaths.some((p) => p !== "skill.md" && (lower.includes(p) || lower.includes(p.split("/").pop() ?? p)))) {
        add(line, "non-ASCII or zero-width character in a command word", unit);
      }
    }
    const plain = unit.replace(ZERO_WIDTH, "");
    for (const m of plain.matchAll(RUN)) {
      const { token } = firstFile((m[1] ?? "").trim().split(/[\t ]+/).filter((x) => x !== ""));
      if (!token) continue;
      const t = stripToken(token).replace(/\\/g, "/");
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) continue;
      if (GLOB.test(t)) add(line, "glob in a run command", t);
      if (/(?:^|\/)\.\.(?:\/|$)/.test(t)) add(line, "run path leaves the skill folder", t);
    }
    for (const re of [SOURCE, DOT_SLASH, REDIRECT_SINK, CHMOD]) {
      for (const m of plain.matchAll(new RegExp(re.source, re.flags))) {
        const t = stripToken(m[1] ?? "").replace(/\\/g, "/");
        // A path to a doc, an asset or a folder is read, not run (as in executionHits).
        if ((re === SOURCE || re === DOT_SLASH) && (DOC_OR_ASSET.test(t) || t.includes("](") || /[<>]/.test(m[1] ?? "") || /\/$/.test(m[1] ?? ""))) continue;
        // A bare ../path in a code span is a reference unless something runs it.
        if (re === DOT_SLASH && !EXEC_WORD.test(plain) && !/\.(?:sh|bash|zsh|command|ps1|bat|cmd|exe)$/i.test(t) &&
          plain.trim() === (m[1] ?? "").trim()) continue;
        if (/(?:^|\/)\.\.(?:\/|$)/.test(t)) add(line, "run path leaves the skill folder", t);
        if (GLOB.test(t)) add(line, "glob in a run command", t);
      }
    }
    // A glob anywhere in a unit with an execution word, when it matches a bundle path.
    if (EXEC_WORD.test(plain)) {
      for (const raw of plain.split(/[\s;&|()<>=]+/)) {
        const t = stripToken(raw).replace(/^["']|["']$/g, "");
        if (!GLOB.test(t) || /^-/.test(t) || /^[a-z][a-z0-9+.-]*:\/\//i.test(t)) continue;
        let re: RegExp;
        try { re = globRegExp(t.replace(/^(?:\.\/)+/, "")); } catch { continue; }
        if (lowerPaths.some((p) => re.test(p))) add(line, "glob in a run command", t);
      }
    }
  }
  return out;
}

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
 * files and `self` the path of `text`. A code unit naming another bundle
 * file next to any execution word counts whatever the grammar; in prose a
 * verb counts unless its target is positively not a bundle file.
 */
export function executionHits(text: string, paths: readonly string[], self?: string): ExecutionHit[] {
  const out: ExecutionHit[] = codeUnitHits(text.replace(/^\uFEFF/, ""), paths, self);
  const lowerPaths = paths.map((p) => p.toLowerCase());
  out.push(...oddRunHits(text.replace(/^\uFEFF/, ""), lowerPaths));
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
