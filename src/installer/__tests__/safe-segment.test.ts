// 1996: names from a remote manifest become one folder name each, and the
// joined path stays inside its base folder. Checked against a temp dir.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertInside, childPath, MAX_SEGMENT_LENGTH, pathCollision, safeRepoPath, safeSegment, unsafeSegment, UnsafePathError } from "../safe-segment.js";
import { assertNoCaseCollisions } from "../../discovery/github-skill-bundle.js";
import { sanitizeInstallBundleFiles } from "../bundle-files.js";

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "vskill-1996-seg-"));
  mkdirSync(join(base, "skills"));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("safeSegment", () => {
  it.each(["kit", "frontend-design", "my_plugin.v2", "café", "prototype", "a".repeat(MAX_SEGMENT_LENGTH)])("accepts %s", (name) => {
    expect(unsafeSegment(name)).toBeNull();
  });

  it.each([
    ["../../escape"], ["a/b"], ["a\\b"], [".."], ["."], [".hidden"], [""], ["a\u0000b"], ["a\nb"],
    ["C:"], ["x."], ["x "], ["__proto__"], ["constructor"], ["Constructor"], ["a".repeat(MAX_SEGMENT_LENGTH + 1)],
  ])("refuses %j", (name) => {
    expect(unsafeSegment(name)).not.toBeNull();
    expect(() => safeSegment(name, "plugin name")).toThrow(UnsafePathError);
  });

  it("refuses a non-string", () => {
    expect(unsafeSegment(undefined)).not.toBeNull();
    expect(unsafeSegment(42)).not.toBeNull();
  });

  it("returns the NFC form", () => {
    expect(safeSegment("café", "name")).toBe("café");
  });
});

describe("childPath and assertInside", () => {
  it("joins a safe name inside the base", () => {
    expect(childPath(join(base, "skills"), "kit", "skill folder")).toBe(join(base, "skills", "kit"));
  });

  it("refuses a name that leaves the base, before anything is written", () => {
    expect(() => childPath(join(base, "skills"), "../escape", "skill folder")).toThrow(UnsafePathError);
    expect(existsSync(join(base, "escape"))).toBe(false);
    expect(() => assertInside(join(base, "skills"), join(base, "skills", "..", "escape"))).toThrow(UnsafePathError);
    expect(() => assertInside(join(base, "skills"), join(base, "skills", "kit", "x"))).not.toThrow();
  });
});

describe("safeRepoPath", () => {
  it.each([["./plugins/kit", "plugins/kit"], ["plugins/kit/", "plugins/kit"], ["./", ""]])("%s is %s", (raw, want) => {
    expect(safeRepoPath(raw)).toBe(want);
  });
  it.each([["./plugins/../x"], ["plugins/./kit"], ["plugins//kit"], ["a\\b"], [null]])("%j is refused", (raw) => {
    expect(safeRepoPath(raw)).toBeNull();
  });
});

describe("Unicode normal forms collide", () => {
  it("in GitHub bundle paths", () => {
    expect(() => assertNoCaseCollisions(["café.md", "café.md"])).toThrow();
  });
  it("in install bundle files", () => {
    expect(() => sanitizeInstallBundleFiles({ "café.md": "a", "café.md": "b" })).toThrow(/collide/);
  });
});

describe("paths one case-insensitive folder cannot hold", () => {
  it.each([
    [["notes", "Notes/a.md"]],
    [["a/B.md", "A/b.md"]],
    [["class.md", "cla\u017fs.md"]],
  ])("%j", (paths) => {
    expect(pathCollision(paths)).toHaveLength(2);
    expect(() => sanitizeInstallBundleFiles(Object.fromEntries(paths.map((x) => [`references/${x}`, "x"])))).toThrow();
  });
  it("accepts names that only share a prefix", () => {
    expect(pathCollision(["a/b.md", "a/b.md.txt", "a/bc/d.md"])).toBeNull();
  });
});

describe("Windows device names", () => {
  it.each(["CON", "prn", "Aux", "nul", "COM1", "com9", "LPT1", "lpt9", "nul.md", "CON.txt", "aux.tar.gz", "Com3.Md"])("refuses %s", (name) => {
    expect(unsafeSegment(name)).toBe("is a Windows device name");
    expect(() => sanitizeInstallBundleFiles({ [`references/${name}`]: "x" })).toThrow(/Windows device name/);
  });
  it.each(["console", "auxiliary.md", "com0", "com10", "lpt", "nullable", "my-con"])("accepts %s", (name) => {
    expect(unsafeSegment(name)).toBeNull();
  });
});
