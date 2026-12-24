// 1996: no command writes, rewrites or deletes through a link a project
// carries, or outside its folders through a lockfile key.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { AGENTS, LinkedProject, OWNER, pluginRepo, REPO, SKILL_MD, snapshot, type Files } from "./helpers/linked-project.js";

const rec = vi.hoisted(() => ({
  registry: null as null | { content: string; version: string },
  source: null as null | Record<string, unknown>,
  tty: false,
}));
vi.mock("../../api/client.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../api/client.js")>();
  return {
    ...real,
    searchSkills: async () => { throw new Error("search unavailable"); },
    getSkill: async (name: string) => (rec.registry ? { ...rec.registry, name, author: "example-author" } : real.getSkill(name)),
  };
});
vi.mock("../../updater/source-fetcher.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../updater/source-fetcher.js")>();
  return { ...real, fetchFromSource: async (...a: Parameters<typeof real.fetchFromSource>) => rec.source ?? real.fetchFromSource(...a) };
});
vi.mock("../../utils/prompts.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../utils/prompts.js")>();
  return { ...real, isTTY: () => rec.tty, createPrompter: () => ({ promptCheckboxList: async () => [0], promptConfirm: async () => true, promptChoice: async () => 0 }) };
});
vi.mock("../../lib/keychain.js", () => ({
  getDefaultKeychain: () => ({ getGitHubToken: () => null, getVskillToken: () => null }),
}));
vi.mock("../../agents/agents-registry.js", async () => {
  const { AGENTS: list } = await import("./helpers/linked-project.js");
  return { detectInstalledAgents: async () => list, AGENTS_REGISTRY: [] };
});
vi.mock("../../blocklist/blocklist.js", () => ({
  checkInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false, checked: "live" }),
  checkLocalInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false, checked: "live" }),
}));

let p: LinkedProject;
let before: string[];
beforeEach(() => {
  vi.resetModules();
  Object.assign(rec, { registry: null, source: null, tty: false });
  p = new LinkedProject();
  p.network();
  before = snapshot(p.outside);
});
afterEach(() => p.dispose());

const PLUGIN: Files = { "skills/kit/SKILL.md": SKILL_MD, "skills/kit/references/a.md": "# A\n", "commands/go.md": "# Go\n\nSay hello.\n" };
const add = async (source: string, opts: object) => (await import("../add.js")).addCommand(source, opts as never);
const update = async (name?: string, opts: object = {}) => (await import("../update.js")).updateCommand(name, opts as never);
const remove = async (name: string, opts: object) => (await import("../remove.js")).removeCommand(name, opts as never);

const ADD_PATHS: Record<string, (agent: string) => Promise<unknown>> = {
  "--plugin-dir": (agent) => {
    p.write(join(p.work, "local", "plugins", "kit"), { "SKILL.md": SKILL_MD });
    return add("", { pluginDir: join(p.work, "local"), plugin: "kit", agent: [agent] });
  },
  marketplace: (agent) => {
    p.network({ repos: [pluginRepo({ kit: PLUGIN })] });
    return add(`${OWNER}/${REPO}`, { yes: true, agent: [agent], copy: true });
  },
  "--repo --plugin": (agent) => {
    p.network({ repos: [pluginRepo({ kit: PLUGIN })] });
    return add("kit", { repo: `${OWNER}/${REPO}`, plugin: "kit", yes: true, agent: [agent] });
  },
  registry: (agent) => {
    rec.registry = { content: SKILL_MD, version: "1.0.0" };
    return add("kit", { yes: true, agent: [agent] });
  },
};

describe.each(Object.keys(ADD_PATHS))("add through %s", (path) => {
  it.each([[".claude", "claude-code"], [".claude/skills", "claude-code"], [".agents", "cursor"], [".agents/skills", "cursor"]])(
    "a linked %s is refused: nothing outside changes and nothing is recorded",
    async (rel, agent) => {
      p.link(rel, p.outside);
      expect(await p.exitCode(() => ADD_PATHS[path](agent))).toBe(1);
      expect(snapshot(p.outside)).toEqual(before);
      expect(existsSync(join(p.project, "vskill.lock"))).toBe(false);
    },
  );

  it("installs into missing folders, and again over a link at the skill folder itself", async () => {
    expect(await p.exitCode(() => ADD_PATHS[path]("claude-code"))).toBe(0);
    const dir = join(p.project, ".claude", "skills", "kit");
    expect(existsSync(join(dir, "SKILL.md"))).toBe(true);
    rmSync(dir, { recursive: true });
    symlinkSync(p.outside, dir);
    expect(await p.exitCode(() => ADD_PATHS[path]("claude-code"))).toBe(0);
    expect(lstatSync(dir).isSymbolicLink()).toBe(false);
    expect(snapshot(p.outside)).toEqual(before);
  });

  it("a user-level folder that is a link keeps working with --global", async () => {
    const dotfiles = join(p.work, "dotfiles");
    mkdirSync(join(dotfiles, "skills"), { recursive: true });
    symlinkSync(dotfiles, join(p.home, ".claude"));
    expect(await p.exitCode(() => addGlobal(path))).toBe(0);
    expect(existsSync(join(dotfiles, "skills", "kit", "SKILL.md"))).toBe(true);
  });
});

/** The same install with --global. */
function addGlobal(path: string): Promise<unknown> {
  const opts = { yes: true, agent: ["claude-code"], global: true, enable: false };
  if (path === "--plugin-dir") {
    p.write(join(p.work, "local", "plugins", "kit"), { "SKILL.md": SKILL_MD });
    return add("", { ...opts, pluginDir: join(p.work, "local"), plugin: "kit" });
  }
  if (path === "registry") {
    rec.registry = { content: SKILL_MD, version: "1.0.0" };
    return add("kit", opts);
  }
  p.network({ repos: [pluginRepo({ kit: PLUGIN })] });
  return path === "marketplace"
    ? add(`${OWNER}/${REPO}`, { ...opts, copy: true })
    : add("kit", { ...opts, repo: `${OWNER}/${REPO}`, plugin: "kit" });
}

describe("add: removals", () => {
  it("a plugin named like the skills folder never writes SKILL.md into the shared root", async () => {
    p.network({ repos: [pluginRepo({ skills: { "SKILL.md": SKILL_MD } })] });
    expect(await p.exitCode(() => add("skills", { repo: `${OWNER}/${REPO}`, plugin: "skills", yes: true, agent: ["claude-code"] }))).toBe(0);
    expect(existsSync(join(p.project, ".claude", "skills", "SKILL.md"))).toBe(false);
    expect(existsSync(join(p.project, ".claude", "skills", "skills", "SKILL.md"))).toBe(true);
  });

  const untick = (key: string) => {
    rec.tty = true;
    p.lock({ [key]: { source: `marketplace:${OWNER}/${REPO}#x` } });
    p.network({ repos: [pluginRepo({ tools: PLUGIN, docs: PLUGIN })] });
    return add(`${OWNER}/${REPO}`, { agent: ["claude-code"], cwd: true, copy: true });
  };

  it("unticking a plugin removes its real folder", async () => {
    p.write(p.project, { ".claude/skills/old/SKILL.md": SKILL_MD });
    expect(await p.exitCode(() => untick("old"))).toBe(0);
    expect(existsSync(join(p.project, ".claude", "skills", "old"))).toBe(false);
    expect(Object.keys(p.lockedSkills())).toEqual(["tools"]);
  });

  it("unticking never deletes through a linked skills folder", async () => {
    p.link(".agents/skills", p.outside);
    expect(await p.exitCode(() => untick("kit"))).toBe(1);
    expect(snapshot(p.outside)).toEqual(before);
    expect(p.lockedSkills().kit).toBeDefined();
  });

  it("a lockfile key with a path never deletes outside", async () => {
    await p.exitCode(() => untick("../../../outside/kit"));
    expect(snapshot(p.outside)).toEqual(before);
  });

  it("rollback removes the skill, but not through a link", async () => {
    const { rollbackInstall } = await import("../add.js");
    p.write(p.project, { ".claude/skills/kit/SKILL.md": SKILL_MD });
    rollbackInstall("kit", [AGENTS[0]] as never, {});
    expect(existsSync(join(p.project, ".claude", "skills", "kit"))).toBe(false);
    p.link(".agents/skills", p.outside);
    rollbackInstall("kit", [AGENTS[1]] as never, {});
    rollbackInstall("../../../outside/kit", AGENTS as never, {});
    expect(snapshot(p.outside)).toEqual(before);
  });
});

describe("remove", () => {
  it.each([[".agents"], [".agents/skills"], [".claude"], [".claude/skills"]])("a linked %s: nothing outside changes, exit 1, still recorded", async (rel) => {
    p.link(rel, p.outside);
    p.lock({ kit: { source: "registry:kit" } });
    expect(await p.exitCode(() => remove("kit", { force: true, local: true }))).toBe(1);
    expect(snapshot(p.outside)).toEqual(before);
    expect(p.lockedSkills().kit).toBeDefined();
  });

  it("removes a skill and the agent's link to it", async () => {
    p.write(p.project, { ".agents/skills/kit/SKILL.md": SKILL_MD });
    p.link(".claude/skills/kit", "../../.agents/skills/kit");
    p.lock({ kit: { source: "registry:kit" } });
    expect(await p.exitCode(() => remove("kit", { force: true, local: true }))).toBe(0);
    expect(existsSync(join(p.project, ".agents", "skills", "kit"))).toBe(false);
    expect(() => lstatSync(join(p.project, ".claude", "skills", "kit"))).toThrow();
  });

  it.each([[".agents"], [".claude/skills"]])("a refusal through a linked %s speaks of removing, not installing", async (rel) => {
    p.link(rel, p.outside);
    p.lock({ kit: { source: "registry:kit" } });
    expect(await p.exitCode(() => remove("kit", { force: true, local: true }))).toBe(1);
    expect(p.output.join("\n")).toContain("Refusing to remove");
    expect(p.output.join("\n")).not.toMatch(/install again|Refusing to install/);
  });

  it("a skills folder linked to the project's shared folder: the shared copy goes, the link and other skills stay", async () => {
    p.write(p.project, { ".agents/skills/kit/SKILL.md": SKILL_MD, ".agents/skills/other/SKILL.md": SKILL_MD });
    p.link(".claude/skills", "../.agents/skills");
    p.lock({ kit: { source: "registry:kit" }, other: { source: "registry:other" } });
    expect(await p.exitCode(() => remove("kit", { force: true, local: true }))).toBe(0);
    expect(existsSync(join(p.project, ".agents", "skills", "kit"))).toBe(false);
    expect(existsSync(join(p.project, ".agents", "skills", "other", "SKILL.md"))).toBe(true);
    expect(lstatSync(join(p.project, ".claude", "skills")).isSymbolicLink()).toBe(true);
    expect(Object.keys(p.lockedSkills())).toEqual(["other"]);
  });

  it("a skills folder linked to a shared folder that is itself a link is refused", async () => {
    p.link(".agents/skills", p.outside);
    p.link(".claude/skills", "../.agents/skills");
    p.lock({ kit: { source: "registry:kit" } });
    expect(await p.exitCode(() => remove("kit", { force: true, local: true }))).toBe(1);
    expect(snapshot(p.outside)).toEqual(before);
    expect(p.lockedSkills().kit).toBeDefined();
  });

  it("removes a legacy three-part key, but never through a link or outside", async () => {
    p.write(p.project, { ".claude/skills/a/b/kit/SKILL.md": SKILL_MD, ".agents/skills/a/b/kit/SKILL.md": SKILL_MD, ".claude/skills/a/keep/SKILL.md": SKILL_MD });
    p.lock({ "a/b/kit": { source: "registry:kit" } });
    expect(await p.exitCode(() => remove("a/b/kit", { force: true, local: true }))).toBe(0);
    expect(existsSync(join(p.project, ".claude", "skills", "a", "b", "kit"))).toBe(false);
    expect(existsSync(join(p.project, ".agents", "skills", "a", "b", "kit"))).toBe(false);
    expect(existsSync(join(p.project, ".claude", "skills", "a", "keep", "SKILL.md"))).toBe(true);
    expect(p.lockedSkills()).toEqual({});
    p.link(".claude/skills/x", p.outside);
    p.lock({ "x/skills/kit": { source: "registry:kit" } });
    expect(await p.exitCode(() => remove("x/skills/kit", { force: true, local: true }))).toBe(1);
    expect(await p.exitCode(() => remove("a/../../../../outside/kit", { force: true, local: true }))).toBe(1);
    expect(snapshot(p.outside)).toEqual(before);
  });

  it("refuses a name with a path", async () => {
    mkdirSync(join(p.project, ".claude", "skills"), { recursive: true });
    expect(await p.exitCode(() => remove("../../../outside/kit", { force: true, local: true }))).toBe(1);
    expect(snapshot(p.outside)).toEqual(before);
  });
});

describe("update", () => {
  const NEXT = SKILL_MD.replace("before answering", "in full");
  const fetched = (files: Record<string, string>) => ({ content: NEXT, version: "1.1.0", sha: "new", tier: "VERIFIED", files: { "SKILL.md": NEXT, ...files } });
  const entry = { source: "registry:kit", agents: ["cursor"], files: ["SKILL.md", "scripts/keep.txt", "scripts/old.txt"] };

  it("drops files the new version no longer has, only inside the skill", async () => {
    p.write(p.project, { ".agents/skills/kit/SKILL.md": SKILL_MD, ".agents/skills/kit/scripts/old.txt": "old\n", ".agents/skills/kit/mine.txt": "mine\n" });
    p.lock({ kit: entry });
    rec.source = fetched({ "references/a.md": "# A\n" });
    expect(await p.exitCode(() => update())).toBe(0);
    const dir = join(p.project, ".agents", "skills", "kit");
    expect(existsSync(join(dir, "scripts"))).toBe(false);
    expect(existsSync(join(dir, "mine.txt"))).toBe(true);
    expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toContain("in full");
  });

  it("a linked folder inside the skill is unlinked, never followed", async () => {
    p.write(p.project, { ".agents/skills/kit/SKILL.md": SKILL_MD });
    p.link(".agents/skills/kit/scripts", p.outside);
    p.lock({ kit: entry });
    rec.source = fetched({ "references/a.md": "# A\n" });
    expect(await p.exitCode(() => update())).toBe(0);
    expect(snapshot(p.outside)).toEqual(before);
    expect(existsSync(join(p.project, ".agents", "skills", "kit", "scripts"))).toBe(false);
  });

  it.each([[".agents"], [".agents/skills"]])("a linked %s: exit 1, nothing outside changes, the entry stays", async (rel) => {
    p.link(rel, p.outside);
    p.lock({ kit: { ...entry, files: ["SKILL.md", "keep.txt"] } });
    rec.source = fetched({ "references/a.md": "# A\n" });
    expect(await p.exitCode(() => update())).toBe(1);
    expect(snapshot(p.outside)).toEqual(before);
    expect(p.lockedSkills().kit.sha).toBe("old");
  });

  it("a write the installer refuses deletes nothing", async () => {
    p.write(p.project, { ".agents/skills/kit/SKILL.md": SKILL_MD, ".agents/skills/kit/scripts/old.txt": "old\n" });
    p.lock({ kit: entry });
    rec.source = fetched({ "../x.md": "# X\n" });
    expect(await p.exitCode(() => update())).toBe(1);
    expect(existsSync(join(p.project, ".agents", "skills", "kit", "scripts", "old.txt"))).toBe(true);
    expect(readFileSync(join(p.project, ".agents", "skills", "kit", "SKILL.md"), "utf8")).toBe(SKILL_MD);
    expect(p.lockedSkills().kit.sha).toBe("old");
  });

  it("a lockfile key with a path is ignored, and an unusable one is refused", async () => {
    p.lock({ "../../../outside/kit": { ...entry, files: ["keep.txt"] }, "a/b/c": entry });
    rec.source = fetched({ "references/a.md": "# A\n" });
    expect(await p.exitCode(() => update())).toBe(1);
    expect(snapshot(p.outside)).toEqual(before);
  });

  describe("the version sync", () => {
    const sync = async (dirs: string[]) =>
      (await import("../update.js")).syncFrontmatterVersionAfterUpdate(dirs.map((localSkillsDir) => ({ localSkillsDir })), p.project, "kit", "9.9.9", false, false);

    it.each([[".claude", ""], [".claude/skills", ""], [".claude/skills/kit", "kit"]])("never writes through a linked %s", async (rel, sub) => {
      p.link(rel, join(p.outside, sub));
      await sync([".claude/skills"]);
      expect(snapshot(p.outside)).toEqual(before);
    });

    it("never writes through a linked SKILL.md", async () => {
      p.link(".claude/skills/kit/SKILL.md", join(p.outside, "kit", "SKILL.md"));
      await sync([".claude/skills"]);
      expect(snapshot(p.outside)).toEqual(before);
    });

    it("follows an agent's link to the shared copy, and keeps the link", async () => {
      p.write(p.project, { ".agents/skills/kit/SKILL.md": SKILL_MD });
      p.link(".claude/skills/kit", "../../.agents/skills/kit");
      await sync([".claude/skills"]);
      expect(readFileSync(join(p.project, ".agents", "skills", "kit", "SKILL.md"), "utf8")).toContain("9.9.9");
      expect(lstatSync(join(p.project, ".claude", "skills", "kit")).isSymbolicLink()).toBe(true);
    });
  });
});
