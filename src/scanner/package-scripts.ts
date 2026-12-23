// ---------------------------------------------------------------------------
// package.json scripts: the names are labels (`test:keychain`, `clean`), the
// bodies are what runs. maskPackageScriptNames blanks each script name with
// spaces, keeping every line and column, so the rules read the bodies and
// the rest of the file as they stand. Keep this module free of Node APIs.
// ---------------------------------------------------------------------------

interface Frame {
  kind: "object" | "array";
  /** In an object: the next string is a key. */
  expectKey: boolean;
  /** This object is a top-level "scripts" value. */
  scripts: boolean;
  /** The last key read in this object. */
  lastKey: string | null;
}

/**
 * The text with each key of the top-level "scripts" object replaced by
 * spaces of the same length. Text that is not a JSON object, or has no
 * scripts object, comes back unchanged.
 */
export function maskPackageScriptNames(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return text;
  const scripts = (parsed as Record<string, unknown>).scripts;
  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return text;

  const out = text.split("");
  const stack: Frame[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const top = stack[stack.length - 1];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const isKey = top?.kind === "object" && top.expectKey;
      if (isKey) {
        top.lastKey = JSON.parse(text.slice(i, j + 1)) as string;
        top.expectKey = false;
        if (top.scripts) for (let k = i + 1; k < j; k++) if (out[k] !== "\n") out[k] = " ";
      }
      i = j;
      continue;
    }
    if (ch === "{" || ch === "[") {
      const parent = top;
      const scriptsValue = ch === "{" && stack.length === 1 && parent?.kind === "object" && parent.lastKey === "scripts";
      stack.push({ kind: ch === "{" ? "object" : "array", expectKey: ch === "{", scripts: scriptsValue, lastKey: null });
      continue;
    }
    if (ch === "}" || ch === "]") {
      stack.pop();
      continue;
    }
    if (ch === "," && top?.kind === "object") top.expectKey = true;
  }
  return out.join("");
}
