// Inert loader-campaign fixtures (src/scanner/__fixtures__/loader-campaign)
// for install-path tests. Files are read as text or bytes only; nothing in
// them is imported or run. Stored names carry a `.fixture` suffix on path
// segments that must not be live in the repo (node_modules, CLAUDE.md, ...);
// it is stripped here, exactly as the scanner tests do.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "scanner",
  "__fixtures__",
  "loader-campaign",
);

export interface FixtureExpectation {
  fixture: string;
  verdict: "PASS" | "CONCERNS" | "FAIL";
  ruleIds: string[];
}

export const EXPECTATIONS: FixtureExpectation[] = JSON.parse(
  readFileSync(join(FIXTURES, "expectations.json"), "utf8"),
).bundles;

export const MALICIOUS = EXPECTATIONS.filter((e) => e.verdict === "FAIL").map((e) => e.fixture);
export const BENIGN = EXPECTATIONS.filter((e) => e.verdict === "PASS").map((e) => e.fixture);

function storedToLive(stored: string): string {
  return stored
    .split(sep)
    .map((segment) => segment.replace(/\.fixture$/, ""))
    .join("/");
}

/** Every file of a fixture except FIXTURE.txt, keyed by its live relative path. */
export function fixtureFiles(fixture: string): Record<string, Buffer> {
  const root = join(FIXTURES, fixture);
  const out: Record<string, Buffer> = {};
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else {
        const rel = relative(root, full);
        if (rel === "FIXTURE.txt") continue;
        out[storedToLive(rel)] = readFileSync(full);
      }
    }
  };
  walk(root);
  return out;
}

/** Text files as strings, the rest as bytes (the shape a fetched bundle has). */
export function fixtureContents(fixture: string): Record<string, string | Uint8Array> {
  const out: Record<string, string | Uint8Array> = {};
  for (const [path, bytes] of Object.entries(fixtureFiles(fixture))) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      out[path] = text.includes("\0") ? new Uint8Array(bytes) : text;
    } catch {
      out[path] = new Uint8Array(bytes);
    }
  }
  return out;
}

/** Write a fixture's files under `dest` with their live names. */
export function materializeFixture(fixture: string, dest: string): void {
  for (const [path, bytes] of Object.entries(fixtureFiles(fixture))) {
    const target = join(dest, ...path.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
}

/** A short folder-safe name for a fixture path (f04-clean-then-poisoned/v2 -> f04-v2). */
export function fixtureSlug(fixture: string): string {
  const [head, sub] = fixture.split("/");
  const id = head.split("-")[0];
  return sub ? `${id}-${sub}` : id;
}
