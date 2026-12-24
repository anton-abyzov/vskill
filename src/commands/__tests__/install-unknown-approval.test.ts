// 1996: a lookup that failed is not an answer. When the approved version of a
// skill cannot be looked up, `update` and an `add` over a VERIFIED copy fail
// and leave the copy alone. A listed file that is not served, or is served
// with other content, fails the install. A lock entry names one source and
// one set of files.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { folderTreeHash, type FakeRepo } from "./helpers/fake-network.js";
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
const addPlugin = (opts: object = {}) => add("tools", { repo: SPEC, plugin: "tools", ...opts });
const update = async (opts: object = {}) => (await import("../update.js")).updateCommand(undefined, opts as never);
const at = (...parts: string[]) => join(p.project, ".claude", "skills", ...parts);
const text = (name = "kit") => readFileSync(at(name, "SKILL.md"), "utf8");
const named = (name: string, body = "Notes.") => SKILL_MD.replace("name: kit", `name: ${name}`).replace("Notes.", body);
const out = () => p.output.join("\n");
type Entry = { tier: string; agents?: string[]; files?: string[]; source: string; sourceBranch?: string; sourceCommitSha?: string };
const entry = (name = "kit") => p.lockedSkills()[name] as unknown as Entry;
const state = () => ({ files: snapshot(join(p.project, ".claude")), skills: p.lockedSkills() });

const version = (files: Files, dir = "skills/kit", gitSha = APPROVED) => [{ version: "1.0.0", gitSha, bundleHash: folderTreeHash(files, dir) }];
const A: Files = { "skills/kit/SKILL.md": named("kit", "Approved.") };
const B: Files = { "skills/kit/SKILL.md": named("kit", "Branch.") };
const repoAt = (approved: Files, head: Files): FakeRepo => ({ ...skillRepo(head), commits: { [HEAD]: head, [APPROVED]: approved } });

/** Answer requests `over` handles itself; pass the rest on. */
function intercept(over: (url: string) => Response | null): void {
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => over(decodeURIComponent(url)) ?? real(url, init));
}
const failing = (match: RegExp, status: number) =>
  intercept((url) => (match.test(url) ? new Response("no", { status, headers: { "retry-after": "0" } }) : null));
const VERSIONS = /\/versions(\?|$)/;
const REPO_RECORD = /api\.github\.com\/repos\/[^/]+\/[^/]+$/;

/** A new process: nothing cached about the repository. */
function online(repo: FakeRepo, registry: Record<string, ReturnType<typeof version>> = { [ID]: version(A) }): void {
  vi.resetModules();
  p.network({ repos: [repo], registryDown: false, registry });
}
async function verified(source = ID): Promise<ReturnType<typeof state>> {
  online(repoAt(A, B));
  expect(await p.exitCode(() => add(source)), out()).toBe(0);
  expect(entry().tier).toBe("VERIFIED");
  expect(text()).toContain("Approved.");
  online(repoAt(A, B));
  return state();
}

describe("the approved version cannot be looked up", () => {
  const FAULTS: Array<[string, RegExp, number]> = [
    ["versions HTTP 500", VERSIONS, 500],
    ["versions HTTP 429", VERSIONS, 429],
    ["versions HTTP 403", VERSIONS, 403],
    ["repository record HTTP 500", REPO_RECORD, 500],
    ["repository record HTTP 403", REPO_RECORD, 403],
    ["repository record HTTP 429", REPO_RECORD, 429],
  ];

  it.each(FAULTS)("%s: update keeps the approved copy and exits 1", async (_what, match, status) => {
    const before = await verified();
    failing(match, status);
    expect(await p.exitCode(() => update({ allowUnverified: true })), out()).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toMatch(/approved version .*unknown/);
  });

  it.each(FAULTS)("%s: add over the approved copy exits 1", async (_what, match, status) => {
    const before = await verified();
    failing(match, status);
    expect(await p.exitCode(() => add(ID, { allowUnverified: true }))).toBe(1);
    expect(state()).toEqual(before);
    process.exitCode = 0;
    expect(await p.exitCode(() => add(SPEC, { allowUnverified: true }))).toBe(1);
    expect(state()).toEqual(before);
  });

  it("a versions answer without a list is a failed lookup", async () => {
    const before = await verified();
    intercept((url) => (VERSIONS.test(url) ? Response.json({ ok: true }) : null));
    expect(await p.exitCode(() => update())).toBe(1);
    expect(state()).toEqual(before);
  });

  it("a repository remembered as public: the recorded default branch is not the user's choice", async () => {
    vi.stubEnv("VSKILL_VISIBILITY_CACHE", join(p.work, "visibility.json"));
    const before = await verified();
    failing(REPO_RECORD, 500);
    expect(await p.exitCode(() => update())).toBe(1);
    expect(state()).toEqual(before);
  });

  it("the next working update succeeds, and a branch recorded as HEAD still follows the approved version", async () => {
    await verified();
    const lock = JSON.parse(readFileSync(join(p.project, "vskill.lock"), "utf8"));
    lock.skills.kit.sourceBranch = "HEAD";
    writeFileSync(join(p.project, "vskill.lock"), JSON.stringify(lock));
    expect(await p.exitCode(() => update()), out()).toBe(0);
    expect(text()).toContain("Approved.");
    expect(entry().sourceCommitSha).toBe(APPROVED);
  });

  it("a skill that is not published (404) still updates from its branch", async () => {
    const repo = skillRepo(A);
    online(repo, {});
    expect(await p.exitCode(() => add(ID))).toBe(0);
    expect(entry().tier).toBe("UNSCANNED");
    repo.commits[HEAD] = B;
    online(repo, {});
    expect(await p.exitCode(() => update()), out()).toBe(0);
    expect(text()).toContain("Branch.");
  });

  it("a ref the user chose is read as given", async () => {
    online(repoAt(A, A));
    expect(await p.exitCode(() => add(`https://github.com/${SPEC}/tree/main/skills/kit`))).toBe(0);
    online(repoAt(A, B));
    failing(VERSIONS, 500);
    expect(await p.exitCode(() => update()), out()).toBe(0);
    expect(text()).toContain("Branch.");
    expect(entry().tier).toBe("UNSCANNED");
  });

  it("a first install of an inert skill says it read the branch and is UNSCANNED", async () => {
    online(repoAt(A, B));
    failing(VERSIONS, 500);
    expect(await p.exitCode(() => add(ID))).toBe(0);
    expect(entry().tier).toBe("UNSCANNED");
    expect(out()).toContain("Reading the branch as unverified content");
  });

  it("outdated makes no claim from the branch", async () => {
    await verified();
    failing(VERSIONS, 500);
    const { getOutdatedJson } = await import("../outdated.js");
    const res = await getOutdatedJson({ scope: "project", root: p.project }).catch(() => null);
    expect(res?.results.some((r) => r.updateAvailable) ?? false).toBe(false);
  });
});

describe("files GitHub lists", () => {
  const TOOLS: Files = { "skills/kit/SKILL.md": SKILL_MD, "skills/fine/SKILL.md": named("fine"), "commands/go.md": "# Go\n\nSay hello.\n" };
  const gone = (tail: string) => failing(new RegExp(`raw\\..*${tail.replace(/[.]/g, "\\.")}$`), 404);
  const refused = async (run: () => Promise<unknown>) => {
    expect(await p.exitCode(run)).toBe(1);
    expect(snapshot(p.project)).toEqual([]);
  };

  it("a listed command that answers 404 refuses the plugin", async () => {
    p.network({ repos: [pluginRepo({ tools: TOOLS })] });
    gone("commands/go.md");
    await refused(() => addPlugin({ allowUnverified: true }));
  });

  it("a listed SKILL.md that answers 404 refuses the plugin on both plugin paths", async () => {
    p.network({ repos: [pluginRepo({ tools: TOOLS })] });
    gone("skills/kit/SKILL.md");
    await refused(() => addPlugin({ allowUnverified: true }));
    process.exitCode = 0;
    await refused(() => add(SPEC));
  });

  it("a folder without a SKILL.md is named and the rest installs", async () => {
    p.network({ repos: [pluginRepo({ tools: { ...TOOLS, "skills/shared/notes.md": "# N\n" } })] });
    expect(await p.exitCode(() => add(SPEC)), out()).toBe(0);
    expect(existsSync(at("kit", "SKILL.md"))).toBe(true);
    expect(out()).toContain("skills/shared (it holds no SKILL.md)");
  });

  it("names with # and % are read, not skipped", async () => {
    const files: Files = { "skills/a#b/SKILL.md": named("a#b"), "skills/c%20d/SKILL.md": named("c%20d"), "commands/x#y.md": "# X\n" };
    p.network({ repos: [pluginRepo({ tools: files })] });
    expect(await p.exitCode(() => addPlugin({ allowUnverified: true })), out()).toBe(0);
    for (const f of ["a#b/SKILL.md", "c%20d/SKILL.md", "x#y.md"]) expect(existsSync(at("tools", f)), f).toBe(true);
    expect(await p.exitCode(() => add(SPEC)), out()).toBe(0);
    expect(existsSync(at("a#b", "SKILL.md"))).toBe(true);
  });

  it.each([["empty", ""], ["cut", "---\nname: kit\ndescription: Not"]])("an %s SKILL.md installs nothing", async (_what, body) => {
    p.network({ repos: [skillRepo({ "skills/kit/SKILL.md": SKILL_MD })] });
    intercept((url) => (/raw\..*skills\/kit\/SKILL\.md$/.test(url) ? new Response(body) : null));
    await refused(() => add(ID, { allowUnverified: true }));
    process.exitCode = 0;
    await refused(() => add(SPEC, { allowUnverified: true }));
  });

  it("a cut SKILL.md leaves an installed skill as it is on update", async () => {
    const repo = skillRepo(A);
    p.network({ repos: [repo], registryDown: false, registry: {} });
    expect(await p.exitCode(() => add(ID))).toBe(0);
    const before = state();
    repo.commits[HEAD] = B;
    intercept((url) => (/raw\..*skills\/kit\/SKILL\.md$/.test(url) ? new Response("---\nname: kit\ndescription: Not") : null));
    expect(await p.exitCode(() => update())).toBe(1);
    expect(state()).toEqual(before);
  });

  it("a cut command or bundled file installs nothing", async () => {
    p.network({ repos: [pluginRepo({ tools: { ...TOOLS, "skills/kit/references/a.md": "# A\n" } })] });
    intercept((url) => (url.includes("raw.") && url.endsWith("commands/go.md") ? new Response("# Go\n") : null));
    await refused(() => addPlugin({ allowUnverified: true }));
    process.exitCode = 0;
    intercept((url) => (url.includes("raw.") && url.endsWith("references/a.md") ? new Response("# B\n") : null));
    await refused(() => add(SPEC, { allowUnverified: true }));
  });

  it("a cut marketplace.json is not read as a repository without plugins", async () => {
    p.network({ repos: [pluginRepo({ tools: TOOLS })] });
    intercept((url) => (url.includes("marketplace.json") ? new Response('{"name":"example","plug') : null));
    await refused(() => add(SPEC, { allowUnverified: true }));
    process.exitCode = 0;
    await refused(() => addPlugin({ allowUnverified: true }));
  }, 15_000);

  it("a plugin listed with a source in another repository is not taken from plugins/<name>", async () => {
    const marketplace = JSON.stringify({ name: "example", plugins: [{ name: "tools", source: { source: "github", repo: "example-owner/elsewhere" } }] });
    p.network({ repos: [{ ...pluginRepo({ tools: TOOLS }), marketplace }] });
    await refused(() => addPlugin({ allowUnverified: true }));
  });
});

describe("a plugin reinstall", () => {
  const plugin = (files: Files) => {
    const repo = pluginRepo({ tools: files });
    const names = [...new Set(Object.keys(files).flatMap((f) => /^skills\/([^/]+)\//.exec(f)?.[1] ?? []))];
    online(repo, Object.fromEntries(names.map((n) => [`${SPEC}/${n}`, version(repo.commits[HEAD], `plugins/tools/skills/${n}`, HEAD)])));
  };
  const V1: Files = { "skills/one/SKILL.md": named("one"), "skills/one/references/old.md": "# Old\n", "skills/two/SKILL.md": named("two"), "commands/go.md": "# Go\n" };
  const V2: Files = { "skills/one/SKILL.md": named("one"), "skills/one/references/new.md": "# New\n" };

  it("removes what upstream removed (marketplace)", async () => {
    plugin(V1);
    expect(await p.exitCode(() => add(SPEC)), out()).toBe(0);
    expect(entry("tools").files).toEqual(["one/SKILL.md", "one/references/old.md", "two/SKILL.md"]);
    writeFileSync(at("one", "mine.txt"), "mine\n");
    plugin(V2);
    expect(await p.exitCode(() => add(SPEC)), out()).toBe(0);
    expect(existsSync(at("one", "references", "old.md"))).toBe(false);
    expect(existsSync(at("one", "references", "new.md"))).toBe(true);
    expect(existsSync(at("two"))).toBe(false);
    expect(existsSync(at("one", "mine.txt"))).toBe(true);
    expect(entry("tools").tier).toBe("VERIFIED");
  });

  it("keeps a dropped skill's folder that another entry installs", async () => {
    plugin(V1);
    expect(await p.exitCode(() => add(SPEC))).toBe(0);
    const lock = JSON.parse(readFileSync(join(p.project, "vskill.lock"), "utf8"));
    lock.skills.two = { ...lock.skills.tools, source: "github:someone/else", pluginDir: undefined, skills: undefined, files: ["SKILL.md"] };
    writeFileSync(join(p.project, "vskill.lock"), JSON.stringify(lock));
    plugin(V2);
    expect(await p.exitCode(() => add(SPEC))).toBe(0);
    expect(existsSync(at("two", "SKILL.md"))).toBe(true);
  });

  it("an entry without a file list is UNSCANNED while files of unknown origin remain", async () => {
    plugin(V1);
    expect(await p.exitCode(() => add(SPEC))).toBe(0);
    const lock = JSON.parse(readFileSync(join(p.project, "vskill.lock"), "utf8"));
    delete lock.skills.tools.files;
    writeFileSync(join(p.project, "vskill.lock"), JSON.stringify(lock));
    for (let i = 0; i < 2; i++) {
      plugin(V2);
      expect(await p.exitCode(() => add(SPEC))).toBe(0);
      expect(entry("tools").tier).toBe("UNSCANNED");
    }
    expect(out()).toContain("one/references/old.md");
  });

  it("removes what upstream removed (--repo --plugin), commands and skills included", async () => {
    plugin(V1);
    expect(await p.exitCode(() => addPlugin({ allowUnverified: true })), out()).toBe(0);
    expect(existsSync(at("tools", "go.md"))).toBe(true);
    plugin(V2);
    expect(await p.exitCode(() => addPlugin()), out()).toBe(0);
    for (const f of ["go.md", "two", "one/references/old.md"]) expect(existsSync(at("tools", f)), f).toBe(false);
    expect(existsSync(at("tools", "one", "references", "new.md"))).toBe(true);
    expect(entry("tools").tier).toBe("VERIFIED");
  });

  it("--only-skills keeps the skills it leaves out", async () => {
    plugin(V1);
    expect(await p.exitCode(() => addPlugin({ allowUnverified: true }))).toBe(0);
    expect(await p.exitCode(() => addPlugin({ allowUnverified: true, onlySkills: "one" })), out()).toBe(0);
    expect(existsSync(at("tools", "two", "SKILL.md"))).toBe(true);
    // Still on record, so it goes when upstream drops it.
    expect(entry("tools").files).toContain("two/SKILL.md");
    plugin(V2);
    expect(await p.exitCode(() => addPlugin())).toBe(0);
    expect(existsSync(at("tools", "two"))).toBe(false);
  });

  it("--only-skills over a plugin that was not approved is not VERIFIED while the other skills stay", async () => {
    const { "commands/go.md": _cmd, ...skills } = V1;
    plugin(skills);
    p.network({ repos: [pluginRepo({ tools: skills })], registryDown: false, registry: {} });
    expect(await p.exitCode(() => addPlugin({ allowUnverified: true }))).toBe(0);
    plugin(skills);
    expect(await p.exitCode(() => addPlugin({ onlySkills: "one" })), out()).toBe(0);
    expect(entry("tools").tier).toBe("UNSCANNED");
    expect(await p.exitCode(() => addPlugin()), out()).toBe(0);
    expect(entry("tools").tier).toBe("VERIFIED");
  });

  it("--only-skills for a plugin-named skill keeps its siblings and drops its own old files", async () => {
    const kit = (note: string): Files => ({ "skills/tools/SKILL.md": named("tools"), [`skills/tools/${note}.md`]: "# N\n", "skills/two/SKILL.md": named("two"), "skills/two/ref.md": "# R\n" });
    plugin(kit("old"));
    expect(await p.exitCode(() => addPlugin()), out()).toBe(0);
    expect(existsSync(at("tools", "old.md"))).toBe(true);
    plugin(kit("new"));
    expect(await p.exitCode(() => addPlugin({ onlySkills: "tools" })), out()).toBe(0);
    expect(existsSync(at("tools", "old.md"))).toBe(false);
    for (const f of ["new.md", "two/SKILL.md", "two/ref.md"]) expect(existsSync(at("tools", f)), f).toBe(true);
    expect(entry("tools").files).toEqual(["SKILL.md", "new.md", "two/SKILL.md", "two/ref.md"]);
  });
});

describe("an approved folder over the install limits", () => {
  const big: Files = { "skills/kit/SKILL.md": SKILL_MD };
  for (let i = 0; i < 1005; i++) big[`skills/kit/references/n${i}.md`] = "# n\n";

  it("needs consent and is never VERIFIED", async () => {
    online(repoAt(big, big), { [ID]: version(big) });
    expect(await p.exitCode(() => add(ID))).toBe(3);
    expect(snapshot(p.project)).toEqual([]);
    process.exitCode = 0;
    expect(await p.exitCode(() => add(ID, { allowUnverified: true })), out()).toBe(0);
    expect(entry().tier).toBe("UNSCANNED");
  }, 30_000);
});

describe("one entry, one source", () => {
  it("installing the name from another repository does not cover the first agent's copy", async () => {
    const second: FakeRepo = { ...skillRepo(B), owner: "second-owner" };
    p.network({ repos: [skillRepo(A), second], registryDown: false, registry: {} });
    expect(await p.exitCode(() => add(ID, { agent: ["cursor"] }))).toBe(0);
    expect(await p.exitCode(() => add(`second-owner/${REPO}/kit`))).toBe(0);
    expect(entry()).toMatchObject({ source: `github:second-owner/${REPO}`, agents: ["claude-code"] });
    expect(out()).toContain(`installed for cursor from github:${SPEC}`);
  });

  it("the same repository keeps both agents", async () => {
    p.network({ repos: [skillRepo(A)], registryDown: false, registry: {} });
    expect(await p.exitCode(() => add(ID, { agent: ["cursor"] }))).toBe(0);
    expect(await p.exitCode(() => add(ID))).toBe(0);
    expect(entry().agents).toEqual(["claude-code", "cursor"]);
  });
});
