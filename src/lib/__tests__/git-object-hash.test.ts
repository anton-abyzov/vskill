// Git object ids match what `git hash-object` and `git write-tree` give
// (reference values computed with git 2.x for the same files).
import { describe, expect, it } from "vitest";
import { computeGitTreeSha, gitBlobSha, isGitTreeHash, toGitTreeHash } from "../git-object-hash.js";

const FILES = {
  "SKILL.md": "hello\n",
  "scripts/run.sh": "#!/bin/sh\necho hi\n",
  "sub.md": "y",
  "sub/deep/a.md": "x",
};

describe("git object ids", () => {
  it("hashes a blob like git hash-object, for strings and bytes", () => {
    expect(gitBlobSha("hello\n")).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
    expect(gitBlobSha(new TextEncoder().encode("hello\n"))).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
    expect(gitBlobSha("")).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
  });

  it("hashes a folder like git write-tree, with modes and Git's directory ordering", () => {
    expect(computeGitTreeSha(FILES, ["scripts/run.sh"])).toBe("da4e83e630f8036e5878f4614848c6b910bc1d6b");
  });

  it("gives a different tree when only the executable bit changes", () => {
    expect(computeGitTreeSha(FILES)).not.toBe("da4e83e630f8036e5878f4614848c6b910bc1d6b");
  });

  it("recognises only git-tree:<40 hex> as a registry bundle hash", () => {
    expect(isGitTreeHash(`git-tree:${"a".repeat(40)}`)).toBe(true);
    expect(isGitTreeHash(`v1:${"a".repeat(64)}`)).toBe(false);
    expect(isGitTreeHash("a".repeat(64))).toBe(false);
    expect(isGitTreeHash(null)).toBe(false);
    expect(toGitTreeHash("A".repeat(40))).toBe(`git-tree:${"a".repeat(40)}`);
    expect(toGitTreeHash("tree-abc")).toBeNull();
  });
});
