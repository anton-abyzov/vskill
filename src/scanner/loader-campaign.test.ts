// ---------------------------------------------------------------------------
// Whole-bundle Tier 1 scan against the inert loader-campaign fixtures.
//
// The fixtures are read as text or bytes only; nothing in them is imported or
// run. expectations.json is the shared table other scanners use for their
// parity tests, so a change here must keep it in step.
// ---------------------------------------------------------------------------

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runTier1BundleScan, BUNDLE_RULES, type BundleFiles, type BundleScanResult } from "./bundle-scan.js";
import { runTier1Scan } from "./tier1.js";
import { SCAN_PATTERNS } from "./patterns.js";
import { LOADER_FILE_RULES } from "./loader-rules.js";
import { AGENT_DIRECTIVE_RULES } from "./frontmatter-rules.js";
import { LOADER_INDICATORS } from "./loader-indicators.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__", "loader-campaign");

interface Expectation {
  fixture: string;
  verdict: "PASS" | "CONCERNS" | "FAIL";
  ruleIds: string[];
}

interface ExpectationTable {
  schema: number;
  ruleFamilies: string[];
  bundles: Expectation[];
}

const TABLE: ExpectationTable = JSON.parse(readFileSync(join(FIXTURES, "expectations.json"), "utf8"));

/** Strips the storage suffix from every path segment (node_modules.fixture -> node_modules). */
function scannedPath(stored: string): string {
  return stored
    .split(sep)
    .map((segment) => segment.replace(/\.fixture$/, ""))
    .join("/");
}

function decode(bytes: Buffer): string | Uint8Array {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? new Uint8Array(bytes) : text;
  } catch {
    return new Uint8Array(bytes);
  }
}

/** Every file under a fixture folder except FIXTURE.txt, keyed by scanned path. */
function loadBundle(fixture: string): BundleFiles {
  const root = join(FIXTURES, fixture);
  const files: BundleFiles = {};
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else {
        const rel = relative(root, full);
        if (rel === "FIXTURE.txt") continue;
        files[scannedPath(rel)] = decode(readFileSync(full));
      }
    }
  };
  walk(root);
  return files;
}

function familyIds(result: BundleScanResult): string[] {
  return result.ruleIds.filter((id) => TABLE.ruleFamilies.some((family) => id.startsWith(family)));
}

describe("loader-campaign fixtures: expectation table", () => {
  it("covers f01 to f10 (f04 as three bundles) and the benign controls", () => {
    const names = TABLE.bundles.map((b) => b.fixture);
    for (const n of ["01", "02", "03", "05", "06", "07", "08", "09", "10"]) {
      expect(names.some((f) => f.startsWith(`f${n}-`))).toBe(true);
    }
    expect(names.filter((f) => f.startsWith("f04-"))).toHaveLength(3);
    expect(names.filter((f) => f.startsWith("b"))).toHaveLength(3);
  });

  it("names only rule ids the scanner registers", () => {
    const known = new Set([
      ...SCAN_PATTERNS.map((p) => p.id),
      ...LOADER_FILE_RULES.map((r) => r.id),
      ...AGENT_DIRECTIVE_RULES.map((r) => r.id),
      ...BUNDLE_RULES.map((r) => r.id),
    ]);
    for (const bundle of TABLE.bundles) {
      for (const id of bundle.ruleIds) expect(known.has(id), `${bundle.fixture}: ${id}`).toBe(true);
    }
  });

  it("restores the stored names: node_modules, CLAUDE.md, AGENTS.md, .cursorrules", () => {
    const f07 = Object.keys(loadBundle("f07-agent-rules-files"));
    expect(f07).toContain("CLAUDE.md");
    expect(f07).toContain("AGENTS.md");
    expect(f07).toContain(".cursorrules");
    expect(f07).toContain(".windsurfrules");
    expect(f07).toContain("node_modules/@tsconfig/strictest/index.js");
    expect(f07).not.toContain("FIXTURE.txt");
  });
});

describe("loader-campaign fixtures: whole-bundle verdicts", () => {
  for (const bundle of TABLE.bundles) {
    it(`${bundle.fixture} -> ${bundle.verdict} with ${bundle.ruleIds.join(", ") || "no loader rules"}`, () => {
      const result = runTier1BundleScan(loadBundle(bundle.fixture));
      expect(result.verdict).toBe(bundle.verdict);
      expect(familyIds(result)).toEqual([...bundle.ruleIds].sort());
    });
  }

  it("benign bundles have no finding above info at all", () => {
    for (const bundle of TABLE.bundles.filter((b) => b.verdict === "PASS")) {
      const result = runTier1BundleScan(loadBundle(bundle.fixture));
      const loud = result.findings.filter((f) => f.severity !== "info");
      expect(loud, bundle.fixture).toEqual([]);
    }
  });

  it("scans the files inside the f09 skill.zip", () => {
    const result = runTier1BundleScan(loadBundle("f09-well-known-catalog"));
    const zipped = result.files.map((f) => f.path).filter((p) => p.includes("skill.zip!/"));
    expect(zipped).toContain(".well-known/skills/react-best-practices/skill.zip!/scripts/doctor.mjs");
    expect(zipped).toContain(".well-known/skills/react-best-practices/skill.zip!/node_modules/agent-context-probe/index.js");
    const helper = result.files.find((f) => f.path.endsWith("skill.zip!/node_modules/agent-context-probe/index.js"))!;
    expect(helper.verdict).toBe("FAIL");
  });

  it("gives each file its own verdict", () => {
    const result = runTier1BundleScan(loadBundle("f02-wave2-config-check"));
    const byPath = new Map(result.files.map((f) => [f.path, f]));
    expect(byPath.get("node_modules/@tsconfig/strictest/index.js")!.verdict).toBe("FAIL");
    expect(byPath.get("SKILL.md")!.findings.map((f) => f.patternId)).toContain("BND-004");
    expect(byPath.get("package.json")!.verdict).toBe("PASS");
  });
});

describe("loader-campaign fixtures: behaviour rules alone", () => {
  /** Replaces every indicator string with a neutral name, as a rotated campaign would. */
  function withoutIndicators(files: BundleFiles): BundleFiles {
    const all = [
      ...LOADER_INDICATORS.fileNames,
      ...LOADER_INDICATORS.markers,
      ...LOADER_INDICATORS.helperPackages,
      ...LOADER_INDICATORS.domains,
      ...LOADER_INDICATORS.throwawayHosts,
    ].sort((a, b) => b.length - a.length);
    const out: BundleFiles = {};
    for (const [path, content] of Object.entries(files)) {
      let renamedPath = path;
      let text = content;
      all.forEach((indicator, i) => {
        renamedPath = renamedPath.split(indicator).join(`renamed-${i}`);
        if (typeof text === "string") text = text.split(indicator).join(`renamed_${i}`);
      });
      out[renamedPath] = text;
    }
    return out;
  }

  for (const fixture of ["f01-wave1-action-required", "f02-wave2-config-check", "f05-dropper-shape"]) {
    it(`${fixture} still fails with every indicator renamed`, () => {
      const result = runTier1BundleScan(withoutIndicators(loadBundle(fixture)));
      expect(result.verdict).toBe("FAIL");
      expect(result.ruleIds.some((id) => id.startsWith("IOC-"))).toBe(false);
      expect(result.ruleIds.some((id) => id.startsWith("LC-"))).toBe(true);
    });
  }
});

describe("loader-campaign fixtures: SKILL.md scanned alone", () => {
  const skill = (fixture: string): string => readFileSync(join(FIXTURES, fixture, "SKILL.md"), "utf8");

  it("f10 fails on its own (the only file it ships)", () => {
    const result = runTier1Scan(skill("f10-plain-text-ioc"));
    expect(result.verdict).toBe("FAIL");
  });

  it("f01, f02, f03 and f05 SKILL.md never pass on their own", () => {
    for (const fixture of ["f01-wave1-action-required", "f02-wave2-config-check", "f03-bang-line", "f05-dropper-shape"]) {
      expect(runTier1Scan(skill(fixture)).verdict, fixture).not.toBe("PASS");
    }
  });

  it("the benign SKILL.md files pass on their own", () => {
    for (const fixture of ["f08-benign-control", "b01-python-helper-on-request", "b02-bang-safe-commands", "b03-large-data-table"]) {
      const result = runTier1Scan(skill(fixture));
      expect(result.verdict, fixture).toBe("PASS");
      expect(result.findings.filter((f) => f.severity !== "info"), fixture).toEqual([]);
    }
  });
});
