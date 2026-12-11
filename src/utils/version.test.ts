import { describe, it, expect } from "vitest";
import { load } from "js-yaml";
import {
  extractFrontmatterVersion,
  setFrontmatterVersion,
  readFrontmatterVersion,
  bumpPatch,
  resolveVersion,
  resolveLockVersion,
  withVersionDeclared,
} from "./version.js";

// ---------------------------------------------------------------------------
// extractFrontmatterVersion
// ---------------------------------------------------------------------------
describe("extractFrontmatterVersion", () => {
  it("reads single-quoted metadata versions, including after an invalid legacy version", () => {
    const content = "---\nversion: unknown\nmetadata:\n  version: '2.3.4' # release\n---\nBody";
    expect(extractFrontmatterVersion(content)).toBe("2.3.4");
    expect(readFrontmatterVersion(content)).toBe("unknown");
  });

  it("does not mistake a different mapping or deeper child for metadata.version", () => {
    expect(extractFrontmatterVersion("---\nmetadata:\n  author: example\nruntime:\n  version: 9.0.0\n---")).toBeUndefined();
    expect(extractFrontmatterVersion("---\nmetadata:\n  details:\n    version: 9.0.0\n---")).toBeUndefined();
  });
  it("returns version from YAML frontmatter", () => {
    const content = [
      "---",
      "name: my-skill",
      "version: 2.1.0",
      "---",
      "# My Skill",
    ].join("\n");

    expect(extractFrontmatterVersion(content)).toBe("2.1.0");
  });

  it("returns undefined when no version field exists", () => {
    const content = [
      "---",
      "name: my-skill",
      "---",
      "# My Skill",
    ].join("\n");

    expect(extractFrontmatterVersion(content)).toBeUndefined();
  });

  it("returns undefined for invalid semver value", () => {
    const content = [
      "---",
      "version: not-semver",
      "---",
      "# My Skill",
    ].join("\n");

    expect(extractFrontmatterVersion(content)).toBeUndefined();
  });

  it("handles quoted version strings", () => {
    const content = [
      "---",
      'version: "3.0.0"',
      "---",
      "# My Skill",
    ].join("\n");

    expect(extractFrontmatterVersion(content)).toBe("3.0.0");
  });
});

describe("portable version writes", () => {
  const yaml = (content: string) => load(content.split("---")[1]);

  it.each([
    '"metadata":\n  author: Acme\n  version: "1.0.0"',
    "'metadata':\n  author: Acme\n  version: '1.0.0'",
    'metadata:\n  author: Acme\n  "version": "1.0.0"',
    "metadata:\n  author: Acme\n  'version': '1.0.0'",
    '"version": "1.0.0"\nmetadata:\n  author: Acme',
    "'version': '1.0.0'\nmetadata:\n  author: Acme",
    '"meta\\u0064ata":\n  version: "1.0.0"\n  author: Acme',
  ])("refuses quoted keys without corrupting valid YAML: %s", (fields) => {
    const original = `---\nname: example\n${fields}\n---\nBody`;
    const parsed = yaml(original);
    let persisted = original;
    expect(() => { persisted = setFrontmatterVersion(original, "1.0.1"); }).toThrow("quoted keys");
    expect(persisted).toBe(original);
    expect(yaml(persisted)).toEqual(parsed);
  });

  it.each(["|", "|-", "|+", ">", ">-", ">+", "|2-", ">-2"])(
    "refuses multiline version scalar %s without discarding its continuation",
    (indicator) => {
      for (const scope of ["root", "metadata"]) {
        const fields = scope === "root"
          ? `version: ${indicator}\n  1.0.0\nmetadata:\n  author: Acme`
          : `metadata:\n  version: ${indicator}\n    1.0.0\n  author: Acme`;
        const original = `---\nname: example\n${fields}\n---\nBody`;
        const parsed = yaml(original);
        let persisted = original;
        expect(() => { persisted = setFrontmatterVersion(original, "1.0.1"); }).toThrow("multiline version");
        expect(persisted).toBe(original);
        expect(yaml(persisted)).toEqual(parsed);
      }
    },
  );

  it("refuses a multiline quoted scalar without leaving its continuation behind", () => {
    const original = '---\nmetadata:\n  version: "1.0.0\n    "\n  author: Acme\n---\nBody';
    expect(yaml(original)).toEqual({ metadata: { version: "1.0.0 ", author: "Acme" } });
    expect(() => setFrontmatterVersion(original, "1.0.1")).toThrow("multiline version");
  });

  it("updates metadata without disturbing adjacent fields, multiline values, or CRLF", () => {
    const content = "---\r\nname: example\r\nmetadata:\r\n  author: example\r\n  version: '1.0.0'\r\n  note: |\r\n    Keep $& and $` literal.\r\nlicense: MIT\r\n---\r\nBody $&";
    const updated = setFrontmatterVersion(content, "1.0.1");
    expect(updated).toBe(content.replace("  version: '1.0.0'", '  version: "1.0.1"'));
    expect(extractFrontmatterVersion(updated)).toBe("1.0.1");
    expect(setFrontmatterVersion(updated, "1.0.1")).toBe(updated);
  });

  it("inserts into an existing metadata mapping without replacing its other fields", () => {
    const content = "---\nname: example\nmetadata:\n  author: example\nlicense: MIT\n---\nBody";
    expect(setFrontmatterVersion(content, "1.0.0")).toBe(content.replace("metadata:\n", 'metadata:\n  version: "1.0.0"\n'));
  });

  it("refuses to create duplicate metadata when given an unsupported inline mapping", () => {
    expect(() => setFrontmatterVersion("---\nmetadata: {author: example}\n---\nBody", "1.0.0"))
      .toThrow("metadata must use a block mapping");
  });
});

// ---------------------------------------------------------------------------
// bumpPatch
// ---------------------------------------------------------------------------
describe("bumpPatch", () => {
  it("increments patch version from 1.0.0 to 1.0.1", () => {
    expect(bumpPatch("1.0.0")).toBe("1.0.1");
  });

  it("increments patch version from 1.2.5 to 1.2.6", () => {
    expect(bumpPatch("1.2.5")).toBe("1.2.6");
  });

  it("returns 1.0.1 for non-semver input", () => {
    expect(bumpPatch("invalid")).toBe("1.0.1");
  });
});

// ---------------------------------------------------------------------------
// resolveVersion
// ---------------------------------------------------------------------------
describe("resolveVersion", () => {
  it("uses serverVersion when provided (highest priority)", () => {
    const result = resolveVersion({
      serverVersion: "5.0.0",
      frontmatterVersion: "3.0.0",
      currentVersion: "1.0.0",
      hashChanged: true,
      isFirstInstall: false,
    });

    expect(result).toBe("5.0.0");
  });

  it("uses frontmatter version when no server version", () => {
    const result = resolveVersion({
      frontmatterVersion: "3.0.0",
      currentVersion: "1.0.0",
      hashChanged: true,
      isFirstInstall: false,
    });

    expect(result).toBe("3.0.0");
  });

  it("auto-patches when hash changed and no explicit version", () => {
    const result = resolveVersion({
      currentVersion: "1.0.0",
      hashChanged: true,
      isFirstInstall: false,
    });

    expect(result).toBe("1.0.1");
  });

  it("keeps current version when hash unchanged", () => {
    const result = resolveVersion({
      currentVersion: "1.0.0",
      hashChanged: false,
      isFirstInstall: false,
    });

    expect(result).toBe("1.0.0");
  });

  it("defaults to 1.0.0 on first install with no versions", () => {
    const result = resolveVersion({
      hashChanged: false,
      isFirstInstall: true,
    });

    expect(result).toBe("1.0.0");
  });
});

// ---------------------------------------------------------------------------
// 1792: resolveLockVersion / withVersionDeclared
// ---------------------------------------------------------------------------
describe("resolveLockVersion", () => {
  const withVersion = "---\nname: s\nmetadata:\n  version: 2.1.0\n---\n# S\n";
  const without = "---\nname: s\n---\n# S\n";

  it("uses the pinned version first", () => {
    expect(resolveLockVersion(withVersion, "3.0.0")).toEqual({ version: "3.0.0", declared: true });
  });

  it("uses the frontmatter version when nothing is pinned", () => {
    expect(resolveLockVersion(withVersion)).toEqual({ version: "2.1.0", declared: true });
    expect(resolveLockVersion(withVersion, "")).toEqual({ version: "2.1.0", declared: true });
    expect(resolveLockVersion(withVersion, null)).toEqual({ version: "2.1.0", declared: true });
  });

  it("falls back to the 1.0.0 placeholder as not declared", () => {
    expect(resolveLockVersion(without)).toEqual({ version: "1.0.0", declared: false });
    expect(resolveLockVersion("# no frontmatter")).toEqual({ version: "1.0.0", declared: false });
  });

  it("treats a non-semver frontmatter version as not declared, like before", () => {
    expect(resolveLockVersion("---\nversion: latest\n---\n")).toEqual({ version: "1.0.0", declared: false });
  });
});

describe("withVersionDeclared", () => {
  it("marks an entry as not declared", () => {
    expect(withVersionDeclared({ version: "1.0.0" }, false)).toEqual({ version: "1.0.0", versionDeclared: false });
  });

  it("returns a declared entry without the field unchanged", () => {
    const entry = { version: "2.0.0" };
    expect(withVersionDeclared(entry, true)).toBe(entry);
  });

  it("clears an earlier mark once declared", () => {
    const out = withVersionDeclared({ version: "2.0.0", versionDeclared: false }, true);
    expect(out).toEqual({ version: "2.0.0" });
    expect(out).not.toHaveProperty("versionDeclared");
  });
});
