// 1996: only HTTP 404 means a file or folder is not there. Any other answer
// for skill, command, agent or listing content fails the install or the
// update entry: exit 1, nothing written, the lock entry unchanged.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { folderTreeHash } from "./helpers/fake-network.js";
import { HEAD, LinkedProject, OWNER, pluginRepo, REPO, SKILL_MD, skillRepo, snapshot, type Files } from "./helpers/linked-project.js";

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
beforeEach(() => {
  vi.resetModules();
  for (const name of ["VSKILL_GITHUB_TOKEN", "VSKILL_TEST_GITHUB_PAT", "VSKILL_TEST_PRIVATE_GITHUB_PAT", "GITHUB_TOKEN", "GH_TOKEN"]) vi.stubEnv(name, "");
  p = new LinkedProject();
  vi.stubEnv("VSKILL_NO_GH_CLI", "1");
});
afterEach(() => p.dispose());

const base = { yes: true, agent: ["claude-code"], copy: true, allowUnverified: true };
const SPEC = `${OWNER}/${REPO}`;
const add = async (source: string, opts: object = {}) => (await import("../add.js")).addCommand(source, { ...base, ...opts } as never);
const addPlugin = () => add("tools", { repo: SPEC, plugin: "tools" });
const update = async (opts: object = {}) => (await import("../update.js")).updateCommand(undefined, { allowUnverified: true, ...opts } as never);
const skill = (dir: string) => join(p.project, ".claude", "skills", dir, "SKILL.md");

type Fault = () => Response;
const answer = (status: number, headers: Record<string, string> = {}): Fault => () => new Response("no", { status, headers: { "retry-after": "0", ...headers } });
const FAULTS: Array<[string, Fault]> = [
  ["HTTP 500", answer(500)],
  ["HTTP 403 rate limit", answer(403, { "x-ratelimit-remaining": "0" })],
  ["HTTP 429", answer(429)],
  ["a network error", () => { throw new TypeError("fetch failed"); }],
];

/** Answer every request whose decoded URL matches `match` with `fault`. */
function failOn(match: RegExp, fault: Fault): void {
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (match.test(decodeURIComponent(url)) ? fault() : real(url, init)));
}

const TOOLS: Files = {
  "skills/kit/SKILL.md": SKILL_MD,
  "skills/kit/references/a.md": "# A\n",
  "skills/fine/SKILL.md": SKILL_MD.replace("name: kit", "name: fine"),
  "commands/go.md": "# Go\n\nSay hello.\n",
  "SKILL.md": SKILL_MD.replace("Notes.", "Root."),
};
const MARKETPLACE: Files = { ".claude-plugin/marketplace.json": JSON.stringify({ name: "x", plugins: [{ name: "mine", source: "./plugins/mine", version: "1.0.0" }] }) };

describe.each(FAULTS)("%s", (label, fault) => {
  const refuses = async (match: RegExp, run: () => Promise<unknown>) => {
    failOn(match, fault);
    expect(await p.exitCode(run)).toBe(1);
    expect(snapshot(p.project)).toEqual([]);
    if (/403|429/.test(label)) expect(p.output.join("\n")).toMatch(/rate limit/i);
  };

  it.each([
    ["marketplace.json", /raw.*marketplace\.json/],
    ["the skills listing", /contents\/plugins\/tools\/skills\?/],
    ["the commands listing", /contents\/plugins\/tools\/commands/],
    ["one SKILL.md", /raw.*skills\/kit\/SKILL\.md/],
    ["one command", /raw.*commands\/go\.md/],
    ["a skill folder listing", /git\/trees\/.*skills\/kit/],
  ])("on %s refuses --repo --plugin whole", async (_what, match) => {
    p.network({ repos: [pluginRepo({ tools: TOOLS })] });
    await refuses(match, addPlugin);
  });

  it("on the flat-layout SKILL.md refuses --repo --plugin whole", async () => {
    p.network({ repos: [pluginRepo({ tools: { "SKILL.md": SKILL_MD, "commands/go.md": "# Go\n" } })] });
    await refuses(/raw.*plugins\/tools\/SKILL\.md/, addPlugin);
  });

  it("on the plugins/<name> probe is not reported as a missing plugin", async () => {
    p.network({ repos: [skillRepo({ "plugins/tools/skills/kit/SKILL.md": SKILL_MD })] });
    await refuses(/contents\/plugins\/tools\?/, addPlugin);
    expect(p.output.join("\n")).not.toContain("no plugins/tools/ folder");
  });

  it.each([
    ["the skills listing", /contents\/plugins\/tools\/skills\?/],
    ["one SKILL.md", /raw.*skills\/kit\/SKILL\.md/],
  ])("on %s refuses a marketplace plugin whole", async (_what, match) => {
    p.network({ repos: [pluginRepo({ tools: TOOLS })] });
    await refuses(match, () => add(SPEC));
  });

  it("on every marketplace.json read never falls back to plain skill discovery", async () => {
    p.network({ repos: [pluginRepo({ tools: TOOLS })] });
    await refuses(/marketplace\.json/, () => add(SPEC));
  }, 15_000);

  it("on the repo listing refuses owner/repo and owner/repo/skill", async () => {
    p.network({ repos: [skillRepo({ "SKILL.md": SKILL_MD, "skills/kit/SKILL.md": SKILL_MD })] });
    await refuses(/git\/trees\/[^:]*\?recursive/, () => add(SPEC));
    await refuses(/git\/trees\/[^:]*\?recursive/, () => add(`${SPEC}/kit`));
  });

  it("on the first candidate path never installs the second", async () => {
    p.network({ repos: [skillRepo({ "skills/kit/SKILL.md": SKILL_MD, "kit/SKILL.md": SKILL_MD })] });
    await refuses(/raw.*skills\/kit\/SKILL\.md/, () => add(SPEC, { skill: "kit" }));
  });

  it("on the approved commit never installs the branch", async () => {
    const approved = "9".repeat(40);
    const repo = skillRepo({ "skills/kit/SKILL.md": SKILL_MD });
    repo.commits[approved] = { "skills/kit/SKILL.md": SKILL_MD.replace("before", "after") };
    const version = { version: "1.0.0", gitSha: approved, bundleHash: folderTreeHash(repo.commits[approved], "skills/kit") };
    p.network({ repos: [repo], registryDown: false, registry: { [`${SPEC}/kit`]: [version] } });
    await refuses(/raw.*9{40}.*SKILL\.md/, () => add(SPEC));
    await refuses(/raw.*9{40}.*SKILL\.md/, () => add(`${SPEC}/kit`));
  });

  it("on the recorded path keeps the installed skill, its lock entry and never takes the root skill", async () => {
    p.network({ repos: [skillRepo({ "skills/kit/SKILL.md": SKILL_MD, "SKILL.md": SKILL_MD.replace("Notes.", "Root.") })] });
    expect(await p.exitCode(() => add(`${SPEC}/kit`))).toBe(0);
    const before = snapshot(p.project);
    const entry = p.lockedSkills().kit;
    failOn(/raw.*skills\/kit\/SKILL\.md/, fault);
    expect(await p.exitCode(() => update())).toBe(1);
    expect(snapshot(join(p.project, ".claude"))).toEqual(before.filter((l) => l.startsWith(".claude/")).map((l) => l.slice(".claude/".length)));
    expect(p.lockedSkills().kit).toEqual(entry);
  });
});

it("one unread skill of several is not installed ungated by a second read", async () => {
  p.network({ repos: [skillRepo({ "skills/kit/SKILL.md": SKILL_MD, "skills/fine/SKILL.md": SKILL_MD })] });
  let first = true;
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (first && url.endsWith(`/${HEAD}/skills/kit/SKILL.md`)) { // after the description reads, at the branch
      first = false;
      throw new TypeError("fetch failed");
    }
    return real(url, init);
  });
  expect(await p.exitCode(() => add(SPEC))).toBe(1);
  expect(existsSync(skill("kit"))).toBe(false);
  expect(existsSync(skill("fine"))).toBe(true);
  expect(Object.keys(p.lockedSkills())).toEqual(["fine"]);
});

it("an agent file that cannot be read fails the skill when its path is unknown", async () => {
  p.network({ repos: [skillRepo({ "skills/kit/SKILL.md": SKILL_MD })] });
  const raw = `https://raw.githubusercontent.com/${SPEC}/${HEAD}/skills/kit`;
  vi.doMock("../../discovery/github-tree.js", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    discoverSkills: async () => [{ name: "kit", rawUrl: `${raw}/SKILL.md`, agentRawUrls: { "agents/a.md": `${raw}/agents/a.md` } }],
  }));
  try {
    failOn(/agents\/a\.md/, answer(500));
    expect(await p.exitCode(() => add(SPEC))).toBe(1);
    expect(snapshot(p.project)).toEqual([]);
  } finally {
    vi.doUnmock("../../discovery/github-tree.js");
  }
});

it("--all --force refuses when the plugins/ folder cannot be listed", async () => {
  p.network({ repos: [pluginRepo({ tools: TOOLS })] });
  failOn(/contents\/plugins$/, answer(403));
  expect(await p.exitCode(() => add(SPEC, { force: true }))).toBe(1);
  expect(snapshot(p.project)).toEqual([]);
});

describe("a real 404 still means absent", () => {
  it("a flat-layout plugin installs through both plugin paths", async () => {
    p.network({ repos: [pluginRepo({ tools: { "SKILL.md": SKILL_MD } })] });
    expect(await p.exitCode(addPlugin)).toBe(0);
    expect(existsSync(skill("tools"))).toBe(true);
    p.dispose();
    p = new LinkedProject();
    p.network({ repos: [pluginRepo({ tools: { "SKILL.md": SKILL_MD } })] });
    expect(await p.exitCode(() => add(SPEC))).toBe(0);
    expect(existsSync(skill("tools"))).toBe(true);
  });

  it("a skill at <name>/SKILL.md is found after skills/<name> is not", async () => {
    p.network({ repos: [skillRepo({ "kit/SKILL.md": SKILL_MD })] });
    expect(await p.exitCode(() => add(SPEC, { skill: "kit" }))).toBe(0);
    expect(existsSync(skill("kit"))).toBe(true);
  });
});

describe("a plugin entry in a project lock", () => {
  it("is not rewritten by update; the reinstall command is printed", async () => {
    p.network({ repos: [pluginRepo({ tools: TOOLS })] });
    expect(await p.exitCode(addPlugin)).toBe(0);
    p.write(join(p.work, "local"), MARKETPLACE);
    p.write(join(p.work, "local", "plugins", "mine"), { "SKILL.md": SKILL_MD });
    expect(await p.exitCode(() => add("", { pluginDir: join(p.work, "local"), plugin: "mine" }))).toBe(0);
    const files = snapshot(join(p.project, ".claude"));
    const locked = p.lockedSkills();
    expect(await p.exitCode(() => update())).toBe(0);
    expect(snapshot(join(p.project, ".claude"))).toEqual(files);
    expect(p.lockedSkills()).toEqual(locked);
    expect(p.output.join("\n")).toContain(`vskill install ${SPEC} --plugin tools`);
    expect(p.output.join("\n")).toContain("--plugin mine");
    expect(p.output.join("\n")).not.toContain("--global");
  });
});

it("an unsafe path in a new version is refused before SKILL.md is written", async () => {
  const repo = skillRepo({ "skills/kit/SKILL.md": SKILL_MD, "skills/kit/references/old.md": "# Old\n" });
  p.network({ repos: [repo] });
  expect(await p.exitCode(() => add(`${SPEC}/kit`))).toBe(0);
  const files = snapshot(join(p.project, ".claude"));
  const entry = p.lockedSkills().kit;
  repo.commits[HEAD] = { "skills/kit/SKILL.md": SKILL_MD.replace("before", "after"), "skills/kit/references/aux.md": "# Aux\n" };
  expect(await p.exitCode(() => update())).toBe(1);
  expect(snapshot(join(p.project, ".claude"))).toEqual(files);
  expect(p.lockedSkills().kit).toEqual(entry);
  expect(readFileSync(skill("kit"), "utf8")).toContain("before");
});
