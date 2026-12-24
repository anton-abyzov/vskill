// 1996: an install or update writes only the content of the source the user or
// the lock names. A source that is gone, refused, cut short or ambiguous fails
// with exit 1 and nothing written; it is never replaced by another path,
// another commit or a skill of the same name.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { folderTreeHash } from "./helpers/fake-network.js";
import { HEAD, LinkedProject, OWNER, pluginRepo, REPO, SKILL_MD, skillRepo, snapshot, type Files } from "./helpers/linked-project.js";

const auth = vi.hoisted(() => ({ token: null as string | null }));
vi.mock("../../lib/keychain.js", () => ({
  getDefaultKeychain: () => ({ getGitHubToken: () => auth.token, getVskillToken: () => null }),
}));
vi.mock("../../agents/agents-registry.js", async () => {
  const { AGENTS: list } = await import("./helpers/linked-project.js");
  return { detectInstalledAgents: async () => list, AGENTS_REGISTRY: [] };
});
const enabled = vi.hoisted(() => [] as string[]);
vi.mock("../../utils/claude-plugin.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  claudePluginInstall: (id: string) => void enabled.push(id),
  uninstallStalePlugins: () => [],
}));
vi.mock("../../blocklist/blocklist.js", () => ({
  checkInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false, checked: "live" }),
  checkLocalInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false, checked: "live" }),
}));

let p: LinkedProject;
beforeEach(() => {
  vi.resetModules();
  auth.token = null;
  enabled.length = 0;
  p = new LinkedProject();
  for (const name of ["VSKILL_GITHUB_TOKEN", "VSKILL_TEST_GITHUB_PAT", "VSKILL_TEST_PRIVATE_GITHUB_PAT", "GITHUB_TOKEN", "GH_TOKEN"]) vi.stubEnv(name, "");
  vi.stubEnv("VSKILL_NO_GH_CLI", "1");
});
afterEach(() => p.dispose());

const SPEC = `${OWNER}/${REPO}`;
const base = { yes: true, agent: ["claude-code"], copy: true, allowUnverified: true };
const add = async (source: string, opts: object = {}) => (await import("../add.js")).addCommand(source, { ...base, ...opts } as never);
const update = async () => (await import("../update.js")).updateCommand(undefined, { allowUnverified: true } as never);
const skill = (dir: string, agent = ".claude") => join(p.project, agent, "skills", dir, "SKILL.md");
const named = (name: string, text = "Notes.") => SKILL_MD.replace("name: kit", `name: ${name}`).replace("Notes.", text);
/** The installed files and lock entries; the lock's own timestamp is left out. */
const state = () => ({ files: snapshot(join(p.project, ".claude")), skills: p.lockedSkills() });
const out = () => p.output.join("\n");

/** Answer requests `over` handles itself; pass the rest on. */
function intercept(over: (url: string) => Response | null): void {
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => over(decodeURIComponent(url)) ?? real(url, init));
}

async function refused(run: () => Promise<unknown>): Promise<void> {
  expect(await p.exitCode(run)).toBe(1);
  expect(snapshot(p.project)).toEqual([]);
}

describe("update reads only the recorded path and repository", () => {
  const installed = async (files: Files = {}) => {
    const repo = skillRepo({ "skills/kit/SKILL.md": SKILL_MD, "README.md": "x", ...files });
    p.network({ repos: [repo], registryDown: false });
    expect(await p.exitCode(() => add(`${SPEC}/kit`))).toBe(0);
    return { repo, before: state() };
  };

  it("a skill gone upstream is not replaced by the repository's root skill", async () => {
    const { repo, before } = await installed({ "SKILL.md": named("kit", "Root.") });
    repo.commits[HEAD] = { "SKILL.md": named("kit", "Root.") };
    expect(await p.exitCode(update)).toBe(1);
    expect(state()).toEqual(before);
  });

  it("a skill moved to another folder is not followed", async () => {
    const { repo, before } = await installed();
    repo.commits[HEAD] = { "kit/SKILL.md": named("kit", "Moved.") };
    expect(await p.exitCode(update)).toBe(1);
    expect(state()).toEqual(before);
  });

  it("a skill gone upstream is not replaced by a registry skill of the same name", async () => {
    const { repo, before } = await installed();
    repo.commits[HEAD] = { "README.md": "x" };
    const asked: string[] = [];
    intercept((url) => {
      if (!/\/api\/v1\/skills\/kit(\?|$)/.test(url)) return null;
      asked.push(url);
      return Response.json({ skill: { name: "kit", author: "someone-else", content: named("kit", "Other."), currentVersion: "9.0.0" } });
    });
    expect(await p.exitCode(update)).toBe(1);
    expect(asked).toEqual([]);
    expect(state()).toEqual(before);
  });

  it("a changed skill at the recorded path still updates", async () => {
    const { repo } = await installed();
    repo.commits[HEAD] = { "skills/kit/SKILL.md": named("kit", "Newer.") };
    expect(await p.exitCode(update)).toBe(0);
    expect(readFileSync(skill("kit"), "utf8")).toContain("Newer.");
  });

  it("a skill at the repository root updates from the root", async () => {
    const repo = { ...skillRepo({ "SKILL.md": named(REPO) }) };
    p.network({ repos: [repo], registryDown: false });
    expect(await p.exitCode(() => add(SPEC))).toBe(0);
    repo.commits[HEAD] = { "SKILL.md": named(REPO, "Newer.") };
    expect(await p.exitCode(update)).toBe(0);
    expect(readFileSync(skill(REPO), "utf8")).toContain("Newer.");
  });

  it("follows a default branch that is not main", async () => {
    const repo = { ...skillRepo({ "skills/kit/SKILL.md": SKILL_MD }), defaultBranch: "trunk" };
    p.network({ repos: [repo], registryDown: false });
    expect(await p.exitCode(() => add(`${SPEC}/kit`))).toBe(0);
    repo.commits[HEAD] = { "skills/kit/SKILL.md": named("kit", "Newer.") };
    expect(await p.exitCode(update)).toBe(0);
    expect(readFileSync(skill("kit"), "utf8")).toContain("Newer.");
  });
});

describe("a private repository with a token", () => {
  const forbidden = (match: RegExp) =>
    intercept((url) => (url.includes("api.github.com") && match.test(url) ? Response.json({ message: "Forbidden" }, { status: 403 }) : null));

  it.each([
    ["one command", /commands\/go\.md/],
    ["the commands listing", /contents\/plugins\/tools\/commands/],
    ["one SKILL.md", /skills\/kit\/SKILL\.md/],
  ])("403 on %s installs nothing", async (_what, match) => {
    auth.token = "fixture";
    p.network({ repos: [{ ...pluginRepo({ tools: { "skills/kit/SKILL.md": SKILL_MD, "commands/go.md": "# Go\n" } }), private: true }] });
    forbidden(match);
    await refused(() => add("tools", { repo: SPEC, plugin: "tools" }));
  });

  it("403 on the recorded path leaves the skill as it is", async () => {
    auth.token = "fixture";
    p.network({ repos: [{ ...skillRepo({ "skills/kit/SKILL.md": SKILL_MD, "SKILL.md": named("kit", "Root.") }), private: true }] });
    expect(await p.exitCode(() => add(`${SPEC}/kit`))).toBe(0);
    const before = state();
    forbidden(/skills\/kit\/SKILL\.md/);
    expect(await p.exitCode(update)).toBe(1);
    expect(state()).toEqual(before);
  });
});

describe("listings that are not whole", () => {
  const listing = /git\/trees\/[^:]*\?recursive/;
  it.each([
    ["truncated", { truncated: true, tree: [{ path: "skills/kit/SKILL.md", type: "blob" }] }],
    ["without a tree", { message: "odd" }],
  ])("a repository listing %s installs nothing", async (_what, body) => {
    p.network({ repos: [skillRepo({ "SKILL.md": named(REPO), "skills/kit/SKILL.md": SKILL_MD, "skills/fine/SKILL.md": named("fine") })] });
    intercept((url) => (listing.test(url) ? Response.json(body) : null));
    await refused(() => add(SPEC));
    await refused(() => add(`${SPEC}/kit`));
  });

  it("a truncated skill folder listing installs nothing", async () => {
    p.network({ repos: [skillRepo({ "skills/kit/SKILL.md": SKILL_MD, "skills/kit/references/a.md": "# A\n" })] });
    intercept((url) => (/git\/trees\/[^?]*:skills\/kit/.test(url) ? Response.json({ sha: "a".repeat(40), truncated: true, tree: [] }) : null));
    await refused(() => add(`${SPEC}/kit`));
  });

  it("a plugin folder listing at GitHub's 1,000 entry limit installs nothing", async () => {
    p.network({ repos: [pluginRepo({ tools: { "skills/kit/SKILL.md": SKILL_MD } })] });
    const entries = Array.from({ length: 1000 }, (_, i) => (i ? `s${i}` : "kit")).map((name) => ({ name, type: "dir", path: `plugins/tools/skills/${name}` }));
    intercept((url) => (/contents\/plugins\/tools\/skills\?/.test(url) ? Response.json(entries) : null));
    await refused(() => add("tools", { repo: SPEC, plugin: "tools" }));
    expect(out()).toMatch(/1,?000/);
  });
});

describe("paths that collide on disk", () => {
  it.each([
    ["a folder with the name of SKILL.md", { "skills/kit/skill.md/x.md": "# X\n" }],
    ["a file and a folder", { "skills/kit/Notes": "x\n", "skills/kit/notes/a.md": "# A\n" }],
    ["two files that differ by case", { "skills/kit/references/A.md": "a\n", "skills/kit/references/a.md": "b\n" }],
  ])("%s refuses the skill", async (_what, extra) => {
    p.network({ repos: [skillRepo({ "skills/kit/SKILL.md": SKILL_MD, ...extra } as Files)] });
    await refused(() => add(`${SPEC}/kit`));
  });

  it("two skills that differ by case are both refused, the others install", async () => {
    p.network({ repos: [skillRepo({ "skills/kit/SKILL.md": SKILL_MD, "skills/Kit/SKILL.md": named("Kit", "Other."), "skills/fine/SKILL.md": named("fine") })] });
    expect(await p.exitCode(() => add(SPEC))).toBe(1);
    expect(Object.keys(p.lockedSkills())).toEqual(["fine"]);
    expect(existsSync(skill("kit"))).toBe(false);
    expect(out()).toContain(`/tree/`);
  });

  it("two marketplace plugins with one skill folder: the later plugin is refused", async () => {
    p.network({ repos: [pluginRepo({ one: { "skills/kit/SKILL.md": SKILL_MD }, two: { "skills/kit/SKILL.md": named("kit", "Other.") } })] });
    expect(await p.exitCode(() => add(SPEC))).toBe(1);
    expect(readFileSync(skill("kit"), "utf8")).toContain("Notes.");
  });
});

it("owner/repo/skill that matches two plugins is refused, not picked", async () => {
  p.network({ repos: [skillRepo({ "plugins/one/skills/kit/SKILL.md": SKILL_MD, "plugins/two/skills/kit/SKILL.md": named("kit", "Other.") })] });
  await refused(() => add(`${SPEC}/kit`));
  expect(out()).toContain("plugins/one/skills/kit");
  expect(out()).toContain("plugins/two/skills/kit");
});

it("owner/repo/skill that matches nothing exits 1", async () => {
  p.network({ repos: [skillRepo({ "skills/kit/SKILL.md": SKILL_MD })] });
  await refused(() => add(`${SPEC}/absent`));
});

it("an approved commit without the skill never installs the branch", async () => {
  const approved = "9".repeat(40);
  const repo = skillRepo({ "skills/kit/SKILL.md": SKILL_MD });
  repo.commits[approved] = { "README.md": "x" };
  p.network({ repos: [repo], registryDown: false, registry: { [`${SPEC}/kit`]: [{ version: "1.0.0", gitSha: approved, bundleHash: folderTreeHash(repo.commits[HEAD], "skills/kit") }] } });
  await refused(() => add(`${SPEC}/kit`));
});

describe("--agent on a marketplace repository", () => {
  const both = () => p.network({ repos: [pluginRepo({ tools: { "skills/kit/SKILL.md": SKILL_MD } })] });

  it.each([["claude-code", ".claude"], ["cursor", ".agents"]])("%s writes only that agent", async (id, folder) => {
    both();
    expect(await p.exitCode(() => add(SPEC, { agent: [id] }))).toBe(0);
    expect(existsSync(skill("kit", folder))).toBe(true);
    expect(readdirSync(p.project).sort()).toEqual([folder, "vskill.lock"]);
    expect((p.lockedSkills().tools as { agents?: string[] }).agents).toEqual([id]);
  });

  it.each([["claude-code", 1], ["cursor", 0]])("the plugin is enabled for Claude Code only when named (%s)", async (id, times) => {
    both();
    expect(await p.exitCode(() => add(SPEC, { agent: [id], scope: "project" }))).toBe(0);
    expect(enabled).toHaveLength(times);
  });

  it.each([[{}], [{ dryRun: true }]])("an unknown agent exits 1 with nothing written (%j)", async (opts) => {
    both();
    await refused(() => add(SPEC, { agent: ["no-such-agent"], ...opts }));
  });
});

it("a registry skill that lives in a marketplace repository installs alone", async () => {
  p.network({ repos: [pluginRepo({ tools: { "skills/kit/SKILL.md": SKILL_MD }, other: { "skills/fine/SKILL.md": named("fine") } })], registryDown: false });
  intercept((url) => {
    if (/\/api\/v1\/skills\/search/.test(url)) return new Response("no", { status: 500 }); // the registry record is used
    if (!/\/api\/v1\/skills\/kit(\?|$)/.test(url)) return null;
    return Response.json({ skill: { name: "kit", author: OWNER, repoUrl: `https://github.com/${SPEC}` } });
  });
  const code = await p.exitCode(() => add("kit"));
  expect(code, out()).toBe(0);
  expect(existsSync(skill("kit"))).toBe(true);
  expect(existsSync(skill("fine"))).toBe(false);
});
