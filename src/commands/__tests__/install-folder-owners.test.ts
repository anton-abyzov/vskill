// 1996: a copy recorded VERIFIED is replaced only by the version the platform
// approved, from the source its entry names. Covers a newest version without
// a full commit, folders two entries share, linked user-level folders, agents
// left with another copy, and the scope chosen at the prompt.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { folderTreeHash, type FakeRegistryVersion, type FakeRepo } from "./helpers/fake-network.js";
import { HEAD, LinkedProject, OWNER, pluginRepo, REPO, SKILL_MD, skillRepo, snapshot, type Files } from "./helpers/linked-project.js";

const prompts = vi.hoisted(() => ({ tty: false }));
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
vi.mock("../../utils/prompts.js", async (original) => ({
  ...(await original<object>()),
  isTTY: () => prompts.tty,
  // Takes everything offered, and the user level for the scope.
  createPrompter: () => ({
    promptCheckboxList: async (items: unknown[]) => items.map((_, i) => i),
    promptChoice: async (question: string) => (/scope/i.test(question) ? 1 : 0),
    promptConfirm: async () => true,
  }),
}));

let p: LinkedProject;
beforeEach(() => {
  vi.resetModules();
  prompts.tty = false;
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
const update = async (opts: object = {}) => (await import("../update.js")).updateCommand(undefined, opts as never);
const run = async (what: () => Promise<unknown>): Promise<number> => {
  process.exitCode = 0;
  const code = await p.exitCode(what);
  process.exitCode = 0;
  return code;
};
const at = (...parts: string[]) => join(p.project, ".claude", "skills", ...parts);
const shared = (...parts: string[]) => join(p.project, ".agents", "skills", ...parts);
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

describe("the newest version names no full approved commit", () => {
  const ROWS: Array<[string, Partial<FakeRegistryVersion>]> = [
    ["synthetic", { gitSha: "synth-abcdef123456" }],
    ["missing", {}],
    ["short", { gitSha: APPROVED.slice(0, 7) }],
    ["full but not approved", { gitSha: HEAD, certTier: "UNSCANNED" }],
  ];
  const withRow = (row: Partial<FakeRegistryVersion>, skills?: typeof RECORD) =>
    online([repoAt(A, B)], { [ID]: [{ version: "1.0.1", ...row }, ...version(A)] }, skills);

  it.each(ROWS)("%s: update and add keep the approved copy and exit 1", async (_what, row) => {
    const before = await verified();
    withRow(row);
    expect(await run(() => update({ allowUnverified: true }))).toBe(1);
    expect(state()).toEqual(before);
    for (const source of [ID, SPEC]) {
      withRow(row);
      expect(await run(() => add(source, { allowUnverified: true })), source).toBe(1);
      expect(state()).toEqual(before);
    }
    expect(out()).toContain("without an approved full commit");
  });

  it.each(ROWS)("%s: Studio installs nothing", async (_what, row) => {
    const before = await verified();
    withRow(row, RECORD);
    expect(await studio(ID)).toContain("approved version is unknown");
    expect(state()).toEqual(before);
  });

  it("a first install reads the branch as unverified content", async () => {
    withRow({ gitSha: "synth-abcdef123456" });
    expect(await run(() => add(ID)), out()).toBe(0);
    expect(text()).toContain("Branch.");
    expect(entry().tier).toBe("UNSCANNED");
  });

  it("an exact version still installs, in the CLI and in Studio", async () => {
    withRow({ gitSha: "synth-abcdef123456" }, RECORD);
    expect(await run(() => add(`${ID}@1.0.0`)), out()).toBe(0);
    expect(entry()).toMatchObject({ tier: "VERIFIED", sourceCommitSha: APPROVED });
    withRow({ gitSha: "synth-abcdef123456" }, RECORD);
    await studio(`${ID}@1.0.0`);
    expect(text()).toContain("Approved.");
    expect(entry().tier).toBe("VERIFIED");
  });

  it("a short commit of an exact version is resolved by GitHub, or refused", async () => {
    const short = APPROVED.slice(0, 7);
    const answer = (sha: string) => {
      online([repoAt(A, B)], { [ID]: [{ ...version(A)[0], gitSha: short }] });
      const real = globalThis.fetch;
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
        String(url).endsWith(`/commits/${short}`) ? Response.json({ sha }) : real(url, init));
    };
    answer(HEAD); // a branch of that name
    expect(await run(() => add(`${ID}@1.0.0`, { allowUnverified: true }))).toBe(1);
    expect(snapshot(p.project)).toEqual([]);
    answer(APPROVED);
    expect(await run(() => add(`${ID}@1.0.0`, { allowUnverified: true })), out()).toBe(0);
    expect(text()).toContain("Approved.");
    expect(entry().sourceCommitSha).toBe(APPROVED);
  });
});

describe("a repository that is gone or private now", () => {
  const answer = (body: object, status: number) => {
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
      /api\.github\.com\/repos\/[^/]+\/[^/]+$/.test(String(url)) ? Response.json(body, { status }) : real(url, init));
  };
  it.each([["404", { message: "Not Found" }, 404], ["private", { default_branch: "main", private: true, visibility: "private" }, 200]])(
    "%s: update and add keep the approved copy and exit 1", async (_what, body, status) => {
      const before = await verified();
      answer(body, status);
      expect(await run(() => update({ allowUnverified: true }))).toBe(1);
      expect(state()).toMatchObject(before); // a private one is also marked so
      approvedOnline();
      answer(body, status);
      expect(await run(() => add(ID, { allowUnverified: true }))).toBe(1);
      expect(state()).toMatchObject(before); // a private one is also marked so
    });
});

it.each([[true], [undefined]])("an older private entry labelled VERIFIED without a bundle hash still updates from its repository (marked %s)", async (sourcePrivate) => {
  p.lock({ kit: { source: `github:${SPEC}`, sourcePrivate, sourceSkillPath: "skills/kit/SKILL.md", agents: ["claude-code"], files: ["SKILL.md"] } });
  p.write(p.project, { ".claude/skills/kit/SKILL.md": named("kit", "Old.") });
  vi.stubEnv("GITHUB_TOKEN", "test-token");
  online([{ ...skillRepo(B), private: true }]);
  expect(await run(() => update()), out()).toBe(0);
  expect(text()).toContain("Branch.");
  expect(entry().tier).toBe("UNSCANNED");
});

it("an older entry labelled VERIFIED whose repository answers 404 is left as it is", async () => {
  await verified();
  const lock = JSON.parse(read(join(p.project, "vskill.lock")));
  delete lock.skills.kit.bundleSha;
  writeFileSync(join(p.project, "vskill.lock"), JSON.stringify(lock));
  const before = state();
  for (let i = 0; i < 2; i++) {
    approvedOnline();
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
      /api\.github\.com\/repos\/[^/]+\/[^/]+$/.test(String(url)) ? Response.json({ message: "Not Found" }, { status: 404 }) : real(url, init));
    expect(await run(() => update())).toBe(1);
    expect(state()).toEqual(before);
  }
});

describe("two entries and one folder", () => {
  const KIT: Files = { "skills/kit/SKILL.md": named("kit", "Plugin.") };

  it.each([["the plugin alone", {}], ["with --force", { force: true }]])("a marketplace plugin does not write over a skill of another repository (%s)", async (_what, opts) => {
    const before = await verified();
    online([second(pluginRepo({ tools: KIT }))]);
    expect(await run(() => add(SECOND, opts))).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toContain("vskill remove kit");
  });

  it("the other plugins of that marketplace still install", async () => {
    await verified();
    online([second(pluginRepo({ tools: KIT, more: { "skills/fine/SKILL.md": named("fine") } }))]);
    expect(await run(() => add(SECOND))).toBe(1);
    expect(text()).toContain("Approved.");
    expect(existsSync(at("fine", "SKILL.md"))).toBe(true);
    expect(Object.keys(p.lockedSkills()).sort()).toEqual(["kit", "more"]);
  });

  it("a skill of another repository does not write over a plugin's folder: CLI, repository URL and Studio", async () => {
    pluginOnline(KIT);
    expect(await run(() => add(SPEC)), out()).toBe(0);
    expect(entry("tools").tier).toBe("VERIFIED");
    const before = state();
    const other = second(skillRepo(B));
    const record = { [`${SECOND}/kit`]: { repoUrl: `https://github.com/${SECOND}`, skillPath: "skills/kit/SKILL.md" } };
    for (const source of [`${SECOND}/kit`, SECOND, `https://github.com/${SECOND}/tree/main/skills/kit`]) {
      online([other]);
      expect(await run(() => add(source)), source).toBe(1);
      expect(state()).toEqual(before);
    }
    online([other], {}, record);
    expect(await studio(`${SECOND}/kit`)).toContain("belongs to tools");
    expect(state()).toEqual(before);
  });

  it("a local plugin folder does not write over a plugin's skill folder", async () => {
    pluginOnline(KIT);
    expect(await run(() => add(SPEC))).toBe(0);
    const before = state();
    p.write(join(p.work, "local", "plugins", "kit"), { "SKILL.md": named("kit", "Local.") });
    expect(await run(() => add("", { pluginDir: join(p.work, "local"), plugin: "kit" }))).toBe(1);
    expect(state()).toEqual(before);
  });

  it("an unapproved skill of the same repository, taken with consent, takes the plugin's VERIFIED", async () => {
    const repo = pluginOnline(KIT);
    expect(await run(() => add(SPEC)), out()).toBe(0);
    online([{ ...repo, marketplace: undefined, commits: { [HEAD]: B } }]);
    expect(await run(() => add(ID, { allowUnverified: true })), out()).toBe(0);
    expect(text()).toContain("Branch.");
    expect(entry("tools").tier).toBe("UNSCANNED");
    expect(out()).toContain("recorded as UNSCANNED now");
  });

  it("an unapproved plugin of the same repository, taken with consent, takes the skill's VERIFIED, and update writes the skill again", async () => {
    await verified();
    const extra: Files = { ...KIT, "skills/kit/extra.md": "# Extra\n" };
    online([pluginRepo({ tools: extra })]);
    expect(await run(() => add(SPEC, { allowUnverified: true })), out()).toBe(0);
    expect(entry()).toMatchObject({ tier: "UNSCANNED", stale: { agents: ["*"], files: ["SKILL.md", "extra.md"] } });
    approvedOnline();
    expect(await run(() => update()), out()).toBe(0);
    expect(text()).toContain("Approved.");
    expect(existsSync(at("kit", "extra.md"))).toBe(false);
    expect(entry()).toMatchObject({ tier: "VERIFIED" });
    expect(entry().stale).toBeUndefined();
  });

  it("update leaves a folder that entries of two sources name as it is", async () => {
    await verified();
    const lock = JSON.parse(read(join(p.project, "vskill.lock")));
    lock.skills.tools = { ...lock.skills.kit, source: `marketplace:${SECOND}#tools`, pluginDir: true, skills: ["kit"], files: ["kit/SKILL.md"] };
    lock.skills.kit.bundleSha = "old";
    writeFileSync(join(p.project, "vskill.lock"), JSON.stringify(lock));
    const before = state();
    expect(await run(() => update())).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toContain("also belongs to tools");
  });

  it("a folder another agent uses does not stand in the way", async () => {
    approvedOnline();
    expect(await run(() => add(ID, { agent: ["cursor"] })), out()).toBe(0);
    online([second(pluginRepo({ tools: KIT }))]);
    expect(await run(() => add(SECOND)), out()).toBe(0);
    expect(read(shared("kit", "SKILL.md"))).toContain("Approved.");
    expect(entry().tier).toBe("VERIFIED");
  });

  it("reinstalling a plugin, and a skill whose folder was removed, still work", async () => {
    for (let i = 0; i < 2; i++) {
      pluginOnline(KIT);
      expect(await run(() => add(SPEC)), out()).toBe(0);
      expect(entry("tools").tier).toBe("VERIFIED");
    }
  });

  it("a plugin named like the skills folder owns the folders it wrote", async () => {
    const repo = pluginRepo({ skills: KIT });
    online([repo], { [ID]: version(repo.commits[HEAD], "plugins/skills/skills/kit", HEAD) });
    expect(await run(() => add("skills", { repo: SPEC, plugin: "skills" })), out()).toBe(0);
    expect(entry("skills").tier).toBe("VERIFIED");
    const before = state();
    online([second(skillRepo(B))]);
    expect(await run(() => add(`${SECOND}/kit`))).toBe(1);
    expect(state()).toEqual(before);
  });
});

describe("a plugin reinstall drops what upstream dropped", () => {
  it("through a linked ~/.claude/skills", async () => {
    const dot = join(p.work, "dotfiles");
    mkdirSync(dot);
    mkdirSync(join(p.home, ".claude"));
    symlinkSync(dot, join(p.home, ".claude", "skills"));
    const opts = { global: true, enable: false };
    pluginOnline({ "skills/one/SKILL.md": named("one"), "skills/one/references/old.md": "# Old\n" });
    expect(await run(() => add(SPEC, opts)), out()).toBe(0);
    expect(existsSync(join(dot, "one", "references", "old.md"))).toBe(true);
    pluginOnline({ "skills/one/SKILL.md": named("one") });
    expect(await run(() => add(SPEC, opts)), out()).toBe(0);
    expect(existsSync(join(dot, "one", "references"))).toBe(false);
    expect(existsSync(join(dot, "one", "SKILL.md"))).toBe(true);
    expect(JSON.parse(read(join(p.home, ".agents", "vskill.lock"))).skills.tools).toMatchObject({ tier: "VERIFIED", files: ["one/SKILL.md"] });
  });

  it("a skill whose SKILL.md is gone while its folder stays (--repo --plugin)", async () => {
    const two: Files = { "skills/one/SKILL.md": named("one"), "skills/two/SKILL.md": named("two"), "skills/two/n.md": "# N\n" };
    pluginOnline(two);
    expect(await run(() => addPlugin()), out()).toBe(0);
    expect(existsSync(at("tools", "two", "SKILL.md"))).toBe(true);
    const { "skills/two/SKILL.md": _gone, ...left } = two;
    pluginOnline(left);
    expect(await run(() => addPlugin()), out()).toBe(0);
    expect(existsSync(at("tools", "two"))).toBe(false);
    expect(entry("tools").files).toEqual(["one/SKILL.md"]);
  });
});

describe("agents with different copies", () => {
  const URL = `https://github.com/${SPEC}/tree/main/skills/kit`;

  it("a branch copy for one agent is not covered by the approved copy of the other", async () => {
    approvedOnline();
    expect(await run(() => add(URL, { agent: ["cursor"] })), out()).toBe(0);
    approvedOnline();
    expect(await run(() => add(ID)), out()).toBe(0);
    expect(read(shared("kit", "SKILL.md"))).toContain("Branch.");
    expect(entry()).toMatchObject({ tier: "VERIFIED", agents: ["claude-code"] });
    expect(out()).toContain("installed for cursor from");
  });

  it("an unapproved earlier copy keeps the entry from VERIFIED until update writes it again", async () => {
    online([skillRepo(B)]);
    expect(await run(() => add(ID, { agent: ["cursor"] })), out()).toBe(0);
    approvedOnline();
    expect(await run(() => add(ID)), out()).toBe(0);
    expect(entry()).toMatchObject({ tier: "UNSCANNED", agents: ["claude-code", "cursor"], stale: { agents: ["cursor"] } });
    approvedOnline();
    expect(await run(() => update()), out()).toBe(0);
    expect(read(shared("kit", "SKILL.md"))).toContain("Approved.");
    expect(text()).toContain("Approved.");
    expect(entry()).toMatchObject({ tier: "VERIFIED", agents: ["claude-code", "cursor"] });
    expect(entry().stale).toBeUndefined();
  });

  it("update --agent names the agents it left behind", async () => {
    const repo = skillRepo(A);
    online([repo]);
    expect(await run(() => add(ID, { agent: undefined })), out()).toBe(0);
    repo.commits[HEAD] = B;
    online([repo]);
    expect(await run(() => update({ agent: "claude-code" })), out()).toBe(0);
    expect(text()).toContain("Branch.");
    expect(entry().stale?.agents).toEqual(["cursor"]);
    online([repo]);
    expect(await run(() => update()), out()).toBe(0);
    expect(read(shared("kit", "SKILL.md"))).toContain("Branch.");
    expect(entry().stale).toBeUndefined();
  });
});

describe("the user level chosen at the prompt", () => {
  const interactive = { yes: false, agent: ["claude-code"], copy: true, enable: false };
  const userLock = () => join(p.home, ".agents", "vskill.lock");
  const userText = (name = "kit") => read(join(p.home, ".claude", "skills", name, "SKILL.md"));

  it("marketplace: the user-level lock is the one read and written", async () => {
    pluginOnline({ "skills/one/SKILL.md": named("one"), "skills/one/old.md": "# Old\n" });
    expect(await run(() => add(SPEC, { global: true, enable: false })), out()).toBe(0);
    pluginOnline({ "skills/one/SKILL.md": named("one", "Newer.") });
    prompts.tty = true;
    expect(await run(() => add(SPEC, interactive)), out()).toBe(0);
    expect(userText("one")).toContain("Newer.");
    expect(existsSync(join(p.home, ".claude", "skills", "one", "old.md"))).toBe(false);
    expect(JSON.parse(read(userLock())).skills.tools).toMatchObject({ tier: "VERIFIED", files: ["one/SKILL.md"] });
    expect(existsSync(join(p.project, "vskill.lock"))).toBe(false);
  });

  it.each([["one skill", ID], ["a repository", SPEC]])("%s: an approved user-level copy is not replaced by the branch", async (_what, source) => {
    approvedOnline();
    expect(await run(() => add(ID, { global: true })), out()).toBe(0);
    const before = read(userLock());
    online([repoAt(A, B)], { [ID]: [{ version: "1.0.1", gitSha: "synth-abcdef123456" }, ...version(A)] });
    prompts.tty = true;
    expect(await run(() => add(source, interactive)), out()).toBe(1);
    expect(userText()).toContain("Approved.");
    expect(read(userLock())).toBe(before);
    expect(existsSync(join(p.project, "vskill.lock"))).toBe(false);
  });
});

it("a Studio copy between scopes takes VERIFIED from the entry whose folder it replaced", async () => {
  await verified();
  const { transfer } = await import("../../studio/lib/scope-transfer.js");
  p.write(p.project, { "skills/kit/SKILL.md": named("kit", "Mine.") });
  await transfer({ plugin: "x", skill: "kit", fromScope: "own", toScope: "installed", root: p.project, home: p.home, overwrite: true }, () => {});
  expect(text()).toContain("Mine.");
  expect(entry()).toMatchObject({ tier: "UNSCANNED", stale: { agents: ["*"] } });
});

it("a rolled back user-level install leaves the project's entry alone", async () => {
  await verified();
  const { rollbackInstall } = await import("../add.js");
  p.write(join(p.home, ".agents"), { "vskill.lock": read(join(p.project, "vskill.lock")) });
  rollbackInstall("kit", [], { global: true } as never);
  expect(entry().tier).toBe("VERIFIED");
  expect(JSON.parse(read(join(p.home, ".agents", "vskill.lock"))).skills.kit).toBeUndefined();
});
