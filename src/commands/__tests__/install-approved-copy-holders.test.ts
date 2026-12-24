// 1996: an approved copy is kept whichever lock entry holds it; a write that
// fails partway leaves no entry VERIFIED or up to date; entries that name each
// other's folders are removed together, and only when both are named.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { folderTreeHash, type FakeRegistryVersion, type FakeRepo } from "./helpers/fake-network.js";
import { HEAD, LinkedProject, OWNER, pluginRepo, REPO, SKILL_MD, skillRepo, snapshot, type Files } from "./helpers/linked-project.js";

vi.mock("../../lib/keychain.js", () => ({
  getDefaultKeychain: () => ({ getGitHubToken: () => null, getVskillToken: () => null }),
}));
vi.mock("../../agents/agents-registry.js", async (original) => {
  const { AGENTS: list } = await import("./helpers/linked-project.js");
  return { ...(await original<object>()), detectInstalledAgents: async () => list };
});
vi.mock("../../blocklist/blocklist.js", () => ({
  checkInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false, checked: "live" }),
  checkLocalInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false, checked: "live" }),
}));

let p: LinkedProject;
beforeEach(() => {
  vi.resetModules();
  p = new LinkedProject();
  for (const name of ["VSKILL_GITHUB_TOKEN", "VSKILL_TEST_GITHUB_PAT", "VSKILL_TEST_PRIVATE_GITHUB_PAT", "GITHUB_TOKEN", "GH_TOKEN"]) vi.stubEnv(name, "");
  vi.stubEnv("VSKILL_NO_GH_CLI", "1");
  vi.stubEnv("VSKILL_VISIBILITY_CACHE", "0");
});
afterEach(() => p.dispose());

const SPEC = `${OWNER}/${REPO}`;
const ID = `${SPEC}/kit`;
const APPROVED = "9".repeat(40);
const base = { yes: true, agent: ["claude-code"], copy: true };
const add = async (source: string, opts: object = {}) => (await import("../add.js")).addCommand(source, { ...base, ...opts } as never);
const remove = async (name: string | string[], opts: object = {}) => (await import("../remove.js")).removeCommand(name, { force: true, ...opts } as never);
const update = async (opts: object = {}) => (await import("../update.js")).updateCommand(undefined, opts as never);
const run = async (what: () => Promise<unknown>): Promise<number> => {
  process.exitCode = 0;
  const code = await p.exitCode(what);
  process.exitCode = 0;
  return code;
};
const at = (...parts: string[]) => join(p.project, ".claude", "skills", ...parts);
const read = (path: string) => readFileSync(path, "utf8");
const text = (name = "kit") => read(at(name, "SKILL.md"));
const named = (name: string, body = "Notes.") => SKILL_MD.replace("name: kit", `name: ${name}`).replace("Notes.", body);
const out = () => p.output.join("\n");
type Entry = { tier: string; agents?: string[]; files?: string[]; source: string; sourceCommitSha?: string; stale?: { agents: string[]; files: string[] } };
const entry = (name = "kit") => p.lockedSkills()[name] as unknown as Entry;
const state = () => ({ files: snapshot(p.project).filter((f) => !f.startsWith("vskill.lock")), skills: p.lockedSkills() });

const version = (files: Files, dir = "skills/kit", gitSha = APPROVED): FakeRegistryVersion[] => [{ version: "1.0.0", gitSha, bundleHash: folderTreeHash(files, dir) }];
const A: Files = { "skills/kit/SKILL.md": named("kit", "Approved.") };
const B: Files = { "skills/kit/SKILL.md": named("kit", "Branch.") };

/** A new process: nothing cached. */
function online(repos: FakeRepo[], registry: Record<string, FakeRegistryVersion[]> = {}, skills?: Record<string, { repoUrl: string; skillPath: string }>): void {
  vi.resetModules();
  p.network({ repos, registryDown: false, registry, ...(skills ? { skills } : {}) });
}
/** A plugin at HEAD whose skills are all approved there. */
function pluginOnline(files: Files, more: FakeRepo[] = [], registry: Record<string, FakeRegistryVersion[]> = {}): FakeRepo {
  const repo = pluginRepo({ tools: files });
  const names = [...new Set(Object.keys(files).flatMap((f) => /^skills\/([^/]+)\//.exec(f)?.[1] ?? []))];
  online([repo, ...more], { ...Object.fromEntries(names.map((n) => [`${SPEC}/${n}`, version(repo.commits[HEAD], `plugins/tools/skills/${n}`, HEAD)])), ...registry });
  return repo;
}
async function studio(identifier: string, agentIds = ["claude-code"]): Promise<string> {
  const { __test__ } = await import("../../eval-server/install-skill-routes.js");
  const job = (await __test__.runRemoteInstallJob({ identifier, agentIds, scope: "project", projectRoot: p.project })) as unknown as { done: boolean; pastEvents: unknown[] };
  await vi.waitFor(() => { if (!job.done) throw new Error("running"); }, { timeout: 10_000 });
  return JSON.stringify(job.pastEvents.at(-1));
}
const RECORD = { [ID]: { repoUrl: `https://github.com/${SPEC}`, skillPath: "skills/kit/SKILL.md" } };

type Answer = [string, (url: string) => Response | null];
const versions = (status: number, body: object) => (url: string) => (/verified-skill\.com.*\/versions(\?|$)/.test(url) ? Response.json(body, { status }) : null);
/** Answers that name no approved version. */
const ANSWERS: Answer[] = [
  ["404", versions(404, { error: "not found" })],
  ["an empty list", versions(200, { versions: [] })],
  ["500", versions(500, {})],
  ["429", versions(429, {})],
  ["403 on the repository record", (url) => (url.endsWith(`api.github.com/repos/${SPEC}`) ? Response.json({ message: "Forbidden" }, { status: 403 }) : null)],
];
const LISTED = ANSWERS.slice(0, 2);
/** The branch has moved on, and the registry or GitHub gives `answer`. */
function answering(answer: Answer[1], head: Files = B): void {
  online([skillRepo(head)], {}, RECORD);
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => answer(decodeURIComponent(String(url))) ?? real(url, init));
}
const PLUGIN: Files = { "skills/kit/SKILL.md": named("kit", "Plugin."), "skills/two/SKILL.md": named("two") };
const pluginKitPath = "plugins/tools/skills/kit";
async function pluginHolds(): Promise<ReturnType<typeof state>> {
  pluginOnline(PLUGIN);
  expect(await run(() => add(SPEC)), out()).toBe(0);
  expect(entry("tools").tier).toBe("VERIFIED");
  return state();
}

describe("a skill folder a VERIFIED plugin of the same repository holds", () => {
  it.each(ANSWERS)("%s: add, a repository install and Studio leave it as it is", async (_what, answer) => {
    const before = await pluginHolds();
    for (const [how, install] of [["add", () => add(ID)], ["repository", () => add(SPEC)], ["force", () => add(ID, { force: true })]] as const) {
      answering(answer);
      expect(await run(install), how).toBe(1);
      expect(state(), how).toEqual(before);
    }
    answering(answer);
    expect(await studio(ID)).toMatch(/no longer lists|approved version is unknown|does not confirm/);
    expect(state()).toEqual(before);
  });

  it.each(LISTED)("%s: the message names the plugin, and --allow-unverified takes the branch", async (_what, answer) => {
    for (const source of [ID, SPEC]) {
      await pluginHolds();
      answering(answer);
      p.output.length = 0;
      expect(await run(() => add(ID))).toBe(1);
      expect(out()).toContain("it belongs to tools");
      expect(out()).toContain("vskill remove tools");
      answering(answer);
      expect(await run(() => add(source, { allowUnverified: true })), out()).toBe(0);
      expect(text()).toContain("Branch.");
      expect(entry().tier).toBe("UNSCANNED");
      expect(entry("tools").tier).toBe("UNSCANNED");
      expect(await run(() => remove(["kit", "tools"])), out()).toBe(0);
    }
  });

  it("the approved version still installs over it, and the plugin stays VERIFIED", async () => {
    await pluginHolds();
    const repo = pluginRepo({ tools: PLUGIN });
    const approved = repo.commits[HEAD];
    online([{ ...repo, commits: { [HEAD]: B, [APPROVED]: approved } }], { [ID]: version(approved, pluginKitPath) },
      { [ID]: { repoUrl: `https://github.com/${SPEC}`, skillPath: `${pluginKitPath}/SKILL.md` } });
    await studio(ID);
    expect(text()).toContain("Plugin.");
    expect(entry().tier).toBe("VERIFIED");
    expect(entry("tools").tier).toBe("VERIFIED");
  });

  it.each(ANSWERS)("%s: update of a skill that was never approved leaves the plugin's copy", async (_what, answer) => {
    online([skillRepo(A)]);
    expect(await run(() => add(ID)), out()).toBe(0);
    const before = await pluginHolds();
    expect(entry().tier).toBe("UNSCANNED");
    answering(answer);
    expect(await run(() => update({ allowUnverified: true }))).toBe(1);
    expect(state()).toEqual(before);
  });

  it("a skill of the same repository the plugin does not hold installs and updates", async () => {
    await pluginHolds();
    const fine = (body: string): Files => ({ "skills/fine/SKILL.md": named("fine", body) });
    answering(LISTED[0][1], fine("One."));
    expect(await run(() => add(`${SPEC}/fine`)), out()).toBe(0);
    answering(LISTED[0][1], fine("Two."));
    expect(await run(() => update()), out()).toBe(0);
    expect(text("fine")).toContain("Two.");
    expect(entry("tools").tier).toBe("VERIFIED");
  });

  it("an older plugin entry that lists nothing counts only for a skill without an entry", async () => {
    const older = { source: `marketplace:${SPEC}#tools`, marketplace: "x" };
    p.lock({ tools: older });
    p.write(p.project, { ".claude/skills/kit/SKILL.md": named("kit", "Old.") });
    const before = state();
    answering(LISTED[0][1]);
    expect(await run(() => add(ID))).toBe(1);
    expect(state()).toEqual(before);
    p.lock({ tools: older, kit: { source: `github:${SPEC}`, sourceSkillPath: "skills/kit/SKILL.md", tier: "UNSCANNED", agents: ["claude-code"], files: ["SKILL.md"] } });
    answering(LISTED[0][1]);
    expect(await run(() => update()), out()).toBe(0);
    expect(text()).toContain("Branch.");
  });
});

describe.each([
  ["marketplace", () => add(SPEC)],
  ["--repo --plugin", () => add("kit", { repo: SPEC, plugin: "kit" })],
] as const)("a VERIFIED plugin named like the skill (%s)", (_kind, install) => {
  it.each(ANSWERS)("%s: add, a repository install and Studio leave it as it is", async (_what, answer) => {
    const repo = pluginRepo({ kit: { "skills/kit/SKILL.md": named("kit", "Plugin.") } });
    online([repo], { [ID]: version(repo.commits[HEAD], "plugins/kit/skills/kit", HEAD) });
    expect(await run(install), out()).toBe(0);
    expect(entry().tier).toBe("VERIFIED");
    const before = state();
    for (const how of [() => add(ID), () => add(SPEC)]) {
      answering(answer);
      expect(await run(how)).toBe(1);
      expect(state()).toEqual(before);
    }
    answering(answer);
    await studio(ID);
    expect(state()).toEqual(before);
  });
});

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a single skill whose write fails partway", () => {
  const NEXT = "8".repeat(40);
  const one: Files = { ...A, "skills/kit/references/a.md": "# One\n" };
  const two: Files = { "skills/kit/SKILL.md": named("kit", "Two."), "skills/kit/references/a.md": "# Two\n" };
  const serve = (next: boolean) => online(
    [{ ...skillRepo(two), commits: { [HEAD]: two, [APPROVED]: one, [NEXT]: two } }],
    { [ID]: [...(next ? [{ ...version(two, "skills/kit", NEXT)[0], version: "1.0.1" }] : []), ...version(one)] }, RECORD,
  );
  /** Run `what` while the files of `dir` can be neither changed nor removed. */
  async function frozen(dir: string, file: string, what: () => Promise<unknown>): Promise<number> {
    chmodSync(join(dir, file), 0o444);
    chmodSync(dir, 0o555);
    try {
      return await run(what);
    } finally {
      chmodSync(dir, 0o755);
      chmodSync(join(dir, file), 0o644);
    }
  }
  async function installed(opts: object = {}): Promise<void> {
    serve(false);
    expect(await run(() => add(ID, opts)), out()).toBe(0);
    expect(entry().tier).toBe("VERIFIED");
  }
  const TREE = `https://github.com/${SPEC}/tree/main/skills/kit`;
  const WAYS: Array<[string, boolean, () => Promise<unknown>]> = [
    ["a branch URL", false, () => add(TREE)],
    ["add", true, () => add(ID)],
    ["a repository install", true, () => add(SPEC)],
    ["update", true, () => update()],
    ["Studio", true, () => studio(ID)],
  ];

  it.each(WAYS)("%s: the entry is UNSCANNED and stale, and update writes the skill again", async (how, next, what) => {
    await installed();
    serve(next);
    const code = await frozen(at("kit", "references"), "a.md", what);
    if (how !== "Studio") expect(code).toBe(1); // a Studio job reports the agent instead
    expect(text()).toContain("Two.");
    expect(read(at("kit", "references", "a.md"))).toBe("# One\n");
    expect(entry()).toMatchObject({ tier: "UNSCANNED", stale: { agents: ["*"] } });
    serve(next);
    expect(await run(() => update()), out()).toBe(0);
    expect(text()).toContain(next ? "Two." : "Approved.");
    expect(read(at("kit", "references", "a.md"))).toBe(next ? "# Two\n" : "# One\n");
    expect(entry().tier).toBe("VERIFIED");
    expect(entry().stale).toBeUndefined();
  });

  it.each(WAYS)("%s: a write refused before it changed anything leaves the lockfile as it is", async (_how, next, what) => {
    await installed();
    const before = p.lockedSkills();
    serve(next);
    await frozen(at("kit"), "SKILL.md", what);
    expect(text()).toContain("Approved.");
    expect(p.lockedSkills()).toEqual(before);
  });

  it("an entry that was not VERIFIED is stale too, so update does not call it up to date", async () => {
    const repo = skillRepo(one);
    online([repo]);
    expect(await run(() => add(ID)), out()).toBe(0);
    repo.commits[HEAD] = two;
    online([repo]);
    expect(await frozen(at("kit", "references"), "a.md", () => update())).toBe(1);
    repo.commits[HEAD] = one;
    online([repo]);
    expect(await run(() => update()), out()).toBe(0);
    expect(text()).toContain("Approved.");
    expect(entry().stale).toBeUndefined();
  });

  it("Studio: one agent left half written takes VERIFIED although the other was installed", async () => {
    await installed({ agent: ["claude-code", "cursor"] });
    serve(true);
    await frozen(join(p.project, ".agents", "skills", "kit", "references"), "a.md", () => studio(ID, ["claude-code", "cursor"]));
    expect(text()).toContain("Two.");
    expect(entry()).toMatchObject({ tier: "UNSCANNED", stale: { agents: ["*"] } });
    serve(true);
    expect(await run(() => update()), out()).toBe(0);
    expect(entry().tier).toBe("VERIFIED");
  });

  it("Studio: a plugin that shares the half-written folder loses VERIFIED too", async () => {
    const both = ["claude-code", "cursor"];
    const plugin: Files = { "skills/kit/SKILL.md": named("kit", "Plugin."), "skills/kit/references/a.md": "# One\n" };
    pluginOnline(plugin);
    expect(await run(() => add(SPEC, { agent: both })), out()).toBe(0);
    expect(entry("tools").tier).toBe("VERIFIED");
    serve(true);
    await frozen(join(p.project, ".agents", "skills", "kit", "references"), "a.md", () => studio(ID, both));
    expect(text()).toContain("Two.");
    expect(entry().tier).toBe("UNSCANNED");
    expect(entry("tools").tier).toBe("UNSCANNED");
  });
});

describe("entries that name each other's folders", () => {
  beforeEach(() => {
    p.lock({ x: { source: `marketplace:${SPEC}#x`, skills: ["y"] }, y: { source: `marketplace:${SPEC}#y`, skills: ["x"] } });
    p.write(p.project, { ".claude/skills/x/SKILL.md": named("x"), ".claude/skills/y/SKILL.md": named("y") });
  });

  it("one alone is refused, also with --force, and the message names both", async () => {
    const before = state();
    for (const [name, both] of [["x", "vskill remove x y"], ["y", "vskill remove y x"]]) {
      p.output.length = 0;
      expect(await run(() => remove(name))).toBe(1);
      expect(state()).toEqual(before);
      expect(out()).toContain(both);
    }
  });

  it.each([[{}], [{ local: true }]])("both together are removed (%j)", async (opts) => {
    expect(await run(() => remove(["x", "y"], opts)), out()).toBe(0);
    expect(existsSync(at("x"))).toBe(false);
    expect(existsSync(at("y"))).toBe(false);
    expect(p.lockedSkills()).toEqual({});
  });

  it("a third entry that names one of the folders still stands in the way", async () => {
    p.lock({ x: { source: `marketplace:${SPEC}#x`, skills: ["y"] }, y: { source: `marketplace:${SPEC}#y`, skills: ["x"] }, z: { source: `marketplace:${SPEC}#z`, skills: ["y"] } });
    const before = state();
    expect(await run(() => remove(["x", "y"]))).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toContain("Run vskill remove z first");
  });

  it("a name without an entry removes nothing unless forced", async () => {
    const before = state();
    expect(await run(() => remove(["x", "y", "nothing"], { force: false }))).toBe(1);
    expect(state()).toEqual(before);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("one that cannot be removed keeps the folder it names", async () => {
    expect(await readOnly(at("x"), () => remove(["x", "y"]))).toBe(1);
    expect(existsSync(at("x", "SKILL.md"))).toBe(true);
    expect(existsSync(at("y", "SKILL.md"))).toBe(true);
    expect(Object.keys(p.lockedSkills()).sort()).toEqual(["x", "y"]);
  });
});

/** Run `what` with a folder that refuses writes. */
async function readOnly(dir: string, what: () => Promise<unknown>): Promise<number> {
  chmodSync(dir, 0o555);
  try {
    return await run(what);
  } finally {
    chmodSync(dir, 0o755);
  }
}
