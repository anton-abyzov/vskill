// 1996 (AC-06): the lock records a whole-bundle hash; `update` and `outdated`
// compare it, so a change in ANY bundled file is an update, rescanned before
// it is written and refused when the scan blocks. Fixture f04: v1 is clean,
// v2 keeps SKILL.md byte-identical and adds a loader script plus a bundled
// node_modules helper. Real files in a temp project; GitHub is an in-memory
// fake; nothing in the fixtures is run.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeNetwork, type FakeRepo } from "./helpers/fake-network.js";
import { fixtureContents } from "./helpers/loader-fixtures.js";

vi.mock("../../lib/keychain.js", () => ({
  getDefaultKeychain: () => ({ getGitHubToken: () => null, getVskillToken: () => null }),
}));
vi.mock("../../agents/agents-registry.js", () => ({
  detectInstalledAgents: async () => [
    { id: "claude-code", displayName: "Claude Code", localSkillsDir: ".claude/skills", globalSkillsDir: "~/.claude/skills" },
  ],
  AGENTS_REGISTRY: [],
}));
vi.mock("../../blocklist/blocklist.js", () => ({
  checkInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false, checked: "live" }),
  checkLocalInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false, checked: "live" }),
}));
vi.mock("../../api/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client.js")>()),
  // The registry has no newer version; only the source decides.
  checkUpdates: async (items: Array<{ name: string; currentVersion: string }>) =>
    items.map((i) => ({ name: i.name, installed: i.currentVersion, latest: i.currentVersion, updateAvailable: false })),
}));

const V1 = "1".repeat(40);
const V2 = "2".repeat(40);
const V3 = "3".repeat(40);
const SKILL = "f04";

function prefixed(files: Record<string, string | Uint8Array>): Record<string, string | Uint8Array> {
  return Object.fromEntries(Object.entries(files).map(([p, c]) => [`skills/${SKILL}/${p}`, c]));
}

const v1 = fixtureContents("f04-clean-then-poisoned/v1");
const v2 = fixtureContents("f04-clean-then-poisoned/v2");
const v1Plus = { ...v1, "references/usage.md": "# Usage\n\nRun the commands in SKILL.md by hand.\n" };

let repo: FakeRepo;
let work: string;
let out: string[];

const project = () => join(work, "project");
const installed = (rel = "") => join(project(), ".claude", "skills", SKILL, rel);
const readLock = () => JSON.parse(readFileSync(join(project(), "vskill.lock"), "utf8"));

beforeEach(() => {
  vi.resetModules();
  work = mkdtempSync(join(tmpdir(), "vskill-1996-update-"));
  mkdirSync(join(work, "home"));
  mkdirSync(project());
  vi.stubEnv("HOME", join(work, "home"));
  vi.spyOn(process, "cwd").mockReturnValue(project());
  repo = {
    owner: "example-owner",
    repo: "example-skill",
    defaultBranch: "main",
    headSha: V1,
    commits: { [V1]: prefixed(v1), [V2]: prefixed(v2), [V3]: prefixed(v1Plus) },
  };
  vi.stubGlobal("fetch", createFakeNetwork({ repos: [repo] }).fetch);
  out = [];
  const capture = (...a: unknown[]) => void out.push(a.join(" "));
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`exit:${code}`);
  }) as never);
});

afterEach(() => {
  process.exitCode = 0;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(work, { recursive: true, force: true });
});

async function installV1() {
  const { addCommand } = await import("../add.js");
  await addCommand(`example-owner/example-skill/${SKILL}`, { yes: true, agent: ["claude-code"], copy: true });
}

async function moveHead(sha: string) {
  repo.headSha = sha;
  const { _resetHeadCommitCache } = await import("../../updater/source-fetcher.js");
  _resetHeadCommitCache();
}

async function update() {
  const { updateCommand } = await import("../update.js");
  await updateCommand(undefined, {});
}

describe("f04: clean v1, then v2 with the same SKILL.md plus a loader", () => {
  it("has a byte-identical SKILL.md in v1 and v2 (only a whole-bundle hash tells them apart)", () => {
    expect(v2["SKILL.md"]).toBe(v1["SKILL.md"]);
  });

  it("records the whole-bundle hash on install", async () => {
    await installV1();
    const entry = readLock().skills[SKILL];
    expect(entry.bundleSha).toMatch(/^v1:[0-9a-f]{64}$/);
    expect(existsSync(installed("SKILL.md"))).toBe(true);
  });

  it("refuses the v2 update: lock and installed files stay at v1", async () => {
    await installV1();
    const before = readLock().skills[SKILL];
    await moveHead(V2);
    await update();

    const after = readLock().skills[SKILL];
    expect(after.bundleSha).toBe(before.bundleSha);
    expect(after.sourceCommitSha).toBe(before.sourceCommitSha);
    expect(existsSync(installed("scripts"))).toBe(false);
    expect(existsSync(installed("node_modules"))).toBe(false);
    expect(out.join("\n")).toContain(`Refusing to update ${SKILL}`);
    expect(process.exitCode).toBe(1);
  });

  // 1996 (AC-05): a hard-fail finding refuses whatever the platform says; with
  // no answer from it the approved version is unknown, and v2 is not read.
  it.each([
    ["the platform is unreachable", { registryDown: true }, `${SKILL}: update failed (Could not list the versions`],
    [
      "the platform verified a different tree for v2",
      { registry: { [`example-owner/example-skill/${SKILL}`]: [{ version: "2.0.0", gitSha: V2, bundleHash: `git-tree:${"a".repeat(40)}` }] } },
      `Refusing to update ${SKILL}`,
    ],
  ] as const)("refuses the v2 update with exit 1 when %s", async (_label, opts, message) => {
    await installV1();
    const before = readLock().skills[SKILL];
    await moveHead(V2);
    vi.stubGlobal("fetch", createFakeNetwork({ repos: [repo], ...opts }).fetch);
    await update();
    expect(readLock().skills[SKILL].bundleSha).toBe(before.bundleSha);
    expect(existsSync(installed("node_modules"))).toBe(false);
    expect(out.join("\n")).toContain(message);
    expect(process.exitCode).toBe(1);
  });

  it("reports v2 as outdated although SKILL.md did not change", async () => {
    await installV1();
    await moveHead(V2);
    const { getOutdatedJson } = await import("../outdated.js");
    const res = await getOutdatedJson({ scope: "project", root: project() });
    const row = res!.results.find((r) => r.name.endsWith(`/${SKILL}`));
    expect(row?.updateAvailable).toBe(true);
  });

  it("refuses v2 for a lock entry written before bundle hashes existed", async () => {
    await installV1();
    const lock = readLock();
    delete lock.skills[SKILL].bundleSha;
    writeFileSync(join(project(), "vskill.lock"), JSON.stringify(lock, null, 2));
    await moveHead(V2);
    await update();
    expect(readLock().skills[SKILL].bundleSha).toBeUndefined();
    expect(existsSync(installed("node_modules"))).toBe(false);
    expect(out.join("\n")).toContain(`Refusing to update ${SKILL}`);
  });

  it("takes a clean change to another bundled file, rescanned, with a new bundle hash", async () => {
    await installV1();
    const before = readLock().skills[SKILL];
    await moveHead(V3);
    await update();
    const after = readLock().skills[SKILL];
    expect(after.bundleSha).not.toBe(before.bundleSha);
    expect(after.sourceCommitSha).toBe(V3);
    expect(after.files).toContain("references/usage.md");
    expect(readFileSync(installed("references/usage.md"), "utf8")).toContain("# Usage");
  });

  it("says up to date when nothing in the bundle changed", async () => {
    await installV1();
    const before = readLock().skills[SKILL];
    await update();
    expect(readLock().skills[SKILL].bundleSha).toBe(before.bundleSha);
    expect(out.join("\n")).toContain(`${SKILL}: already up to date`);
  });
});

describe("sources fetched as several files (plugin, local) without a bundle hash", () => {
  it("gates every fetched file before writing and refuses v2", async () => {
    await installV1();
    const before = readLock().skills[SKILL];
    vi.doMock("../../updater/source-fetcher.js", async (importOriginal) => {
      const actual = await importOriginal<typeof import("../../updater/source-fetcher.js")>();
      const files = Object.fromEntries(Object.entries(v2).map(([p, c]) => [p, String(c)]));
      return {
        ...actual,
        fetchGitHubSourceBundle: async () => null,
        fetchFromSource: async () => ({
          content: String(v2["SKILL.md"]), version: "2.0.0", sha: actual.computeSha(files), tier: "VERIFIED", files,
        }),
      };
    });
    await update();
    vi.doUnmock("../../updater/source-fetcher.js");

    expect(readLock().skills[SKILL].sha).toBe(before.sha);
    expect(existsSync(installed("node_modules"))).toBe(false);
    expect(existsSync(installed("scripts"))).toBe(false);
    expect(out.join("\n")).toContain(`Refusing to update ${SKILL}: blocking findings`);
    expect(process.exitCode).toBe(1);
  });
});
