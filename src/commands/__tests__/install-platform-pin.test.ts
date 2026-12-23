// A public skill with an approved version on verified-skill.com installs the
// commit that version was scanned at, and is VERIFIED only when the fetched
// folder's Git tree SHA equals the version's bundle hash (`git-tree:<sha>`).
// The lockfile's own `v1:` bundle hash is never compared with it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeNetwork, folderTreeHash, sha256, type FakeNetworkOptions, type FakeRepo } from "./helpers/fake-network.js";
import { computeBundleSha } from "../../lockfile/bundle-hash.js";

const state = vi.hoisted(() => ({
  lock: null as null | { skills: Record<string, Record<string, unknown>>; agents: string[] },
  installed: [] as Array<{ skillName: string; rawContent: string }>,
}));

vi.mock("../../lib/keychain.js", () => ({
  getDefaultKeychain: () => ({ getGitHubToken: () => null, getVskillToken: () => null }),
}));
vi.mock("../../agents/agents-registry.js", () => ({
  detectInstalledAgents: async () => [
    { id: "claude-code", displayName: "Claude Code", localSkillsDir: ".claude/skills", globalSkillsDir: "~/.claude/skills" },
  ],
  AGENTS_REGISTRY: [],
}));
vi.mock("../../installer/multi-install.js", () => ({
  installSkillToAgents: (o: { skillName: string; rawContent: string }) => {
    state.installed.push({ skillName: o.skillName, rawContent: o.rawContent });
    return [`/project/.claude/skills/${o.skillName}`];
  },
}));
vi.mock("../../lockfile/index.js", () => ({
  readLockfile: () => state.lock,
  ensureLockfile: () => (state.lock ??= { skills: {}, agents: [] }),
  writeLockfile: () => {},
  removeSkillFromLock: () => {},
}));
vi.mock("../../blocklist/blocklist.js", () => ({
  checkInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false }),
  checkLocalInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false }),
}));

const SHA_V1 = "a".repeat(40);
const SHA_V2 = "b".repeat(40);
const SHA_HEAD = "c".repeat(40);
const md = (v: string, body: string) => `---\nname: lint\ndescription: Lints\nversion: ${v}\n---\n# ${body}\n`;

const V1 = { "skills/lint/SKILL.md": md("1.0.0", "Lint v1"), "skills/lint/scripts/check.sh": "echo one\n" };
const V2 = { "skills/lint/SKILL.md": md("2.0.0", "Lint v2"), "skills/lint/scripts/check.sh": "echo two\n" };
const HEAD_FILES = { "skills/lint/SKILL.md": md("3.0.0", "Lint HEAD"), "skills/lint/scripts/check.sh": "echo head\n" };

function repo(overrides: Partial<FakeRepo> = {}): FakeRepo {
  return {
    owner: "acme",
    repo: "tools",
    defaultBranch: "main",
    headSha: SHA_HEAD,
    commits: { [SHA_V1]: V1, [SHA_V2]: V2, [SHA_HEAD]: HEAD_FILES },
    ...overrides,
  };
}

const version = (v: string, gitSha: string, files: Record<string, string>, bundleHash: string | null | undefined) => ({
  version: v,
  gitSha,
  contentHash: sha256(files["skills/lint/SKILL.md"]),
  bundleHash,
});
const tree = (files: Record<string, string>) => folderTreeHash(files, "skills/lint");

let net: ReturnType<typeof createFakeNetwork>;
let out: string[];

function useNetwork(opts: Omit<FakeNetworkOptions, "repos"> & { repos?: FakeRepo[] }) {
  net = createFakeNetwork({ repos: [repo()], ...opts });
  vi.stubGlobal("fetch", vi.fn(net.fetch));
}

async function install(source: string, opts: Record<string, unknown> = {}) {
  const { addCommand } = await import("../add.js");
  await addCommand(source, { yes: true, ...opts });
}

const text = () => out.join("\n");
const rawRefs = () => net.rawCalls().filter((u) => u.endsWith("/skills/lint/SKILL.md"));

beforeEach(() => {
  vi.resetModules();
  state.lock = null;
  state.installed = [];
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
  vi.restoreAllMocks();
});

describe("default install pins to the approved version's commit", () => {
  it("reads the approved commit, not HEAD, and records VERIFIED on a tree match", async () => {
    useNetwork({ registry: { "acme/tools/lint": [version("2.0.0", SHA_V2, V2, tree(V2)), version("1.0.0", SHA_V1, V1, tree(V1))] } });
    await install("acme/tools/lint");
    expect(state.installed[0].rawContent).toContain("Lint v2");
    expect(rawRefs().some((u) => u.includes(`/${SHA_V2}/`))).toBe(true);
    expect(rawRefs().some((u) => u.includes(`/${SHA_HEAD}/`) || u.includes("/main/"))).toBe(false);
    const entry = state.lock!.skills.lint;
    expect(entry.tier).toBe("VERIFIED");
    expect(entry.sourceCommitSha).toBe(SHA_V2);
    // A default pin is not a user pin: the branch stays, nothing is pinned.
    expect(entry.sourceBranch).toBe("main");
    expect(entry.pinnedVersion).toBeUndefined();
    expect(entry.sourceRefExplicit).toBeUndefined();
    expect(entry.version).toBe("2.0.0");
    expect(text()).toContain("Reading verified-skill.com version 2.0.0");
    expect(text()).toContain("approved bundle of verified-skill.com version 2.0.0: VERIFIED");
  });

  it("pins each skill of an owner/repo install the same way", async () => {
    useNetwork({ registry: { "acme/tools/lint": [version("2.0.0", SHA_V2, V2, tree(V2))] } });
    await install("acme/tools");
    expect(state.installed[0].rawContent).toContain("Lint v2");
    expect(state.lock!.skills.lint.sourceCommitSha).toBe(SHA_V2);
    expect(state.lock!.skills.lint.tier).toBe("VERIFIED");
  });

  const GONE = "d".repeat(40);
  const DOCS_HEAD = repo({ commits: { [SHA_V1]: V1, [SHA_V2]: V2, [SHA_HEAD]: { "skills/lint/SKILL.md": md("3.0.0", "Lint HEAD") } } });

  it.each(["acme/tools/lint", "acme/tools"])(
    "%s: reading HEAD instead of a missing approved commit is unverified, so scripts need the flag",
    async (source) => {
      useNetwork({ registry: { "acme/tools/lint": [version("2.0.0", GONE, V2, tree(V2))] } });
      const failed = await install(source).then(() => null, (e: Error) => e.message);
      expect(state.installed).toEqual([]);
      if (source === "acme/tools/lint") expect(failed).toBe("exit:3");
      expect(text()).toContain("has no SKILL.md at this path; reading the default branch instead");
      expect(text()).toContain("is not a version verified-skill.com scanned for this skill");
      expect(text()).toContain("scripts/check.sh (script)");
    },
  );

  it.each(["acme/tools/lint", "acme/tools"])(
    "%s: a docs-only HEAD read instead of a missing approved commit installs with the note",
    async (source) => {
      useNetwork({ repos: [DOCS_HEAD], registry: { "acme/tools/lint": [version("2.0.0", GONE, V2, tree(V2))] } });
      await install(source);
      expect(state.installed[0].rawContent).toContain("Lint HEAD");
      expect(state.lock!.skills.lint.tier).toBe("UNSCANNED");
      expect(text()).toContain("Not verified by the platform; local scan clean");
    },
  );

  it("never asks the registry for a private repository", async () => {
    useNetwork({
      repos: [repo({ private: true })],
      registry: { "acme/tools/lint": [version("2.0.0", SHA_V2, V2, tree(V2))] },
    });
    await install("acme/tools/lint").catch(() => {});
    expect(net.calls.some((u) => u.includes("verified-skill.com") && u.includes("lint"))).toBe(false);
  });
});

describe("VERIFIED needs the folder's tree to equal the approved bundle hash", () => {
  // Without an approved tree the folder (it ships a script) is unverified,
  // so these label checks install with --allow-unverified.
  it("a version without a bundle hash is labelled unverified-by-bundle, not VERIFIED", async () => {
    useNetwork({ registry: { "acme/tools/lint": [version("2.0.0", SHA_V2, V2, null)] } });
    await install("acme/tools/lint", { allowUnverified: true });
    expect(state.lock!.skills.lint.tier).toBe("UNSCANNED");
    expect(text()).toContain("SKILL.md matches verified-skill.com version 2.0.0, but that version has no bundle hash");
  });

  it("a different tree at the approved commit is not VERIFIED", async () => {
    useNetwork({ registry: { "acme/tools/lint": [version("2.0.0", SHA_V2, V2, tree(V1))] } });
    await install("acme/tools/lint", { allowUnverified: true });
    expect(state.lock!.skills.lint.tier).toBe("UNSCANNED");
    expect(text()).toContain("the skill folder differs from every approved bundle");
  });

  it("never compares a lockfile v1 hash with the registry's bundle hash", async () => {
    const v1Hash = computeBundleSha({ "SKILL.md": V2["skills/lint/SKILL.md"], "scripts/check.sh": V2["skills/lint/scripts/check.sh"] });
    useNetwork({ registry: { "acme/tools/lint": [version("2.0.0", SHA_V2, V2, v1Hash)] } });
    await install("acme/tools/lint", { allowUnverified: true });
    expect(state.lock!.skills.lint.bundleSha).toBe(v1Hash);
    expect(state.lock!.skills.lint.tier).toBe("UNSCANNED");
  });
});

describe("an explicit version or ref wins and is labelled by what was checked", () => {
  it("--version installs that version's commit and pins it", async () => {
    useNetwork({ registry: { "acme/tools/lint": [version("2.0.0", SHA_V2, V2, tree(V2)), version("1.0.0", SHA_V1, V1, tree(V1))] } });
    await install("acme/tools/lint@1.0.0");
    expect(state.installed[0].rawContent).toContain("Lint v1");
    expect(state.lock!.skills.lint.pinnedVersion).toBe("1.0.0");
    expect(state.lock!.skills.lint.sourceRefExplicit).toBeUndefined();
    expect(state.lock!.skills.lint.tier).toBe("VERIFIED");
    expect(text()).toContain("approved bundle of verified-skill.com version 1.0.0");
  });

  it("a deep link at an older approved commit is VERIFIED as that version", async () => {
    useNetwork({ registry: { "acme/tools/lint": [version("2.0.0", SHA_V2, V2, tree(V2)), version("1.0.0", SHA_V1, V1, tree(V1))] } });
    await install(`https://github.com/acme/tools/tree/${SHA_V1}/skills/lint`);
    expect(state.installed[0].rawContent).toContain("Lint v1");
    expect(state.lock!.skills.lint.sourceCommitSha).toBe(SHA_V1);
    expect(state.lock!.skills.lint.sourceRefExplicit).toBe(true);
    expect(state.lock!.skills.lint.tier).toBe("VERIFIED");
    expect(text()).toContain("approved bundle of verified-skill.com version 1.0.0");
  });

  it("a deep link at an unapproved commit is unverified: scripts need the flag", async () => {
    useNetwork({ registry: { "acme/tools/lint": [version("2.0.0", SHA_V2, V2, tree(V2))] } });
    await expect(install(`https://github.com/acme/tools/tree/${SHA_HEAD}/skills/lint`)).rejects.toThrow("exit:3");
    expect(state.installed).toEqual([]);
    expect(text()).toContain(`Reading ${SHA_HEAD} as given`);
  });

  it("a deep link at an unapproved commit installs with --allow-unverified and stays UNSCANNED", async () => {
    useNetwork({ registry: { "acme/tools/lint": [version("2.0.0", SHA_V2, V2, tree(V2))] } });
    await install(`https://github.com/acme/tools/tree/${SHA_HEAD}/skills/lint`, { allowUnverified: true });
    expect(state.installed[0].rawContent).toContain("Lint HEAD");
    expect(state.lock!.skills.lint.tier).toBe("UNSCANNED");
    expect(state.lock!.skills.lint.sourceRefExplicit).toBe(true);
  });
});
