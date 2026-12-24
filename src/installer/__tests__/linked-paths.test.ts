// 1996: the shared helpers that write or delete never follow a link out of
// the folder they were given. Links and files are inert temp fixtures.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { LinkedProject, SKILL_MD, snapshot } from "../../commands/__tests__/helpers/linked-project.js";
import { installSkillToMultipleAgents } from "../multi-install.js";
import { ensureSkillMdNaming, migrateStaleSkillFiles } from "../migrate.js";
import { writeFileInside } from "../real-dirs.js";
import { safeAppendYamlList } from "../yaml-safe-mutate.js";
import { readLockfile, writeLockfile } from "../../lockfile/lockfile.js";
import { addAuthoredSkill } from "../../lockfile/authored.js";
import { resolveScopePath, transfer } from "../../studio/lib/scope-transfer.js";
import { writeProvenance } from "../../studio/lib/provenance.js";
import { registerRevertRoute } from "../../studio/routes/revert.js";
import { UnsafePathError } from "../safe-segment.js";
import { NotTextError } from "../../shared/strict-text.js";

let p: LinkedProject;
let before: string[];
beforeEach(() => {
  p = new LinkedProject();
  before = snapshot(p.outside);
});
afterEach(() => {
  expect(snapshot(p.outside)).toEqual(before);
  p.dispose();
});

it("writeFileInside refuses a file outside its root", () => {
  expect(() => writeFileInside(p.project, join(p.project, "..", "x.md"), "x")).toThrow(UnsafePathError);
});

describe("Aider's project config", () => {
  const skill = { name: "kit", description: "Notes.", body: "# kit\n", originalFrontmatter: "name: kit" };
  const install = async () =>
    (await installSkillToMultipleAgents({ skill, agentIds: ["aider"], scope: "project", projectRoot: p.project })).agents[0];

  it.each([["an existing file", "conf.yml"], ["nothing", "missing.yml"]])("a link to %s is refused before any write", async (_l, target) => {
    if (target === "conf.yml") {
      p.write(p.outside, { "conf.yml": "read:\n  - a.md\n" });
      before = snapshot(p.outside);
    }
    p.link(".aider.conf.yml", join(p.outside, target));
    expect((await install()).status).toBe("error");
    expect(readdirSync(p.project)).toEqual([".aider.conf.yml"]);
  });

  it("a hard link to a file elsewhere is refused", async () => {
    p.write(p.outside, { "conf.yml": "read:\n  - a.md\n" });
    before = snapshot(p.outside);
    linkSync(join(p.outside, "conf.yml"), join(p.project, ".aider.conf.yml"));
    expect((await install()).status).toBe("error");
  });

  it("a dangling .bak link is stepped over", async () => {
    p.write(p.project, { ".aider.conf.yml": "read:\n  - a.md\n" });
    p.link(".aider.conf.yml.bak", join(p.outside, "bak.yml"));
    expect((await install()).status).toBe("installed");
    expect(readFileSync(join(p.project, ".aider.conf.yml.bak.1"), "utf8")).toContain("a.md");
  });

  it("the user's own ~/.aider.conf.yml may be a link", () => {
    p.write(p.work, { "dotfiles/aider.yml": "read:\n  - a.md\n" });
    symlinkSync(join(p.work, "dotfiles", "aider.yml"), join(p.home, ".aider.conf.yml"));
    expect(() => safeAppendYamlList(join(p.home, ".aider.conf.yml"), "read", "b.md")).toThrow(UnsafePathError);
    safeAppendYamlList(join(p.home, ".aider.conf.yml"), "read", "b.md", { followLinks: true });
    expect(readFileSync(join(p.work, "dotfiles", "aider.yml"), "utf8")).toContain("b.md");
  });
});

describe("state files at the project root", () => {
  const lock = () => ({ version: 1 as const, agents: [], skills: {}, createdAt: "", updatedAt: "" });

  it.each([["keep.txt"], ["missing.lock"]])("a vskill.lock linked to %s is replaced, never written through", (target) => {
    p.link("vskill.lock", join(p.outside, target));
    writeLockfile(lock(), p.project);
    expect(lstatSync(join(p.project, "vskill.lock")).isSymbolicLink()).toBe(false);
    expect(readLockfile(p.project)).not.toBeNull();
  });

  it("vskill.authored.json too", () => {
    p.link("vskill.authored.json", join(p.outside, "keep.txt"));
    addAuthoredSkill(p.project, "a/b/c", "SKILL.md");
    expect(lstatSync(join(p.project, "vskill.authored.json")).isSymbolicLink()).toBe(false);
  });

  it("a user-level lock kept as a link stays one", () => {
    p.write(p.work, { "dotfiles/vskill.lock": "{}" });
    mkdirSync(join(p.home, ".agents"));
    symlinkSync(join(p.work, "dotfiles", "vskill.lock"), join(p.home, ".agents", "vskill.lock"));
    writeLockfile(lock(), join(p.home, ".agents"));
    expect(readFileSync(join(p.work, "dotfiles", "vskill.lock"), "utf8")).toContain('"skills"');
  });

  it("keeps a skill without a verdict UNSCANNED on read", () => {
    p.lock({ kit: { tier: "UNSCANNED" } });
    expect(readLockfile(p.project)!.skills.kit.tier).toBe("UNSCANNED");
  });

  it("drops an entry whose name would leave its folder", () => {
    p.lock({ kit: {}, "sw/kit": {}, "a/b/c": {}, "../x": {}, "/x": {}, "a/../../x": {}, "a\\..\\x": {}, "": {} });
    expect(Object.keys(readLockfile(p.project)!.skills)).toEqual(["kit", "sw/kit", "a/b/c"]);
  });
});

describe("skill file migration", () => {
  it.each([[".claude"], [".claude/skills"]])("leaves a linked %s alone", (rel) => {
    p.write(p.outside, { "flat.md": "# Flat\n", "skills/flat.md": "# Flat\n", "loose/notes.md": "# N\n", "skills/loose/notes.md": "# N\n" });
    before = snapshot(p.outside);
    p.link(rel, p.outside);
    const dir = join(p.project, ".claude", "skills");
    expect(migrateStaleSkillFiles(dir, { root: p.project }).errors).toHaveLength(1);
    expect(ensureSkillMdNaming(dir, { root: p.project }).errors).toHaveLength(1);
  });

  it("does not write into a link beside a flat file, or through a dangling SKILL.md", () => {
    const dir = join(p.project, ".claude", "skills");
    p.write(dir, { "foo.md": "# Foo\n" });
    p.link(".claude/skills/foo", p.outside);
    expect(migrateStaleSkillFiles(dir, { root: p.project }).errors).toHaveLength(1);
    p.write(dir, { "bar/notes.md": "# Bar\n" });
    p.link(".claude/skills/bar/SKILL.md", join(p.outside, "missing.md"));
    ensureSkillMdNaming(dir, { root: p.project });
    expect(existsSync(join(dir, "foo.md"))).toBe(true);
    expect(existsSync(join(dir, "bar", "notes.md"))).toBe(true);
  });
});

describe("Studio scope transfer", () => {
  const run = (toScope: "own" | "installed" | "global", over: object = {}) =>
    transfer({ plugin: "p", skill: "kit", fromScope: toScope === "own" ? "global" : "own", toScope, root: p.project, home: p.home, overwrite: true, ...over }, () => {});
  const seed = () => {
    p.write(p.home, { ".claude/skills/kit/SKILL.md": SKILL_MD });
    p.write(join(p.work, "src"), { "skills/kit/SKILL.md": SKILL_MD });
  };

  it.each([[".claude"], [".claude/skills"]])("test-install refuses a linked %s", async (rel) => {
    p.write(p.project, { "skills/kit/SKILL.md": SKILL_MD });
    p.link(rel, p.outside);
    await expect(run("installed")).rejects.toThrow(UnsafePathError);
  });

  it("promote refuses a linked skills folder, and replaces a link at the skill itself", async () => {
    seed();
    p.link("skills", p.outside);
    await expect(run("own")).rejects.toThrow(UnsafePathError);
    await expect(writeProvenance(join(p.project, "skills", "kit"), {} as never, p.project)).rejects.toThrow(UnsafePathError);
    const { unlinkSync } = await import("node:fs");
    unlinkSync(join(p.project, "skills"));
    p.link("skills/kit", join(p.outside, "kit"));
    await run("own");
    expect(lstatSync(join(p.project, "skills", "kit")).isSymbolicLink()).toBe(false);
  });

  it("a SKILL.md that is not text is refused and the destination kept", async () => {
    p.write(p.home, { ".claude/skills/kit/SKILL.md": new Uint8Array([35, 0, 10]) });
    p.write(p.project, { "skills/kit/SKILL.md": SKILL_MD });
    await expect(run("own")).rejects.toThrow(NotTextError);
    expect(readFileSync(join(p.project, "skills", "kit", "SKILL.md"), "utf8")).toBe(SKILL_MD);
  });

  it("a user-level ~/.claude link still works as a destination", async () => {
    p.write(p.project, { "skills/kit/SKILL.md": SKILL_MD, "skills/kit/scripts/a.txt": "a\n" });
    mkdirSync(join(p.work, "dotfiles"));
    symlinkSync(join(p.work, "dotfiles"), join(p.home, ".claude"));
    await run("global");
    expect(existsSync(join(p.work, "dotfiles", "skills", "kit", "scripts", "a.txt"))).toBe(true);
  });

  it("a skill name with a path is refused", () => {
    expect(() => resolveScopePath("own", p.project, "../../outside/kit", p.home)).toThrow(UnsafePathError);
  });

  it("revert refuses a linked skills folder", async () => {
    p.write(p.outside, { "kit/.vskill-meta.json": JSON.stringify({ promotedFrom: "installed", sourcePath: "/x", promotedAt: 1 }) });
    before = snapshot(p.outside);
    p.link("skills", p.outside);
    const post = vi.fn();
    registerRevertRoute({ post } as never, p.project, p.home);
    await expect(post.mock.calls[0][1]({ headers: {} }, {}, { plugin: "p", skill: "kit" })).rejects.toThrow(UnsafePathError);
  });
});
