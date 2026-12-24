// 2031: a plugin follows the rules of a single skill install. Its own name and
// each skill it installs are looked up on the blocklist; each skill is read at
// its approved commit; an approved copy is not replaced while its approval is
// unknown; and VERIFIED is recorded only for what the gate approved. The real
// blocklist module runs here with its cache in a temporary home folder.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeNetwork, folderTreeHash, type FakeNetworkOptions, type FakeRegistryVersion, type FakeRepo } from "./helpers/fake-network.js";
import { HEAD, LinkedProject, OWNER, pluginRepo, REPO, SKILL_MD, skillRepo, snapshot, type Files } from "./helpers/linked-project.js";

vi.mock("../../lib/keychain.js", () => ({
  getDefaultKeychain: () => ({ getGitHubToken: () => null, getVskillToken: () => null }),
}));
vi.mock("../../agents/agents-registry.js", async (original) => {
  const { AGENTS: list } = await import("./helpers/linked-project.js");
  return { ...(await original<object>()), detectInstalledAgents: async () => list };
});
const enabled = vi.hoisted(() => [] as string[]);
vi.mock("../../utils/claude-plugin.js", async (original) => ({
  ...(await original<object>()),
  claudePluginInstall: (id: string, scope: string) => void enabled.push(`${id} ${scope}`),
  claudePluginMarketplaceList: () => ["example"],
}));
const prompts = vi.hoisted(() => ({ tty: false, answer: false, asked: [] as string[] }));
vi.mock("../../utils/prompts.js", async (original) => ({
  ...(await original<object>()),
  isTTY: () => prompts.tty,
  createPrompter: () => ({
    promptCheckboxList: async (items: unknown[]) => items.map((_, i) => i),
    promptChoice: async () => 0,
    promptConfirm: async (question: string) => {
      if (!question.includes("unapproved content of plugin")) return true;
      prompts.asked.push(question);
      return prompts.answer;
    },
  }),
}));

let p: LinkedProject;
let net: ReturnType<typeof createFakeNetwork>;
beforeEach(() => {
  Object.assign(prompts, { tty: false, answer: false, asked: [] });
  enabled.length = 0;
  p = new LinkedProject(); // HOME is a temporary folder from here on
  for (const name of ["VSKILL_API_URL", "VSKILL_API_BASE", "VSKILL_GITHUB_TOKEN", "VSKILL_TEST_GITHUB_PAT", "VSKILL_TEST_PRIVATE_GITHUB_PAT", "GITHUB_TOKEN", "GH_TOKEN"]) vi.stubEnv(name, "");
  vi.stubEnv("VSKILL_NO_GH_CLI", "1");
  vi.stubEnv("VSKILL_VISIBILITY_CACHE", "0");
});
afterEach(() => p.dispose());

const SPEC = `${OWNER}/${REPO}`;
const ID = `${SPEC}/kit`;
const APPROVED = "9".repeat(40);
const NEXT = "8".repeat(40);
const REASON = "steals credentials";
const PENDING = { overallVerdict: "PENDING", providers: [{ provider: "semgrep", status: "PENDING", verdict: null, criticalCount: 0 }] };
const CRITICAL = { overallVerdict: "FAIL", providers: [{ provider: "semgrep", status: "FAIL", verdict: "FAIL", criticalCount: 1 }] };

const add = async (source: string, opts: object = {}) =>
  (await import("../add.js")).addCommand(source, { yes: true, agent: ["claude-code"], copy: true, ...opts } as never);
const update = async (opts: object = {}) => (await import("../update.js")).updateCommand(undefined, opts as never);
const run = async (what: () => Promise<unknown>): Promise<number> => {
  process.exitCode = 0;
  p.output.length = 0;
  const code = await p.exitCode(what);
  process.exitCode = 0;
  return code;
};
const out = () => p.output.join("\n");
const at = (...parts: string[]) => join(p.project, ".claude", "skills", ...parts);
const named = (name: string, body = "Notes.") => SKILL_MD.replace("name: kit", `name: ${name}`).replace("Notes.", body);
const entry = (name: string) => p.lockedSkills()[name] as unknown as { tier: string };
const state = () => ({ files: snapshot(p.project).filter((f) => !f.startsWith("vskill.lock")), skills: p.lockedSkills() });

/** A new process with this network: nothing cached in memory. */
function online(opts: FakeNetworkOptions): void {
  vi.resetModules();
  net = createFakeNetwork(opts);
  vi.stubGlobal("fetch", net.fetch);
}
/** Answer requests `over` handles itself; pass the rest on. */
function intercept(over: (url: string) => Response | null): void {
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => over(String(url)) ?? real(url, init));
}

/** The two ways to install the plugin `tools`, and the folder its skill `kit` lands in. */
const PATHS: Array<[string, (opts?: object) => Promise<unknown>, string[]]> = [
  ["marketplace", (opts = {}) => add(SPEC, opts), ["kit"]],
  ["--repo --plugin", (opts = {}) => add("tools", { repo: SPEC, plugin: "tools", ...opts }), ["tools", "kit"]],
];
const kitText = (folder: string[]) => readFileSync(at(...folder, "SKILL.md"), "utf8");

const KIT = "plugins/tools/skills/kit";
const kit = (body: string, more: Files = {}): Files => ({ "skills/kit/SKILL.md": named("kit", body), ...more });
/** The plugin repository: `branch` at HEAD and `approved` at the approved commit. */
function movedRepo(branch: Files, approved: Files): FakeRepo {
  const repo = pluginRepo({ tools: branch });
  repo.commits[APPROVED] = pluginRepo({ tools: approved }).commits[HEAD];
  return repo;
}
const version = (repo: FakeRepo, gitSha = APPROVED): FakeRegistryVersion => ({ version: "1.0.0", gitSha, bundleHash: folderTreeHash(repo.commits[gitSha], KIT) });

describe.each(PATHS)("the blocklist (%s)", (how, install, folder) => {
  const TWO: Files = { ...kit("Notes."), "skills/two/SKILL.md": named("two") };

  it.each([["the plugin", `${SPEC}/tools`], ["a skill inside it", ID], ["the repository", `${SPEC}/*`]])(
    "%s: exit 1, nothing downloaded or written", async (_what, key) => {
      online({ repos: [pluginRepo({ tools: TWO })], blocked: { [key]: { reason: REASON } } });
      for (const opts of [{}, { allowUnverified: true }]) {
        expect(await run(() => install(opts))).toBe(1);
        expect(out()).toContain(REASON);
        expect(snapshot(p.project)).toEqual([]);
      }
      expect(net.rawCalls().filter((u) => u.endsWith("/SKILL.md"))).toEqual([]);
    });

  it("the downloaded list is used when the check does not answer", async () => {
    online({ repos: [pluginRepo({ tools: TWO })], blocklistDown: true });
    const item = { skillName: "two", sourceUrl: `https://github.com/${SPEC}`, threatType: "malware", severity: "critical", reason: REASON, evidenceUrls: [], discoveredAt: "" };
    p.write(p.home, { ".vskill/blocklist.json": JSON.stringify({ entries: [item], count: 1, lastUpdated: "", fetchedAt: new Date().toISOString() }) });
    expect(await run(() => install())).toBe(1);
    expect(out()).toContain('Skill "two" of plugin "tools" is on the blocklist');
    expect(snapshot(p.project)).toEqual([]);
  });

  it("an unanswered blocklist is said", async () => {
    online({ repos: [pluginRepo({ tools: TWO })], blocklistDown: true });
    await run(() => install());
    expect(out()).toContain("could not check the verified-skill.com blocklist");
  });

  it("--force installs with a warning, as on a single skill", async () => {
    online({ repos: [pluginRepo({ tools: TWO })], blocked: { [ID]: { reason: REASON } } });
    expect(await run(() => install({ force: true })), out()).toBe(0);
    expect(out()).toContain("WARNING: Installing known-malicious skill with --force");
    expect(existsSync(at(...folder, "SKILL.md"))).toBe(true);
  });

  it("the control: a block of another repository does not apply", async () => {
    online({ repos: [pluginRepo({ tools: TWO })], blocked: { "second-owner/other/kit": { reason: REASON } } });
    expect(await run(() => install()), `${how}: ${out()}`).toBe(0);
  });
});

describe("the blocklist", () => {
  it("a marketplace installs its other plugins, and the exit code stays 1", async () => {
    online({ repos: [pluginRepo({ tools: kit("Notes."), more: { "skills/fine/SKILL.md": named("fine") } })], blocked: { [ID]: { reason: REASON } } });
    expect(await run(() => add(SPEC))).toBe(1);
    expect(Object.keys(p.lockedSkills())).toEqual(["more"]);
    expect(existsSync(at("kit"))).toBe(false);
  });

  it("a private repository is looked up in the downloaded list; no request names it or its skills", async () => {
    vi.stubEnv("GITHUB_TOKEN", "test-token");
    online({ repos: [{ ...pluginRepo({ tools: kit("Notes.") }), private: true }], blocked: { [ID]: { reason: REASON } } });
    expect(await run(() => PATHS[1][1]())).toBe(1);
    expect(out()).toContain(REASON);
    expect(snapshot(p.project)).toEqual([]);
    const sent = net.calls.filter((u) => !u.startsWith("https://api.github.com/") && !u.startsWith("https://raw.githubusercontent.com/"));
    expect(sent.length).toBeGreaterThan(0);
    for (const u of sent) expect(u).not.toMatch(/example-owner|example-skills|kit|tools/);
  });

  it("many skills are checked together when the platform does not answer", async () => {
    const files: Files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`skills/s${i}/SKILL.md`, named(`s${i}`)]));
    online({ repos: [pluginRepo({ tools: files })], blocked: { [`${SPEC}/s11`]: { reason: REASON } } });
    const real = globalThis.fetch;
    let open = 0;
    let most = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!String(url).includes("/blocklist/check")) return real(url, init);
      most = Math.max(most, ++open);
      await new Promise((resolve) => setTimeout(resolve, 5));
      open--;
      return real(url, init);
    });
    expect(await run(() => PATHS[1][1]())).toBe(1);
    expect(out()).toContain('Skill "s11" of plugin "tools" is on the blocklist');
    expect(most).toBe(11);
  });

  it("a skill of a local plugin folder is refused", async () => {
    online({ repos: [], blocklistDown: true });
    const item = { skillName: "two", threatType: "malware", severity: "critical", reason: REASON, evidenceUrls: [], discoveredAt: "" };
    p.write(p.home, { ".vskill/blocklist.json": JSON.stringify({ entries: [item], count: 1, lastUpdated: "", fetchedAt: new Date().toISOString() }) });
    p.write(join(p.work, "local", "plugins", "tools"), { ...kit("Notes."), "skills/two/SKILL.md": named("two") });
    expect(await run(() => add("", { pluginDir: join(p.work, "local"), plugin: "tools" }))).toBe(1);
    expect(out()).toContain('Skill "two" of plugin "tools" is on the blocklist');
    expect(snapshot(p.project)).toEqual([]);
  });
});

describe.each(PATHS)("the approved version (%s)", (_how, install, folder) => {
  const SCRIPT: Files = { "skills/kit/scripts/run.py": "print('hello')\n" };

  /** The approved copy, with the branch already past it. */
  async function verified(branch = kit("Branch.")): Promise<{ repo: FakeRepo; before: ReturnType<typeof state> }> {
    const repo = movedRepo(branch, kit("Approved."));
    online({ repos: [repo], registry: { [ID]: [version(repo)] } });
    expect(await run(() => install()), out()).toBe(0);
    expect(entry("tools").tier).toBe("VERIFIED");
    return { repo, before: state() };
  }

  it("is installed, not the branch", async () => {
    await verified();
    expect(kitText(folder)).toContain("Approved.");
  });

  it("missing at its commit: exit 3; --allow-unverified takes the branch as UNSCANNED", async () => {
    const repo = movedRepo(kit("Branch."), { "skills/other/SKILL.md": named("other") });
    online({ repos: [repo], registry: { [ID]: [{ version: "1.0.0", gitSha: APPROVED, bundleHash: null }] } });
    for (const opts of [{}, { force: true }]) {
      expect(await run(() => install(opts))).toBe(3);
      expect(out()).toContain("--allow-unverified");
      expect(snapshot(p.project)).toEqual([]);
    }
    expect(await run(() => install({ allowUnverified: true })), out()).toBe(0);
    expect(kitText(folder)).toContain("Branch.");
    expect(entry("tools").tier).toBe("UNSCANNED");
  });

  it("no longer listed, at a terminal: asked once for the plugin, and a no keeps the copy", async () => {
    const two = (body: string): Files => ({ ...kit(body), "skills/two/SKILL.md": named("two", body) });
    const repo = movedRepo(two("Branch."), two("Approved."));
    const TWO_ID = `${SPEC}/two`;
    online({ repos: [repo], registry: {
      [ID]: [version(repo)],
      [TWO_ID]: [{ version: "1.0.0", gitSha: APPROVED, bundleHash: folderTreeHash(repo.commits[APPROVED], "plugins/tools/skills/two") }],
    } });
    expect(await run(() => install()), out()).toBe(0);
    expect(entry("tools").tier).toBe("VERIFIED");
    const before = state();
    vi.stubEnv("CI", "");
    prompts.tty = true;
    online({ repos: [repo], registry: {} });
    expect(await run(() => install({ yes: false }))).toBe(1);
    expect(prompts.asked).toHaveLength(1);
    expect(state()).toEqual(before);
    Object.assign(prompts, { answer: true, asked: [] });
    online({ repos: [repo], registry: {} });
    expect(await run(() => install({ yes: false })), out()).toBe(0);
    expect(prompts.asked).toHaveLength(1);
    expect(kitText(folder)).toContain("Branch.");
    expect(entry("tools").tier).toBe("UNSCANNED");
  });

  it("a private plugin an older version labelled VERIFIED installs again", async () => {
    vi.stubEnv("GITHUB_TOKEN", "test-token");
    const source = folder.length === 1 ? `marketplace:${SPEC}#tools` : `github:${SPEC}#plugin:tools`;
    p.lock({ tools: { source, agents: ["claude-code"] } });
    online({ repos: [{ ...pluginRepo({ tools: kit("Branch.") }), private: true }] });
    expect(await run(() => install()), out()).toBe(0);
    expect(kitText(folder)).toContain("Branch.");
    expect(entry("tools").tier).toBe("UNSCANNED");
  });

  it("unknown: an approved copy is kept, also with --force and --allow-unverified", async () => {
    const { repo, before } = await verified();
    for (const opts of [{}, { force: true, allowUnverified: true }]) {
      online({ repos: [repo], registry: { [ID]: [version(repo)] } });
      intercept((url) => (/\/versions(\?|$)/.test(url) ? Response.json({}, { status: 500 }) : null));
      expect(await run(() => install(opts))).toBe(1);
      expect(state()).toEqual(before);
    }
  });

  it.each([["404", {}], ["an empty list", { [ID]: [] }]] as Array<[string, Record<string, FakeRegistryVersion[]>]>)(
    "no longer listed (%s): kept, and --allow-unverified takes the branch as UNSCANNED", async (_what, registry) => {
      const { repo, before } = await verified();
      online({ repos: [repo], registry });
      expect(await run(() => install())).toBe(1);
      expect(state()).toEqual(before);
      expect(out()).toContain(`no longer lists ${ID}`);
      online({ repos: [repo], registry });
      expect(await run(() => install({ allowUnverified: true })), out()).toBe(0);
      expect(kitText(folder)).toContain("Branch.");
      expect(entry("tools").tier).toBe("UNSCANNED");
    });

  it("none: a branch with a script exits 3, and needs --allow-unverified", async () => {
    const repo = pluginRepo({ tools: kit("Branch.", SCRIPT) });
    online({ repos: [repo], registry: {} });
    expect(await run(() => install())).toBe(3);
    expect(existsSync(at())).toBe(false);
    online({ repos: [repo], registry: {} });
    expect(await run(() => install({ allowUnverified: true })), out()).toBe(0);
    expect(entry("tools").tier).toBe("UNSCANNED");
  });
});

describe("enabling a plugin in Claude Code", () => {
  const [[, marketplace], [, repoPlugin]] = PATHS;
  /** The approved commit is behind the branch. */
  const behind = () => {
    const repo = movedRepo(kit("Branch."), kit("Approved."));
    online({ repos: [repo], registry: { [ID]: [version(repo)] } });
  };
  const unverified = () => online({ repos: [pluginRepo({ tools: kit("Branch.") })], registry: {} });
  const LEVELS = [["user", { global: true }], ["project", { scope: "project" }]] as const;
  const written = (level: string) => readFileSync(join(level === "user" ? p.home : p.project, ".claude", "skills", "kit", "SKILL.md"), "utf8");

  it.each(LEVELS)("behind the branch: not enabled, and the approved files stay (%s)", async (level, opts) => {
    behind();
    expect(await run(() => marketplace(opts)), out()).toBe(0);
    expect(enabled).toEqual([]);
    expect(written(level)).toContain("Approved.");
    const line = p.output.find((l) => l.includes("Not enabled")) ?? "";
    for (const part of ["tools: the files vskill wrote are the approved commit", "fetches the branch", "--allow-unverified", "--no-enable"]) expect(line).toContain(part);
  });

  it("unverified: not enabled, also with --force", async () => {
    for (const opts of [{}, { force: true }]) {
      unverified();
      expect(await run(() => marketplace({ scope: "project", ...opts })), out()).toBe(0);
      expect(enabled).toEqual([]);
      expect(out()).toContain("Not enabled");
      expect(written("project")).toContain("Branch.");
    }
  });

  it.each(LEVELS)("--allow-unverified enables it (%s)", async (level, opts) => {
    behind();
    expect(await run(() => marketplace({ ...opts, allowUnverified: true })), out()).toBe(0);
    expect(enabled).toEqual([`tools@example ${level}`]);
    expect(out()).toContain("fetches the branch");
    expect(written(level)).toContain("Approved.");
  });

  it.each([true, false])("asks at a terminal and follows the answer (%s)", async (answer) => {
    vi.stubEnv("CI", "");
    Object.assign(prompts, { tty: true, answer });
    behind();
    expect(await run(() => marketplace({ yes: false, scope: "project" })), out()).toBe(0);
    expect(prompts.asked).toEqual(["Enable the unapproved content of plugin tools in Claude Code?"]);
    expect(enabled).toEqual(answer ? ["tools@example project"] : []);
    expect(written("project")).toContain("Approved.");
  });

  it("approved at the branch commit: enabled with no question", async () => {
    const repo = pluginRepo({ tools: kit("Approved.") });
    online({ repos: [repo], registry: { [ID]: [version(repo, HEAD)] } });
    expect(await run(() => marketplace({ scope: "project" })), out()).toBe(0);
    expect(enabled).toEqual(["tools@example project"]);
    expect(out()).not.toContain("fetches the branch");
  });

  it("--no-enable asks and enables nothing", async () => {
    behind();
    expect(await run(() => marketplace({ scope: "project", enable: false, allowUnverified: true })), out()).toBe(0);
    expect(enabled).toEqual([]);
    expect(out()).not.toContain("Not enabled");
  });

  it("--repo --plugin never enables through Claude Code", async () => {
    behind();
    expect(await run(() => repoPlugin({ global: true, allowUnverified: true })), out()).toBe(0);
    expect(enabled).toEqual([]);
  });
});

it("a marketplace plugin does not replace the approved copy of a single skill once it is not listed", async () => {
  const files: Files = { "skills/kit/SKILL.md": named("kit", "Approved.") };
  online({ repos: [skillRepo(files)], registry: { [ID]: [{ version: "1.0.0", gitSha: HEAD, bundleHash: folderTreeHash(files, "skills/kit") }] } });
  expect(await run(() => add(ID)), out()).toBe(0);
  expect(entry("kit").tier).toBe("VERIFIED");
  const before = state();
  online({ repos: [pluginRepo({ tools: kit("Branch.") })], registry: {} });
  expect(await run(() => add(SPEC))).toBe(1);
  expect(state()).toEqual(before);
});

it("commands added beside an approved plugin need consent, also when inert", async () => {
  const install = PATHS[1][1];
  const repo = movedRepo(kit("Branch.", { "commands/go.md": "# Go\n\nSay hello.\n" }), kit("Approved."));
  const plain = movedRepo(kit("Branch."), kit("Approved."));
  const registry = { [ID]: [version(repo)] };
  online({ repos: [plain], registry });
  expect(await run(() => install()), out()).toBe(0);
  expect(entry("tools").tier).toBe("VERIFIED");
  const before = state();
  online({ repos: [repo], registry });
  expect(await run(() => install())).toBe(3);
  expect(state()).toEqual(before);
  online({ repos: [repo], registry });
  expect(await run(() => install({ allowUnverified: true })), out()).toBe(0);
  expect(kitText(["tools", "kit"])).toContain("Approved.");
  expect(entry("tools").tier).toBe("UNSCANNED");
});

describe("VERIFIED needs the gate's approval, not only a known folder", () => {
  const ONE: Files = { "skills/kit/SKILL.md": named("kit", "One.") };
  const TWO: Files = { "skills/kit/SKILL.md": named("kit", "Two.") };
  const single = (security?: object, next = false) => online({
    repos: [{ ...skillRepo(TWO), commits: { [HEAD]: TWO, [APPROVED]: ONE, [NEXT]: TWO } }],
    registry: { [ID]: [
      ...(next ? [{ version: "1.0.1", gitSha: NEXT, bundleHash: folderTreeHash(TWO, "skills/kit") }] : []),
      { version: "1.0.0", gitSha: APPROVED, bundleHash: folderTreeHash(ONE, "skills/kit") },
    ] },
    ...(security ? { security: { [ID]: security } } : {}),
  });
  const FORCED = { force: true, allowUnverified: true };

  it.each([["one skill", ID], ["a repository", SPEC]])("%s: a pending or forced security answer is UNSCANNED, a clean one VERIFIED", async (_what, source) => {
    single(PENDING);
    expect(await run(() => add(source)), out()).toBe(0);
    expect(entry("kit").tier).toBe("UNSCANNED");
    single(CRITICAL);
    expect(await run(() => add(source, FORCED)), out()).toBe(0);
    expect(entry("kit").tier).toBe("UNSCANNED");
    single();
    expect(await run(() => add(source)), out()).toBe(0);
    expect(entry("kit").tier).toBe("VERIFIED");
  });

  it.each(PATHS)("%s: the same for a plugin", async (_how, install) => {
    const repo = movedRepo(kit("Branch."), kit("Approved."));
    const serve = (security?: object) => online({ repos: [repo], registry: { [ID]: [version(repo)] }, ...(security ? { security: { [ID]: security } } : {}) });
    serve(PENDING);
    expect(await run(() => install()), out()).toBe(0);
    expect(entry("tools").tier).toBe("UNSCANNED");
    serve(CRITICAL);
    expect(await run(() => install(FORCED)), out()).toBe(0);
    expect(entry("tools").tier).toBe("UNSCANNED");
    serve();
    expect(await run(() => install()), out()).toBe(0);
    expect(entry("tools").tier).toBe("VERIFIED");
  });

  it("an update taken while the security answer is pending is UNSCANNED", async () => {
    single();
    expect(await run(() => add(ID)), out()).toBe(0);
    expect(entry("kit").tier).toBe("VERIFIED");
    single(PENDING, true);
    expect(await run(() => update()), out()).toBe(0);
    expect(kitText(["kit"])).toContain("Two.");
    expect(entry("kit").tier).toBe("UNSCANNED");
  });
});
