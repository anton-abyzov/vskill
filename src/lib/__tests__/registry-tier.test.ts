// The lock tier: VERIFIED only on a Git tree match with an approved bundle.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decideRegistryTier, decideRegistryTierForSkills, matchRegistryVersion, tierNote } from "../registry-tier.js";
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

describe("the tier needs what the install gate settled", () => {
  const lookup = { ok: true as const, versions: [v("1.0.0", TREE_A)] };
  const known = { treeHash: TREE_A, lookup };

  it("is VERIFIED only when the gate approved the folder", async () => {
    expect((await decideRegistryTier("o/r/x", SKILL, { ...known, approved: true })).tier).toBe("VERIFIED");
    for (const approved of [false, undefined]) {
      const d = await decideRegistryTier("o/r/x", SKILL, { ...known, approved });
      expect(d).toMatchObject({ tier: "UNSCANNED", reason: "not_settled", matchedVersion: "1.0.0" });
      expect(tierNote("x", d)).toContain("recorded as UNSCANNED");
    }
  });

  it("an approval of the gate does not make another tree VERIFIED", async () => {
    expect((await decideRegistryTier("o/r/x", SKILL, { lookup, treeHash: TREE_B, approved: true })).tier).toBe("UNSCANNED");
    expect((await decideRegistryTier("o/r/x", SKILL, { lookup: { ok: false }, treeHash: TREE_A, approved: true })).tier).toBe("UNSCANNED");
  });

  it("one skill that was not approved keeps the plugin from VERIFIED", async () => {
    const skill = (name: string, approved: boolean) => ({ name, content: SKILL, ...known, approved });
    expect((await decideRegistryTierForSkills("o/r", [skill("a", true), skill("b", true)])).tier).toBe("VERIFIED");
    expect((await decideRegistryTierForSkills("o/r", [skill("a", true), skill("b", false)])).tier).toBe("UNSCANNED");
  });
});
