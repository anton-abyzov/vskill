// ---------------------------------------------------------------------------
// 1996: one decoder for fetched and local text. Response.text() replaces
// invalid UTF-8 with U+FFFD and drops a leading byte order mark, so the gate
// would scan a string other than the file's bytes. Decoding strictly from
// bytes treats SKILL.md, command and agent files like every bundled file.
// ---------------------------------------------------------------------------

/**
 * `bytes` as UTF-8 text, or null when they hold a NUL byte or are not valid
 * UTF-8. Byte order marks are kept, so the text round-trips byte for byte.
 */
export function decodeStrictUtf8(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** A fetched or local text file that is not strict UTF-8 (decodeStrictUtf8). */
export class NotTextError extends Error {
  constructor(url: string) {
    super(`Refusing ${url || "a fetched file"}: it is not valid UTF-8 text.`);
    this.name = "NotTextError";
  }
}

/** `bytes` decoded by decodeStrictUtf8; throws NotTextError naming `what` otherwise. */
export function strictText(bytes: Uint8Array, what: string): string {
  const text = decodeStrictUtf8(bytes);
  if (text === null) throw new NotTextError(what);
  return text;
}

/**
 * The body of a fetched text file (SKILL.md, a command or agent file),
 * decoded from its bytes by decodeStrictUtf8. Throws NotTextError otherwise.
 */
export async function responseText(res: Response): Promise<string> {
  return strictText(new Uint8Array(await res.arrayBuffer()), res.url);
}
