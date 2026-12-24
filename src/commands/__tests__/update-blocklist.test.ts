// `update` checks the blocklist before it writes, and `outdated` offers no
// update for a blocked skill. The real blocklist module runs here with its
// cache in a temporary home folder; GitHub and verified-skill.com are an
// in-memory fake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeNetwork, folderTreeHash, type FakeNetworkOptions, type FakeRegistryVersion } from "./helpers/fake-network.js";
import { HEAD, LinkedProject, OWNER, REPO, SKILL_MD, skillRepo, snapshot, type Files } from "./helpers/linked-project.js";

const offers = vi.hoisted(() => new Set<string>());

vi.mock("../../lib/keychain.js", () => ({
  getDefaultKeychain: () => ({ getGitHubToken: () => null, getVskillToken: () => null }),
}));
vi.mock("../../agents/agents-registry.js", async () => {
  const { AGENTS: list } = await import("./helpers/linked-project.js");
  return { detectInstalledAgents: async () => list, AGENTS_REGISTRY: [] };
});
vi.mock("../../api/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client.js")>()),
  checkUpdates: async (items: Array<{ name: string; currentVersion: string }>) =>
    items.map((i) => ({ name: i.name, installed: i.currentVersion, latest: offers.has(i.name) ? "9.0.0" : i.currentVersion, updateAvailable: offers.has(i.name) })),
}));

const SPEC = `${OWNER}/${REPO}`;
const ID = `${SPEC}/kit`;
const FIRST = "9".repeat(40);
const NEXT = "8".repeat(40);
const REASON = "steals credentials";
const UNCHECKED = "could not check the verified-skill.com blocklist";

const named = (name: string, body: string) => SKILL_MD.replace("name: kit", `name: ${name}`).replace("Notes.", body);
const files = (body: string): Files => ({ "skills/kit/SKILL.md": named("kit", body), "skills/fine/SKILL.md": named("fine", body) });
const ONE = files("One.");
const TWO = files("Two.");
const version = (v: string, gitSha: string, f: Files, name: string): FakeRegistryVersion =>
  ({ version: v, gitSha, bundleHash: folderTreeHash(f, `skills/${name}`) });

let p: LinkedProject;
let net: ReturnType<typeof createFakeNetwork>;

beforeEach(() => {
  p = new LinkedProject(); // HOME is a temporary folder from here on
  offers.clear();
  for (const name of ["VSKILL_API_URL", "VSKILL_API_BASE", "VSKILL_GITHUB_TOKEN", "VSKILL_TEST_GITHUB_PAT", "VSKILL_TEST_PRIVATE_GITHUB_PAT", "GITHUB_TOKEN", "GH_TOKEN"]) vi.stubEnv(name, "");
  vi.stubEnv("VSKILL_NO_GH_CLI", "1");
  vi.stubEnv("VSKILL_VISIBILITY_CACHE", "0");
});
afterEach(() => p.dispose());

/** A new process with this network: nothing cached in memory. */
function online(opts: Partial<FakeNetworkOptions> = {}): void {
  vi.resetModules();
  net = createFakeNetwork({ repos: [], ...opts });
  vi.stubGlobal("fetch", net.fetch);
}
/** Both skills approved at FIRST and, with `next`, at NEXT too. */
function serve(next: boolean, opts: Partial<FakeNetworkOptions> = {}): void {
  const list = (name: string) => [...(next ? [version("1.0.1", NEXT, TWO, name)] : []), version("1.0.0", FIRST, ONE, name)];
  online({
    repos: [{ ...skillRepo(TWO), commits: { [HEAD]: TWO, [FIRST]: ONE, [NEXT]: TWO } }],
    registry: { [ID]: list("kit"), [`${SPEC}/fine`]: list("fine") },
    ...opts,
  });
}
/** Answer requests `over` handles itself; pass the rest on. */
function intercept(over: (url: string) => Response | null): void {
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => over(String(url)) ?? real(url, init));
}

const run = async (what: () => Promise<unknown>): Promise<number> => {
  process.exitCode = 0;
  p.output.length = 0;
  const code = await p.exitCode(what);
  process.exitCode = 0;
  return code;
};
const add = async (source: string, opts: object = {}) =>
  (await import("../add.js")).addCommand(source, { yes: true, agent: ["claude-code"], copy: true, ...opts } as never);
const update = async (opts: object = {}) => (await import("../update.js")).updateCommand(undefined, opts as never);
const out = () => p.output.join("\n");
const text = (name = "kit") => readFileSync(join(p.project, ".claude", "skills", name, "SKILL.md"), "utf8");
const lockPath = () => join(p.project, "vskill.lock");
type Entry = { tier: string; sourceCommitSha?: string };
const entry = (name = "kit") => p.lockedSkills()[name] as unknown as Entry;
const state = () => ({ files: snapshot(join(p.project, ".claude")), skills: p.lockedSkills() });
function editEntry(fields: object, name = "kit"): void {
  const lock = JSON.parse(readFileSync(lockPath(), "utf8"));
  Object.assign(lock.skills[name], fields);
  writeFileSync(lockPath(), JSON.stringify(lock));
}
const CACHE = ".vskill/blocklist.json";
function cacheList(entries: object[], ageHours: number): void {
  const fetchedAt = new Date(Date.now() - ageHours * 3_600_000).toISOString();
  p.write(p.home, { [CACHE]: JSON.stringify({ entries, count: entries.length, lastUpdated: "", fetchedAt }) });
}
const KIT_ENTRY = { skillName: "kit", sourceUrl: `https://github.com/${SPEC}`, threatType: "malware", severity: "critical", reason: REASON, evidenceUrls: [], discoveredAt: "" };
const BLOCKED = { blocked: { [ID]: { reason: REASON } } };

async function installed(...names: string[]): Promise<ReturnType<typeof state>> {
  for (const name of names.length > 0 ? names : ["kit"]) {
    serve(false);
    expect(await run(() => add(`${SPEC}/${name}`)), out()).toBe(0);
    expect(entry(name).tier).toBe("VERIFIED");
  }
  return state();
}

describe("AC-05: update refuses a blocked skill", () => {
  const PIN = { pinnedVersion: "1.0.0" };
  it.each([
    ["with a newer approved version", true, {}, {}],
    ["that is unchanged", false, {}, {}],
    ["with --force", true, {}, { force: true }],
    ["with --allow-unverified", true, {}, { allowUnverified: true, yes: true }],
    ["that is pinned", true, PIN, {}],
    ["that is pinned, with --force", true, PIN, { force: true, allowUnverified: true }],
  ] as const)("%s", async (_what, next, fields, opts) => {
    await installed();
    editEntry(fields);
    const before = state();
    serve(next, BLOCKED);
    expect(await run(() => update(opts))).toBe(1);
    expect(state()).toEqual(before);
    const line = p.output.find((l) => l.includes("Refusing to update")) ?? "";
    expect(line).toContain(`Refusing to update kit: it is on the verified-skill.com blocklist (malware, critical): ${REASON}.`);
    expect(line).toMatch(/vskill remove kit(?! --global)/);
    expect(out()).not.toContain("already up to date");
    expect(out()).not.toContain("pinned at");
    expect(net.rawCalls()).toEqual([]);
  });

  it("the control: the same skill updates when it is not blocked", async () => {
    await installed();
    serve(true);
    expect(await run(() => update()), out()).toBe(0);
    expect(text()).toContain("Two.");
    expect(entry().sourceCommitSha).toBe(NEXT);
  });

  it("a user-level copy: the remove command names the user level", async () => {
    serve(false);
    expect(await run(() => add(ID, { global: true })), out()).toBe(0);
    const before = snapshot(join(p.home, ".claude"));
    serve(true, BLOCKED);
    expect(await run(() => update({ global: true }))).toBe(1);
    expect(snapshot(join(p.home, ".claude"))).toEqual(before);
    expect(out()).toContain("vskill remove kit --global");
  });

  it.each([`marketplace:${SPEC}#tools`, `github:${SPEC}#plugin:tools`])("a plugin entry is refused, not skipped (%s)", async (source) => {
    p.lock({ tools: { source, files: ["kit/SKILL.md"], agents: ["claude-code"] } });
    const before = p.lockedSkills();
    serve(false, { blocked: { [`${SPEC}/tools`]: { reason: REASON } } });
    expect(await run(() => update())).toBe(1);
    expect(p.lockedSkills()).toEqual(before);
    expect(out()).toContain("Refusing to update tools");
    expect(out()).not.toContain("plugin — update it with");
  });

  it.each([
    { source: `marketplace:${SPEC}#tools`, skills: ["fine", "kit"] },
    { source: `github:${SPEC}#plugin:tools`, files: ["fine/SKILL.md", "kit/SKILL.md"] },
  ])("a plugin with a blocked skill is refused ($source)", async (fields) => {
    p.lock({ tools: { ...fields, agents: ["claude-code"] } });
    const before = p.lockedSkills();
    serve(false, BLOCKED);
    expect(await run(() => update({ force: true, allowUnverified: true }))).toBe(1);
    expect(p.lockedSkills()).toEqual(before);
    expect(out()).toContain("Refusing to update tools: it is blocked because its skill kit is on the verified-skill.com blocklist");
    expect(out()).toContain(REASON);
    expect(out()).toContain("vskill remove tools");
    expect(out()).not.toContain("plugin — update it with");
  });

  it("a repository block covers every skill of it", async () => {
    const before = await installed("kit", "fine");
    serve(true, { blocked: { [`${SPEC}/*`]: { reason: REASON } } });
    expect(await run(() => update())).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toContain("Refusing to update kit");
    expect(out()).toContain("Refusing to update fine");
  });

  it("a block of the same name in another repository does not apply", async () => {
    await installed();
    serve(true, { blocked: { "someone/else/kit": { reason: REASON } } });
    expect(await run(() => update()), out()).toBe(0);
    expect(text()).toContain("Two.");
  });

  it("the other skills of the run still update, and the exit code stays 1", async () => {
    await installed("kit", "fine");
    const kit = p.lockedSkills().kit;
    serve(true, BLOCKED);
    expect(await run(() => update())).toBe(1);
    expect(text("kit")).toContain("One.");
    expect(p.lockedSkills().kit).toEqual(kit);
    expect(text("fine")).toContain("Two.");
    expect(entry("fine").sourceCommitSha).toBe(NEXT);
  });

  it("Studio reports the refusal as an error with the reason", async () => {
    await installed();
    serve(true, BLOCKED);
    expect(await run(() => update())).toBe(1);
    const { classifyUpdateRun } = await import("../../eval-server/vskill-cli-runner.js");
    const outcome = classifyUpdateRun({ code: 1, stdout: out(), stderr: "", timedOut: false, bundled: false });
    expect(outcome.status).toBe("error");
    expect(outcome.message).toContain(REASON);
  });
});

describe("AC-06: update when verified-skill.com gives no blocklist answer", () => {
  it.each([{}, { force: true, allowUnverified: true, yes: true }])("a public source without a cached list writes nothing (%j)", async (opts) => {
    const before = await installed();
    serve(true, { blocklistDown: true });
    expect(await run(() => update(opts))).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toContain(`Refusing to update kit: ${UNCHECKED}`);
    expect(net.rawCalls()).toEqual([]);
  });

  it.each(["{", "{}", "null", '{"entries":"none"}'])("a cached file without a list is no answer (%s)", async (body) => {
    const before = await installed();
    p.write(p.home, { [CACHE]: body });
    serve(true, { blocklistDown: true });
    expect(await run(() => update())).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toContain(UNCHECKED);
  });

  it("a cached list that blocks the skill still refuses it", async () => {
    const before = await installed();
    cacheList([KIT_ENTRY], 48);
    serve(true, { blocklistDown: true });
    expect(await run(() => update())).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toContain(REASON);
  });

  it("a cached list without the skill lets it update and says how old the list is", async () => {
    await installed();
    cacheList([{ ...KIT_ENTRY, skillName: "other" }], 48);
    serve(true, { blocklistDown: true });
    expect(await run(() => update()), out()).toBe(0);
    expect(text()).toContain("Two.");
    expect(out()).toMatch(/using the blocklist downloaded on \d{4}-\d{2}-\d{2}/);
  });

  it.each([
    ["an error", () => new Response("no", { status: 500 })],
    ["an answer that does not say", () => Response.json({ ok: true })],
  ])("%s from the check falls back to the whole list", async (_what, answer) => {
    const before = await installed();
    serve(true, BLOCKED);
    intercept((url) => (url.includes("/blocklist/check") ? answer() : null));
    expect(await run(() => update())).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toContain(REASON);
  });

  it("an answer without a list is no answer and is not cached", async () => {
    const before = await installed();
    serve(true);
    intercept((url) => (url.includes("/api/v1/blocklist") ? Response.json({ ok: true }) : null));
    expect(await run(() => update())).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toContain(UNCHECKED);
    expect(existsSync(join(p.home, CACHE))).toBe(false);
  });

  it("a pinned skill is skipped as before, with a warning", async () => {
    await installed();
    editEntry({ pinnedVersion: "1.0.0" });
    const before = state();
    serve(true, { blocklistDown: true });
    expect(await run(() => update())).toBe(0);
    expect(state()).toEqual(before);
    expect(out()).toContain(UNCHECKED);
    expect(out()).toContain("pinned at 1.0.0");
  });

  it("a repository GitHub gives no answer about is not taken for a private one", async () => {
    await installed();
    editEntry({ sourceBranch: "main", sourceRefExplicit: true, tier: "UNSCANNED" });
    const before = state();
    serve(true, { blocklistDown: true, metadataRateLimited: true });
    expect(await run(() => update({ allowUnverified: true }))).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toContain(`Refusing to update kit: ${UNCHECKED}`);
  });
});

describe("AC-06: private and local sources", () => {
  const SECRET = "secret-skills";
  function privateSkill(opts: Partial<FakeNetworkOptions> = {}): void {
    p.lock({ kit: { source: `github:${OWNER}/${SECRET}`, sourcePrivate: true, tier: "UNSCANNED", sourceSkillPath: "skills/kit/SKILL.md", agents: ["claude-code"], files: ["SKILL.md"] } });
    p.write(p.project, { ".claude/skills/kit/SKILL.md": named("kit", "Old.") });
    vi.stubEnv("GITHUB_TOKEN", "test-token");
    online({ repos: [{ ...skillRepo(TWO), repo: SECRET, private: true }], ...opts });
  }
  const platformCalls = () => net.calls.filter((c) => c.startsWith("https://verified-skill.com"));

  it("a private skill updates with a warning when the blocklist cannot be read", async () => {
    privateSkill({ blocklistDown: true });
    expect(await run(() => update()), out()).toBe(0);
    expect(text()).toContain("Two.");
    expect(out()).toContain(UNCHECKED);
  });

  it("a private skill is looked up in the downloaded list; no request names it or its repository", async () => {
    privateSkill();
    expect(await run(() => update()), out()).toBe(0);
    expect(text()).toContain("Two.");
    expect(platformCalls()).toEqual(["https://verified-skill.com/api/v1/blocklist"]);
  });

  it("a private skill on the list is refused, without a request that names it", async () => {
    privateSkill({ blocked: { [`${OWNER}/${SECRET}/kit`]: { reason: REASON } } });
    expect(await run(() => update())).toBe(1);
    expect(text()).toContain("Old.");
    expect(out()).toContain(REASON);
    expect(platformCalls()).toEqual(["https://verified-skill.com/api/v1/blocklist"]);
  });

  it("a blocked skill of a private plugin is refused, without a request that names it", async () => {
    privateSkill({ blocked: { [`${OWNER}/${SECRET}/kit`]: { reason: REASON } } });
    p.lock({ tools: { source: `marketplace:${OWNER}/${SECRET}#tools`, skills: ["kit"], agents: ["claude-code"] } });
    expect(await run(() => update())).toBe(1);
    expect(out()).toContain("its skill kit is on the verified-skill.com blocklist");
    expect([...new Set(platformCalls())]).toEqual(["https://verified-skill.com/api/v1/blocklist"]);
  });

  it("a local plugin keeps its reinstall hint and exit 0", async () => {
    p.lock({ tools: { source: "local:tools" } });
    online({ blocklistDown: true });
    expect(await run(() => update())).toBe(0);
    expect(out()).toContain(UNCHECKED);
    expect(out()).toContain("plugin — update it with");
  });
});

describe("AC-06: a registry entry keeps its repository and trust tier", () => {
  const NEW = named("reg-kit", "Two.");
  function registrySkill(record: object, opts: Partial<FakeNetworkOptions> = {}): ReturnType<typeof state> {
    p.lock({ "reg-kit": { source: "registry:reg-kit", tier: "UNSCANNED", agents: ["claude-code"], files: ["SKILL.md"] } });
    p.write(p.project, { ".claude/skills/reg-kit/SKILL.md": named("reg-kit", "One.") });
    online(opts);
    intercept((url) => (/\/api\/v1\/skills\/reg-kit$/.test(url)
      ? Response.json({ skill: { name: "acme/tools/reg-kit", version: "2.0.0", content: NEW, ...record } })
      : null));
    return state();
  }
  const RECORD = { repoUrl: "https://github.com/acme/tools", trustTier: "T3" };

  it("updates when neither blocks it", async () => {
    registrySkill(RECORD);
    expect(await run(() => update()), out()).toBe(0);
    expect(text("reg-kit")).toContain("Two.");
  });

  it("is refused through its repository", async () => {
    const before = registrySkill(RECORD, { blocked: { "acme/tools/reg-kit": { reason: REASON } } });
    expect(await run(() => update({ force: true, allowUnverified: true }))).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toContain(`Refusing to update reg-kit: it is on the verified-skill.com blocklist (malware, critical): ${REASON}`);
  });

  it("is refused through the repository in its name when the record has no repoUrl", async () => {
    const before = registrySkill({ trustTier: "T3" }, { blocked: { "acme/tools/reg-kit": { reason: REASON } } });
    expect(await run(() => update({ allowUnverified: true }))).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toContain(REASON);
  });

  it("is refused at trust tier T0", async () => {
    const before = registrySkill({ ...RECORD, trustTier: "T0" });
    expect(await run(() => update({ force: true, allowUnverified: true }))).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toMatch(/Refusing to update reg-kit: it is blocked on verified-skill\.com \(trust tier T0\)/);
  });

  it("is not written when the blocklist cannot be read", async () => {
    const before = registrySkill(RECORD, { blocklistDown: true });
    expect(await run(() => update({ allowUnverified: true }))).toBe(1);
    expect(state()).toEqual(before);
    expect(out()).toContain(UNCHECKED);
  });

  it("outdated offers no update for it at T0 or on the blocklist", async () => {
    offers.add("reg-kit");
    for (const [record, opts] of [[{ ...RECORD, trustTier: "T0" }, {}], [RECORD, { blocked: { "acme/tools/reg-kit": { reason: REASON } } }]] as const) {
      registrySkill(record, opts);
      const { getOutdatedJson } = await import("../outdated.js");
      const res = await getOutdatedJson({ scope: "project", root: p.project });
      expect(res!.results[0]).toMatchObject({ updateAvailable: false, blocked: true });
    }
  });
});

describe("the tier of an unchanged skill", () => {
  const listed = (bundleHash: string | null) => ({ registry: { [ID]: [{ version: "1.0.0", gitSha: FIRST, bundleHash }] } });
  async function unscanned(): Promise<void> {
    serve(false, listed(null));
    expect(await run(() => add(ID)), out()).toBe(0);
    expect(entry().tier).toBe("UNSCANNED");
  }

  it("becomes VERIFIED once its exact folder is approved, with nothing rewritten", async () => {
    await unscanned();
    const before = snapshot(join(p.project, ".claude"));
    serve(false);
    expect(await run(() => update()), out()).toBe(0);
    expect(entry().tier).toBe("VERIFIED");
    expect(snapshot(join(p.project, ".claude"))).toEqual(before);
    expect(out()).toContain("kit: already up to date");
  });

  it.each([["no hash", null], ["the hash of another folder", `git-tree:${"a".repeat(40)}`]])("stays UNSCANNED with %s", async (_what, hash) => {
    await unscanned();
    serve(false, listed(hash));
    expect(await run(() => update()), out()).toBe(0);
    expect(entry().tier).toBe("UNSCANNED");
  });

  it("loses VERIFIED when no listed version approves the folder", async () => {
    await installed();
    serve(false, listed(`git-tree:${"a".repeat(40)}`));
    expect(await run(() => update()), out()).toBe(0);
    expect(entry().tier).toBe("UNSCANNED");
  });

  it("is not raised over a recorded file the approved folder does not have", async () => {
    await unscanned();
    editEntry({ bundleSha: undefined, files: ["SKILL.md", "scripts/old.sh"] });
    p.write(p.project, { ".claude/skills/kit/scripts/old.sh": "echo old\n" });
    // The second run has a bundle hash recorded by the first one.
    for (let i = 0; i < 2; i++) {
      serve(false);
      expect(await run(() => update()), out()).toBe(0);
      expect(out()).toContain("kit: already up to date");
      expect(entry().tier).toBe("UNSCANNED");
    }
  });

  it.each([
    ["reports a CRITICAL finding", { security: { [ID]: { overallVerdict: "FAIL", providers: [{ provider: "semgrep", status: "FAIL", verdict: "FAIL", criticalCount: 1 }] } } }],
    ["is pending", { security: { [ID]: { overallVerdict: "PENDING", providers: [{ provider: "semgrep", status: "PENDING", verdict: null, criticalCount: 0 }] } } }],
    ["gives no answer", { securityDefault: "unknown" }],
  ] as Array<[string, Partial<FakeNetworkOptions>]>)("is not raised when the security report %s", async (_what, opts) => {
    await unscanned();
    serve(false, opts);
    expect(await run(() => update()), out()).toBe(0);
    expect(entry().tier).toBe("UNSCANNED");
  });

  it("is not raised while another agent holds an earlier copy", async () => {
    await unscanned();
    editEntry({ agents: ["claude-code", "cursor"], stale: { agents: ["cursor"], files: ["SKILL.md"] } });
    serve(false);
    expect(await run(() => update({ agent: "claude-code" })), out()).toBe(0);
    expect(entry().tier).toBe("UNSCANNED");
  });
});

describe("outdated", () => {
  const rows = async () => {
    const { getOutdatedJson } = await import("../outdated.js");
    const res = await getOutdatedJson({ scope: "project", root: p.project });
    return Object.fromEntries(res!.results.map((r) => [r.name, r]));
  };

  it("offers no update for a blocked skill, and still offers the others", async () => {
    await installed("kit", "fine");
    serve(true, BLOCKED);
    const res = await rows();
    expect(res[ID]).toMatchObject({ updateAvailable: false, blocked: true });
    expect(res[ID].blockedReason).toContain(REASON);
    expect(res[`${SPEC}/fine`].updateAvailable).toBe(true);
    expect(res[`${SPEC}/fine`].blocked).toBeUndefined();
  });

  it("names the blocked skill and its remove command, and does not call it up to date", async () => {
    await installed();
    serve(true, BLOCKED);
    const { outdatedCommand } = await import("../outdated.js");
    expect(await run(() => outdatedCommand({}))).toBe(0);
    expect(out()).toContain(REASON);
    expect(out()).toContain("vskill remove kit");
    expect(out()).not.toContain("All skills are up to date");
    expect(out()).not.toContain("have updates available");
  });

  it("offers no update when the blocklist cannot be read, as update would refuse it", async () => {
    await installed();
    serve(true, { blocklistDown: true });
    const row = (await rows())[ID];
    expect(row.updateAvailable).toBe(false);
    expect(row.warning).toContain(UNCHECKED);
  });
});
