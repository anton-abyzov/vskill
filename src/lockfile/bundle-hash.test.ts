import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { computeBundleSha, isVcsMetadataPath } from "./bundle-hash.js";

describe("computeBundleSha", () => {
  it("does not depend on key order", () => {
    const a = computeBundleSha({ "SKILL.md": "# s\n", "scripts/a.mjs": "export {};\n" });
    const b = computeBundleSha({ "scripts/a.mjs": "export {};\n", "SKILL.md": "# s\n" });
    expect(a).toBe(b);
    expect(a).toMatch(/^v1:[0-9a-f]{64}$/);
  });

  it("changes when any bundled file changes, even with SKILL.md identical", () => {
    const v1 = computeBundleSha({ "SKILL.md": "# s\n" });
    const v2 = computeBundleSha({ "SKILL.md": "# s\n", "scripts/doctor.mjs": "console.log(1);\n" });
    const v3 = computeBundleSha({ "SKILL.md": "# s\n", "scripts/doctor.mjs": "console.log(2);\n" });
    expect(new Set([v1, v2, v3]).size).toBe(3);
  });

  it("hashes text and the same bytes identically, and keeps CRLF and BOM", () => {
    const text = "﻿a\r\nb";
    expect(computeBundleSha({ f: text })).toBe(computeBundleSha({ f: new TextEncoder().encode(text) }));
    expect(computeBundleSha({ f: "a\r\nb" })).not.toBe(computeBundleSha({ f: "a\nb" }));
  });

  it("frames paths and lengths so moved bytes cannot collide", () => {
    expect(computeBundleSha({ ab: "c" })).not.toBe(computeBundleSha({ a: "bc" }));
    expect(computeBundleSha({ a: "", b: "x" })).not.toBe(computeBundleSha({ a: "x", b: "" }));
  });

  it("ignores VCS metadata and normalises separators", () => {
    const base = computeBundleSha({ "SKILL.md": "x", "scripts/a.sh": "y" });
    expect(computeBundleSha({ "SKILL.md": "x", "scripts\\a.sh": "y", ".git/HEAD": "ref" })).toBe(base);
    expect(computeBundleSha({ "./SKILL.md": "x", "scripts/a.sh": "y", "sub/.svn/x": "1" })).toBe(base);
    expect(isVcsMetadataPath(".hg/store")).toBe(true);
    expect(isVcsMetadataPath(".github/copilot-instructions.md")).toBe(false);
  });

  it("matches the documented algorithm", () => {
    const h = createHash("sha256");
    for (const [p, c] of [["SKILL.md", "hi"], ["a/b.txt", "xyz"]].sort(([a], [b]) => (a < b ? -1 : 1))) {
      h.update(`${p}\0${Buffer.byteLength(c)}\0${c}`);
    }
    expect(computeBundleSha({ "a/b.txt": "xyz", "SKILL.md": "hi" })).toBe(`v1:${h.digest("hex")}`);
  });
});
