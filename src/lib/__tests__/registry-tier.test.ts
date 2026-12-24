// The lock tier: VERIFIED only on a Git tree match with an approved bundle.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { matchRegistryVersion, tierNote } from "../registry-tier.js";
import type { RegistryVersion } from "../registry-version.js";

const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const SKILL = "---\nname: x\ndescription: d\n---\n# X\n";
const TREE_A = `git-tree:${"a".repeat(40)}`;
const TREE_B = `git-tree:${"b".repeat(40)}`;

const v = (version: string, bundleHash: string | null, content = SKILL): RegistryVersion => ({
  version,
  gitSha: "1".repeat(40),
  contentHash: sha(content),
  bundleHash,
  certTier: "VERIFIED",
  createdAt: "",
});

describe("matchRegistryVersion", () => {
  it("is VERIFIED when the installed tree equals a version's bundle hash", () => {
    const d = matchRegistryVersion([v("2.0.0", TREE_B), v("1.0.0", TREE_A)], SKILL, { treeHash: TREE_A });
    expect(d).toMatchObject({ tier: "VERIFIED", matchedVersion: "1.0.0", latestVersion: "2.0.0" });
  });

  it("is not VERIFIED on a SKILL.md match when the version has no bundle hash", () => {
    const d = matchRegistryVersion([v("1.0.0", null)], SKILL, { treeHash: TREE_A });
    expect(d).toMatchObject({ tier: "UNSCANNED", reason: "bundle_unverified", bundleCheck: "no_registry_hash" });
    expect(tierNote("x", d)).toContain("that version has no bundle hash");
  });

  it("is not VERIFIED on a SKILL.md-only skill without a bundle hash either", () => {
    expect(matchRegistryVersion([v("1.0.0", null)], SKILL).tier).toBe("UNSCANNED");
  });

  it("says the folder could not be compared when the install has no tree hash", () => {
    const d = matchRegistryVersion([v("1.0.0", TREE_A)], SKILL, {});
    expect(d).toMatchObject({ tier: "UNSCANNED", reason: "bundle_unverified", bundleCheck: "not_checked" });
  });

  it("reports a different tree as bundle_differs", () => {
    expect(matchRegistryVersion([v("1.0.0", TREE_A)], SKILL, { treeHash: TREE_B }).reason).toBe("bundle_differs");
  });

  it("never compares a v1 lockfile hash with a git-tree value", () => {
    const v1 = `v1:${"a".repeat(64)}`;
    expect(matchRegistryVersion([v("1.0.0", v1)], SKILL, { treeHash: v1 }).tier).toBe("UNSCANNED");
    expect(matchRegistryVersion([v("1.0.0", TREE_A)], SKILL, { treeHash: `v1:${"a".repeat(40)}` }).tier).toBe("UNSCANNED");
  });

  it("is content_differs when neither the tree nor SKILL.md match", () => {
    expect(matchRegistryVersion([v("1.0.0", TREE_A)], "# other", { treeHash: TREE_B }).reason).toBe("content_differs");
  });
});
