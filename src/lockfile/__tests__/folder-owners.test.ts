import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimant, earlierFiles, folderOwners, foreignOwner, releasedNote, releaseOwners } from "../folder-owners.js";
import type { SkillLockEntry } from "../types.js";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "vskill-owners-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const entry = (extra: Partial<SkillLockEntry>): SkillLockEntry => ({
  version: "1.0.0", sha: "a", tier: "VERIFIED", installedAt: "2026-01-01T00:00:00.000Z", source: "github:o/r", ...extra,
});
const claude = () => join(root, ".claude", "skills");
const shared = () => join(root, ".agents", "skills");
const at = () => ({ bases: () => [claude()], baseOf: (id: string) => (id === "claude-code" ? claude() : id === "cursor" ? shared() : null), shared: shared() });
const folder = (name: string) => mkdirSync(join(claude(), name), { recursive: true });

describe("folderOwners", () => {
  const plugin = entry({ source: "marketplace:o/r#tools", skills: ["kit"], files: ["kit/SKILL.md", "kit/a.md"] });

  it("finds a plugin's skill folder, whatever the letter case, and not the entry itself", () => {
    folder("kit");
    expect(folderOwners({ tools: plugin }, "Kit", [{ name: "Kit" }], at()).map((o) => o.key)).toEqual(["tools"]);
    expect(folderOwners({ tools: plugin }, "tools", [{ name: "kit" }], at())).toEqual([]);
  });

  it("reads the folders of an entry without a skills list from its files", () => {
    folder("kit");
    expect(folderOwners({ tools: { ...plugin, skills: undefined } }, "kit", [{ name: "kit" }], at())).toHaveLength(1);
  });

  it("a folder that is not there, or an agent installed elsewhere, owns nothing", () => {
    expect(folderOwners({ tools: plugin }, "kit", [{ name: "kit" }], at())).toEqual([]);
    folder("kit");
    expect(folderOwners({ tools: { ...plugin, agents: ["cursor"] } }, "kit", [{ name: "kit" }], at())).toEqual([]);
    expect(folderOwners({ tools: { ...plugin, agents: ["unknown"] } }, "kit", [{ name: "kit" }], at())).toHaveLength(1);
  });

  it("one repository written in two ways is one source; another repository, a prefix included, is not", () => {
    folder("kit");
    const owners = folderOwners({ tools: plugin }, "kit", [{ name: "kit" }], at());
    expect(foreignOwner(owners, "github:O/R")).toBeNull();
    expect(foreignOwner(owners, "github:o/r-2")?.key).toBe("tools");
    expect(foreignOwner(owners, "local:/x")?.key).toBe("tools");
  });
});

describe("an entry that does not say what it owns", () => {
  const older = entry({ source: "marketplace:o/r#tools" });

  it("refuses nobody, and loses VERIFIED for any existing folder written", () => {
    const skills: Record<string, SkillLockEntry> = { tools: older };
    expect(folderOwners(skills, "kit", [{ name: "kit" }], at())).toEqual([]);
    folder("kit");
    const owners = folderOwners(skills, "kit", [{ name: "kit", approved: true }], at());
    expect(owners).toMatchObject([{ key: "tools", unsure: true }]);
    expect(foreignOwner(owners, "github:x/y")).toBeNull();
    const released = releaseOwners(skills, owners);
    expect(skills.tools.tier).toBe("UNSCANNED");
    expect(releasedNote("kit", released, owners)).toContain("does not say which skill folders tools installed");
    expect(claimant(skills, "kit", "kit", [claude()])).toBeNull();
  });

  it("owns the folder named like it", () => {
    folder("tools");
    const owners = folderOwners({ tools: older }, "x", [{ name: "tools" }], at());
    expect(owners).toHaveLength(1);
    expect(foreignOwner(owners, "github:x/y")?.key).toBe("tools");
  });
});

describe("releaseOwners and earlierFiles", () => {
  it("keeps VERIFIED for approved or equal content only", () => {
    folder("kit");
    const run = (written: { bundleSha?: string; approved?: boolean }) => {
      const skills = { kit: entry({ bundleSha: "same" }) };
      releaseOwners(skills, folderOwners(skills, "tools", [{ name: "kit", files: ["x.md"], ...written }], at()));
      return skills.kit;
    };
    expect(run({ approved: true }).tier).toBe("VERIFIED");
    expect(run({ bundleSha: "same" }).tier).toBe("VERIFIED");
    expect(run({ bundleSha: "other" })).toMatchObject({ tier: "UNSCANNED", stale: { agents: ["*"], files: ["x.md"] } });
  });

  it("takes files recorded in that folder only", () => {
    folder("kit");
    const skills = { tools: entry({ files: ["SKILL.md", "old.md"] }), kit: entry({ files: ["SKILL.md", "ref.md"] }) };
    const owners = folderOwners(skills, "tools", [{ name: "kit" }], at());
    // `tools` was a single skill before: its files are not in the folder of `kit`.
    expect(earlierFiles(skills, "tools", "kit", owners)).toEqual(["SKILL.md", "ref.md"]);
    expect(earlierFiles(skills, "tools", "tools", [])).toEqual(["SKILL.md", "old.md"]);
  });
});
