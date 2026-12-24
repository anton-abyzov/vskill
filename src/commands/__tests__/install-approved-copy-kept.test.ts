// 1996: what the registry approved is replaced only with the user's consent,
// also when it no longer lists the skill; a plugin install that fails partway,
// a removal and an older entry leave no entry VERIFIED for files it lacks.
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
const SECOND = `second-owner/${REPO}`;
const APPROVED = "9".repeat(40);
const base = { yes: true, agent: ["claude-code"], copy: true };
const add = async (source: string, opts: object = {}) => (await import("../add.js")).addCommand(source, { ...base, ...opts } as never);
const addPlugin = (opts: object = {}) => add("tools", { repo: SPEC, plugin: "tools", ...opts });
const remove = async (name: string, opts: object = {}) => (await import("../remove.js")).removeCommand(name, { force: true, ...opts } as never);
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
const repoAt = (approved: Files, head: Files): FakeRepo => ({ ...skillRepo(head), commits: { [HEAD]: head, [APPROVED]: approved } });
const second = (repo: FakeRepo): FakeRepo => ({ ...repo, owner: "second-owner" });

/** A new process: nothing cached. */
function online(repos: FakeRepo[], registry: Record<string, FakeRegistryVersion[]> = {}, skills?: Record<string, { repoUrl: string; skillPath: string }>): void {
  vi.resetModules();
  p.network({ repos, registryDown: false, registry, ...(skills ? { skills } : {}) });
}
const approvedOnline = () => online([repoAt(A, B)], { [ID]: version(A) });
async function verified(): Promise<ReturnType<typeof state>> {
  approvedOnline();
  expect(await run(() => add(ID)), out()).toBe(0);
  expect(entry().tier).toBe("VERIFIED");
  approvedOnline();
  return state();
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


describe("a skill verified-skill.com no longer lists", () => {
  /** The registry's answer now: 404, or a skill with no versions. */
  const ANSWERS: Array<[string, Record<string, FakeRegistryVersion[]>]> = [["404", {}], ["an empty list", { [ID]: [] }]];

  it.each(ANSWERS)("%s: update keeps the approved copy, exits 1 and says how to go on", async (_what, registry) => {
    const before = await verified();
    for (const opts of [{}, { allowUnverified: true }]) {
      online([repoAt(A, B)], registry);
      p.output.length = 0;
      expect(await run(() => update(opts))).toBe(1);
      expect(state()).toEqual(before);
      expect(out()).toContain(`no longer lists ${ID}`);
      expect(out()).toContain("vskill remove kit");
      expect(out()).toContain(`vskill install ${ID} --allow-unverified`);
    }
  });

  it.each(ANSWERS)("%s: add keeps the approved copy; --allow-unverified takes the branch as UNSCANNED", async (_what, registry) => {
    const before = await verified();
    for (const source of [ID, SPEC]) {
      for (const opts of [{}, { force: true }]) {
        online([repoAt(A, B)], registry);
        p.output.length = 0;
        expect(await run(() => add(source, opts)), source).toBe(1);
        expect(state()).toEqual(before);
        expect(out()).toContain(`no longer lists ${ID}`);
        expect(out()).toContain(`vskill install ${ID} --allow-unverified`);
      }
    }
    online([repoAt(A, B)], registry);
    expect(await run(() => add(ID, { allowUnverified: true })), out()).toBe(0);
    expect(text()).toContain("Branch.");
    expect(entry().tier).toBe("UNSCANNED");
  });

  it.each(ANSWERS)("%s: a repository install takes the branch with --allow-unverified", async (_what, registry) => {
    await verified();
    online([repoAt(A, B)], registry);
    expect(await run(() => add(SPEC, { allowUnverified: true })), out()).toBe(0);
    expect(text()).toContain("Branch.");
    expect(entry().tier).toBe("UNSCANNED");
  });

  it.each([...ANSWERS.map(([what, registry]) => [what, registry, RECORD] as const), ["the skill record is gone too", {}, {}] as const])(
    "%s: Studio keeps the approved copy", async (_what, registry, record) => {
      const before = await verified();
      for (const id of [ID, `${ID}@1.0.0`]) {
        online([repoAt(A, B)], registry, record);
        const answer = await studio(id);
        expect(answer).toContain(`no longer lists ${ID}`);
        expect(answer).toContain("--allow-unverified");
        expect(state()).toEqual(before);
      }
    });

  it("a user-level copy: the message names the user level", async () => {
    approvedOnline();
    expect(await run(() => add(ID, { global: true })), out()).toBe(0);
    online([repoAt(A, B)], {});
    expect(await run(() => update({ global: true }))).toBe(1);
    expect(read(join(p.home, ".claude", "skills", "kit", "SKILL.md"))).toContain("Approved.");
    expect(out()).toContain(`vskill install ${ID} --global --allow-unverified`);
  });

  it.each(ANSWERS)("%s: a skill that was never approved follows its branch in update, add and Studio", async (_what, registry) => {
    const repo = skillRepo(A);
    online([repo], registry, RECORD);
    expect(await run(() => add(ID)), out()).toBe(0);
    expect(entry().tier).toBe("UNSCANNED");
    const steps: Array<[string, () => Promise<unknown>]> = [["Two.", () => update()], ["Three.", () => add(ID)], ["Four.", () => studio(ID)]];
    for (const [body, step] of steps) {
      repo.commits[HEAD] = { "skills/kit/SKILL.md": named("kit", body) };
      online([repo], registry, RECORD);
      expect(await run(step), out()).toBe(0);
      expect(text()).toContain(body);
    }
  });

  it("removing the approved copy first is the other way on", async () => {
    await verified();
    online([repoAt(A, B)], {});
    expect(await run(() => remove("kit")), out()).toBe(0);
    expect(existsSync(at("kit"))).toBe(false);
    expect(await run(() => add(ID)), out()).toBe(0);
    expect(entry().tier).toBe("UNSCANNED");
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

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a plugin install that fails partway", () => {
  const PLUGIN: Files = { "skills/kit/SKILL.md": named("kit", "Plugin."), "skills/two/SKILL.md": named("two") };

  it("takes VERIFIED from the skill it replaced, and update writes that skill again", async () => {
    await verified();
    p.write(p.project, { ".claude/skills/two/mine.md": "mine" });
    online([pluginRepo({ tools: PLUGIN })]);
    expect(await readOnly(at("two"), () => add(SPEC, { allowUnverified: true }))).toBe(1);
    expect(text()).toContain("Plugin.");
    expect(entry()).toMatchObject({ tier: "UNSCANNED", stale: { agents: ["*"] } });
    expect(Object.keys(p.lockedSkills())).toEqual(["kit"]);
    expect(out()).toContain("recorded as UNSCANNED now");
    approvedOnline();
    expect(await run(() => update()), out()).toBe(0);
    expect(text()).toContain("Approved.");
    expect(entry().tier).toBe("VERIFIED");
  });

  it("keeps the skill VERIFIED when the plugin's copy of it is approved, or nothing was written", async () => {
    await verified();
    const before = p.lockedSkills();
    p.write(p.project, { ".claude/skills/a/mine.md": "mine", ".claude/skills/two/mine.md": "mine" });
    pluginOnline({ "skills/a/SKILL.md": named("a"), ...PLUGIN });
    expect(await readOnly(at("a"), () => add(SPEC))).toBe(1);
    expect(text()).toContain("Approved.");
    expect(p.lockedSkills()).toEqual(before);
    pluginOnline(PLUGIN);
    expect(await readOnly(at("two"), () => add(SPEC))).toBe(1);
    expect(text()).toContain("Plugin.");
    expect(p.lockedSkills()).toEqual(before);
  });

  it.each([["marketplace", (opts: object) => add(SPEC, opts), "two"], ["--repo --plugin", (opts: object) => addPlugin(opts), "tools/two"]] as const)(
    "takes VERIFIED from the plugin's own earlier entry (%s)", async (_what, install, folder) => {
      pluginOnline(PLUGIN);
      expect(await run(() => install({})), out()).toBe(0);
      expect(entry("tools").tier).toBe("VERIFIED");
      online([pluginRepo({ tools: { "skills/kit/SKILL.md": named("kit", "Newer."), "skills/two/SKILL.md": named("two", "Newer.") } })]);
      chmodSync(at(...folder.split("/"), "SKILL.md"), 0o444);
      expect(await readOnly(at(...folder.split("/")), () => install({ allowUnverified: true }))).toBe(1);
      expect(entry("tools").tier).toBe("UNSCANNED");
    });

  it("takes VERIFIED when one agent's copy is left half replaced (--repo --plugin)", async () => {
    const both = { agent: ["claude-code", "cursor"] };
    pluginOnline(PLUGIN);
    expect(await run(() => addPlugin(both)), out()).toBe(0);
    pluginOnline(PLUGIN);
    expect(await run(() => addPlugin(both)), out()).toBe(0);
    expect(entry("tools").tier).toBe("VERIFIED");
    pluginOnline({ "skills/kit/SKILL.md": named("kit", "Newer."), "skills/two/SKILL.md": named("two", "Newer.") });
    const two = join(p.project, ".agents", "skills", "tools", "two");
    chmodSync(join(two, "SKILL.md"), 0o444);
    expect(await readOnly(two, () => addPlugin(both))).toBe(1);
    expect(read(at("tools", "two", "SKILL.md"))).toContain("Newer.");
    expect(read(join(two, "SKILL.md"))).not.toContain("Newer.");
    expect(entry("tools").tier).toBe("UNSCANNED");
  });

  it("takes VERIFIED from the entry a local plugin folder half replaced", async () => {
    pluginOnline(PLUGIN);
    expect(await run(() => addPlugin()), out()).toBe(0);
    expect(entry("tools").tier).toBe("VERIFIED");
    p.write(join(p.work, "local", "plugins", "tools"), { "SKILL.md": named("tools", "Local.") });
    expect(await readOnly(at("tools", "two"), () => add("", { pluginDir: join(p.work, "local"), plugin: "tools" }))).toBe(1);
    expect(entry("tools").tier).toBe("UNSCANNED");
  });
});

describe("removing a skill whose folder another entry names", () => {
  async function both(): Promise<ReturnType<typeof state>> {
    const repo = pluginOnline({ "skills/kit/SKILL.md": named("kit"), "skills/two/SKILL.md": named("two") });
    expect(await run(() => add(SPEC)), out()).toBe(0);
    const registry = { [ID]: version(repo.commits[HEAD], "plugins/tools/skills/kit", HEAD) };
    online([repo], registry);
    expect(await run(() => add(`https://github.com/${SPEC}/tree/main/plugins/tools/skills/kit`)), out()).toBe(0);
    expect(Object.keys(p.lockedSkills()).sort()).toEqual(["kit", "tools"]);
    return state();
  }

  it.each([[{}], [{ local: true }], [{ json: true }]])("is refused with nothing changed (%j)", async (opts) => {
    const before = await both();
    expect(await run(() => remove("kit", opts))).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toContain("also belongs to tools");
  });

  it("works once the other entry is gone", async () => {
    await both();
    expect(await run(() => remove("tools")), out()).toBe(0);
    expect(await run(() => remove("kit")), out()).toBe(0);
    expect(existsSync(at("kit"))).toBe(false);
    expect(p.lockedSkills()).toEqual({});
  });
});

it("a flat plugin whose SKILL.md answers 404 on its second read keeps the installed skill", async () => {
  const files: Files = { "SKILL.md": named("tools"), "commands/go.md": "# Go\n\nSay hello.\n" };
  online([pluginRepo({ tools: files })]);
  expect(await run(() => addPlugin({ allowUnverified: true })), out()).toBe(0);
  const before = state();
  expect(existsSync(at("tools", "SKILL.md"))).toBe(true);
  online([pluginRepo({ tools: files })]);
  const real = globalThis.fetch;
  let reads = 0;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
    /raw\..*plugins\/tools\/SKILL\.md$/.test(String(url)) && ++reads > 1 ? new Response("404: Not Found", { status: 404 }) : real(url, init));
  expect(await run(() => addPlugin({ allowUnverified: true }))).toBe(1);
  expect(reads).toBe(2);
  expect(state()).toEqual(before);
});

describe("an older marketplace entry that lists neither skills nor files", () => {
  const older = (files: Files) => {
    p.lock({ tools: { source: `marketplace:${SECOND}#tools`, marketplace: "x" } });
    p.write(p.project, files);
  };

  it.each([["add", () => add(ID)], ["Studio", () => studio(ID)]] as const)("%s over an existing folder takes its VERIFIED, also with an approved copy", async (_what, install) => {
    older({ ".claude/skills/kit/SKILL.md": named("kit", "Old plugin.") });
    online([repoAt(A, B)], { [ID]: version(A) }, RECORD);
    expect(await run(install), out()).toBe(0);
    expect(text()).toContain("Approved.");
    expect(entry().tier).toBe("VERIFIED");
    expect(entry("tools").tier).toBe("UNSCANNED");
  });

  it("a new folder leaves it VERIFIED", async () => {
    older({ ".claude/skills/other/SKILL.md": named("other") });
    approvedOnline();
    expect(await run(() => add(ID)), out()).toBe(0);
    expect(entry("tools").tier).toBe("VERIFIED");
  });

  it("the folder named like the plugin is still refused to another source", async () => {
    older({ ".claude/skills/tools/SKILL.md": named("tools") });
    const before = state();
    const files: Files = { "skills/tools/SKILL.md": named("tools", "Other.") };
    online([pluginRepo({ more: files })]);
    expect(await run(() => add(SPEC))).toBe(1);
    expect(state()).toEqual(before);
  });
});
