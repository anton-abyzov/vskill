// 1996: an agent whose install was refused is named, is not recorded in the
// lockfile, and makes the run exit 1 while the other agents stay installed.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { LinkedProject, OWNER, pluginRepo, REPO, SKILL_MD, skillRepo, snapshot } from "./helpers/linked-project.js";

const rec = vi.hoisted(() => ({ failDir: "" }));
vi.mock("../../lib/keychain.js", () => ({
  getDefaultKeychain: () => ({ getGitHubToken: () => null, getVskillToken: () => null }),
}));
vi.mock("../../agents/agents-registry.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../agents/agents-registry.js")>();
  const { AGENTS: list } = await import("./helpers/linked-project.js");
  const own = (id: string) => real.AGENTS_REGISTRY.filter((a) => a.id === id);
  return { ...real, detectInstalledAgents: async () => [...list, ...own("windsurf"), ...own("aider")] };
});
vi.mock("../../installer/real-dirs.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../installer/real-dirs.js")>();
  return {
    ...real,
    ensureRealDirs: (root: string, dir: string) => {
      if (rec.failDir && dir.includes(rec.failDir)) throw new Error("disk full");
      return real.ensureRealDirs(root, dir);
    },
  };
});
vi.mock("../../blocklist/blocklist.js", () => ({
  checkInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false }),
  checkLocalInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false }),
}));

let p: LinkedProject;
beforeEach(() => {
  vi.resetModules();
  rec.failDir = "";
  p = new LinkedProject();
});
afterEach(() => p.dispose());

const SPEC = `${OWNER}/${REPO}`;
const add = async (source: string, agent: string[], opts: object = {}) =>
  (await import("../add.js")).addCommand(source, { yes: true, copy: true, allowUnverified: true, agent, ...opts } as never);
const recorded = () => (p.lockedSkills().kit as unknown as { agents: string[] }).agents;
const lockAgents = async () => (await import("../../lockfile/index.js")).readLockfile(p.project)!.agents;

it.each([
  ["owner/repo/skill", "windsurf", ".windsurf", `${SPEC}/kit`],
  ["owner/repo", "windsurf", ".windsurf", SPEC],
  ["owner/repo/skill", "aider", ".aider", `${SPEC}/kit`],
])("%s: a linked %s folder (%s)", async (_path, agent, rel, source) => {
  p.network({ repos: [skillRepo({ "skills/kit/SKILL.md": SKILL_MD })] });
  p.link(rel, p.outside);
  const before = snapshot(p.outside);
  expect(await p.exitCode(() => add(source, ["claude-code", agent]))).toBe(1);
  expect(snapshot(p.outside)).toEqual(before);
  expect(existsSync(join(p.project, ".claude", "skills", "kit", "SKILL.md"))).toBe(true);
  expect(recorded()).toEqual(["claude-code"]);
  expect(await lockAgents()).toEqual(["claude-code"]);
  expect(p.output.join("\n")).toMatch(new RegExp(`Failed to install to ${agent}`, "i"));
});

it("every agent installed: exit 0 and all recorded", async () => {
  p.network({ repos: [skillRepo({ "skills/kit/SKILL.md": SKILL_MD })] });
  expect(await p.exitCode(() => add(`${SPEC}/kit`, ["claude-code", "windsurf"]))).toBe(0);
  expect(recorded()).toEqual(["claude-code", "windsurf"]);
});

it.each(["--plugin-dir", "--repo --plugin"])("%s: a folder that cannot be written", async (path) => {
  rec.failDir = join(".agents", "skills");
  const agents = ["claude-code", "cursor"];
  const run = () => {
    if (path === "--plugin-dir") {
      p.write(join(p.work, "local", "plugins", "kit"), { "SKILL.md": SKILL_MD });
      return add("", agents, { pluginDir: join(p.work, "local"), plugin: "kit" });
    }
    p.network({ repos: [pluginRepo({ kit: { "skills/kit/SKILL.md": SKILL_MD } })] });
    return add("kit", agents, { repo: SPEC, plugin: "kit" });
  };
  expect(await p.exitCode(run)).toBe(1);
  expect(recorded()).toEqual(["claude-code"]);
  expect(await lockAgents()).toEqual(["claude-code"]);
  expect(p.output.join("\n")).toContain("Failed to install to Cursor");
});
