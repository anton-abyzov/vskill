// 1996: every install path writes only files the install gate was handed.
// Each case records what gateBundle received, runs a real install into a
// temp project, and checks every file written under a skills folder against
// those lists (same name, same bytes; SKILL.md may get a front matter
// rewrite). The bundle hash covers the same list. Everything here is inert
// text; nothing is run and the network is an in-memory fake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createFakeNetwork, type FakeNetworkOptions, type FakeRepo } from "./helpers/fake-network.js";

type Files = Record<string, string | Uint8Array>;
const rec = vi.hoisted(() => ({
  gated: [] as Array<Record<string, string | Uint8Array>>,
  registry: null as null | { content: string; version: string },
}));

vi.mock("../bundle-gate.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../bundle-gate.js")>();
  return {
    ...real,
    gateBundle: (files: Record<string, string | Uint8Array>, opts?: Parameters<typeof real.gateBundle>[1]) => {
      rec.gated.push({ ...files });
      return real.gateBundle(files, opts);
    },
  };
});
vi.mock("../../api/client.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../api/client.js")>();
  return {
    ...real,
    // For the registry cases: search is down, so a bare name goes to the registry lookup.
    searchSkills: async (...a: Parameters<typeof real.searchSkills>) => {
      if (rec.registry) throw new Error("search unavailable");
      return real.searchSkills(...a);
    },
    getSkill: async (name: string) => (rec.registry ? { ...rec.registry, name, author: "example-author" } : real.getSkill(name)),
  };
});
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

const OWNER = "example-owner";
const REPO = "example-skills";
const HEAD = "5".repeat(40);
const SKILL_MD = "---\nname: kit\ndescription: Notes.\n---\n\n# kit\n\nRead the notes before answering.\n";
const NOTES = "# Notes\n\nAnswer briefly.\n";

let work: string;
const project = () => join(work, "project");

beforeEach(() => {
  vi.resetModules();
  rec.gated.length = 0;
  rec.registry = null;
  work = mkdtempSync(join(tmpdir(), "vskill-1996-gated-"));
  mkdirSync(join(work, "home"));
  mkdirSync(project());
  vi.stubEnv("HOME", join(work, "home"));
  vi.spyOn(process, "cwd").mockReturnValue(project());
  for (const m of ["log", "error", "warn"] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`exit:${code}`);
  }) as never);
  process.exitCode = 0;
});
afterEach(() => {
  process.exitCode = 0;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(work, { recursive: true, force: true });
});

/** Every regular file under a `skills` folder of the project (symlinks not followed). */
function writtenSkillFiles(): string[] {
  return readdirSync(project(), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath ?? (e as unknown as { path: string }).path, e.name))
    .filter((p) => p.slice(project().length).split("/").includes("skills"));
}

const bytesOf = (c: string | Uint8Array) => (typeof c === "string" ? Buffer.from(c, "utf8") : Buffer.from(c));
const body = (b: Buffer) => b.toString("utf8").replace(/^---\n[\s\S]*?\n---\n/, "");

/** Fails for any written file no gated list holds under the same name with the same bytes. */
function expectOnlyGatedWrites(): void {
  const gated = rec.gated.flatMap((files) => Object.entries(files));
  expect(gated.length).toBeGreaterThan(0);
  const written = writtenSkillFiles();
  expect(written.length).toBeGreaterThan(0);
  for (const file of written) {
    const name = basename(file);
    const bytes = readFileSync(file);
    const match = gated.some(([p, c]) => basename(p) === name &&
      (name === "SKILL.md" ? body(bytesOf(c)) === body(bytes) : bytesOf(c).equals(bytes)));
    expect(match, `${file.slice(project().length + 1)} was written but never gated`).toBe(true);
  }
}

function useNetwork(opts: FakeNetworkOptions) {
  vi.stubGlobal("fetch", createFakeNetwork(opts).fetch);
}

function repoAt(commit: Files, marketplace?: string): FakeRepo {
  return { owner: OWNER, repo: REPO, defaultBranch: "main", headSha: HEAD, commits: { [HEAD]: commit }, marketplace };
}

const prefixed = (dir: string, files: Files): Files =>
  Object.fromEntries(Object.entries(files).map(([p, c]) => [`${dir}/${p}`, c]));

/** A local plugin folder; files are created at run time, since a repo cannot hold some of these names. */
function localPlugin(files: Record<string, string>): string {
  const base = join(work, "local");
  for (const [rel, content] of Object.entries(files)) {
    const full = join(base, "plugins", "kit", rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return base;
}

describe("--plugin-dir writes exactly the gated files", () => {
  const VCS_NAMED = { ".git": "gitdir: elsewhere\n", ".hg": "placeholder\n", "sub/.svn": "placeholder\n" };

  it("a regular file named like a version control folder is gated, so the bundle is not inert", async () => {
    const base = localPlugin({ "SKILL.md": SKILL_MD, "references/notes.md": NOTES, ...VCS_NAMED });
    const { addCommand } = await import("../add.js");
    await expect(addCommand("", { pluginDir: base, plugin: "kit", agent: ["claude-code"] } as never)).rejects.toThrow("exit:3");
    const keys = rec.gated.flatMap((f) => Object.keys(f));
    for (const name of Object.keys(VCS_NAMED)) expect(keys).toContain(name);
    expect(existsSync(join(project(), ".claude"))).toBe(false);
  });

  it("with --allow-unverified it writes those files from the gated bytes, and the hash covers them", async () => {
    const base = localPlugin({
      "SKILL.md": SKILL_MD, "references/notes.md": NOTES, ...VCS_NAMED,
      "sub2/.git/HEAD": "ref: refs/heads/main\n",
    });
    const { addCommand } = await import("../add.js");
    await addCommand("", { pluginDir: base, plugin: "kit", agent: ["claude-code"], allowUnverified: true } as never);
    expect(process.exitCode).toBe(0);
    expectOnlyGatedWrites();
    const root = join(project(), ".claude", "skills", "kit");
    for (const name of Object.keys(VCS_NAMED)) expect(existsSync(join(root, name))).toBe(true);
    // A version control folder is neither gated nor written.
    expect(rec.gated.flatMap((f) => Object.keys(f)).some((k) => k.startsWith("sub2/"))).toBe(false);
    expect(existsSync(join(root, "sub2"))).toBe(false);
    const { computeBundleSha } = await import("../../lockfile/bundle-hash.js");
    const lock = JSON.parse(readFileSync(join(project(), "vskill.lock"), "utf8"));
    expect(lock.skills.kit.bundleSha).toBe(computeBundleSha(rec.gated[0]));
  });

  it("a name with a backslash is never read, so never written", async () => {
    const base = localPlugin({ "SKILL.md": SKILL_MD, "sub/x.md": NOTES, "sub\\x.md": "# Other\n" });
    const { addCommand } = await import("../add.js");
    await addCommand("", { pluginDir: base, plugin: "kit", agent: ["claude-code"] } as never);
    expect(rec.gated.flatMap((f) => Object.keys(f)).some((k) => k.includes("\\"))).toBe(false);
    expectOnlyGatedWrites();
    expect(readFileSync(join(project(), ".claude", "skills", "kit", "sub", "x.md"), "utf8")).toBe(NOTES);
  });

  it("a markdown-only plugin still installs with no question", async () => {
    const base = localPlugin({ "SKILL.md": SKILL_MD, "references/notes.md": NOTES });
    const { addCommand } = await import("../add.js");
    await addCommand("", { pluginDir: base, plugin: "kit", agent: ["claude-code"] } as never);
    expect(process.exitCode).toBe(0);
    expectOnlyGatedWrites();
    // The check itself fails on a file no gate saw.
    writeFileSync(join(project(), ".claude", "skills", "kit", "stray.md"), "# Stray\n");
    expect(() => expectOnlyGatedWrites()).toThrow(/never gated/);
  });
});

describe("GitHub install paths write only gated files", () => {
  const SKILL_FILES: Files = {
    "SKILL.md": SKILL_MD, "references/notes.md": NOTES, ".hg/hgrc": "placeholder\n", "sub/.svn/entries": "placeholder\n",
  };

  it("a single discovered skill: same list for gate, hash and write", async () => {
    useNetwork({ repos: [repoAt(prefixed("skills/kit", SKILL_FILES))], registryDown: true });
    const { addCommand } = await import("../add.js");
    await addCommand(`${OWNER}/${REPO}`, { yes: true, agent: ["claude-code"], copy: true, allowUnverified: true } as never);
    expect(process.exitCode).toBe(0);
    expectOnlyGatedWrites();
    const { computeBundleSha } = await import("../../lockfile/bundle-hash.js");
    const lock = JSON.parse(readFileSync(join(project(), "vskill.lock"), "utf8"));
    expect(lock.skills.kit.bundleSha).toBe(computeBundleSha(SKILL_FILES));
    // The installed folder-named files count: changing one changes the hash.
    expect(lock.skills.kit.bundleSha).not.toBe(computeBundleSha({ ...SKILL_FILES, ".hg/hgrc": "changed\n" }));
    expect(existsSync(join(project(), ".claude", "skills", "kit", ".hg", "hgrc"))).toBe(true);
  });

  it("update of a single skill writes only the files it gated", async () => {
    const repo = repoAt(prefixed("skills/kit", { "SKILL.md": SKILL_MD, "references/notes.md": NOTES }));
    const next = "8".repeat(40);
    repo.commits[next] = prefixed("skills/kit", SKILL_FILES);
    useNetwork({ repos: [repo], registryDown: false });
    const { addCommand } = await import("../add.js");
    await addCommand(`${OWNER}/${REPO}`, { yes: true, agent: ["claude-code"], copy: true } as never);
    repo.headSha = next;
    (await import("../../updater/source-fetcher.js"))._resetHeadCommitCache();
    rec.gated.length = 0;
    const { updateCommand } = await import("../update.js");
    await updateCommand(undefined, { allowUnverified: true } as never);
    expect(existsSync(join(project(), ".claude", "skills", "kit", ".hg", "hgrc"))).toBe(true);
    expectOnlyGatedWrites();
  });

  it("an owner/repo/skill install", async () => {
    useNetwork({ repos: [repoAt(prefixed("skills/kit", SKILL_FILES))], registryDown: true });
    const { addCommand } = await import("../add.js");
    await addCommand(`${OWNER}/${REPO}/kit`, { yes: true, agent: ["claude-code"], copy: true, allowUnverified: true } as never);
    expect(existsSync(join(project(), ".claude", "skills", "kit", "sub", ".svn", "entries"))).toBe(true);
    expectOnlyGatedWrites();
  });

  it("--repo --all", async () => {
    const marketplace = JSON.stringify({ name: "example", plugins: [
      { name: "tools", source: "./plugins/tools", version: "1.0.0" },
      { name: "docs", source: "./plugins/docs", version: "1.0.0" },
    ] });
    const commit = {
      ...prefixed("plugins/tools/skills/kit", SKILL_FILES),
      ...prefixed("plugins/docs/skills/notes", { "SKILL.md": SKILL_MD.replace(/kit/g, "notes"), "references/more.md": NOTES }),
    };
    useNetwork({ repos: [repoAt(commit, marketplace)], registryDown: true });
    const { addCommand } = await import("../add.js");
    await addCommand("", { repo: `${OWNER}/${REPO}`, all: true, yes: true, agent: ["claude-code"], allowUnverified: true } as never);
    expect(writtenSkillFiles().some((f) => f.endsWith("more.md"))).toBe(true);
    expectOnlyGatedWrites();
  });

  it("a marketplace plugin", async () => {
    const marketplace = JSON.stringify({ name: "example", plugins: [{ name: "kit", source: "./plugins/kit", version: "1.0.0" }] });
    useNetwork({ repos: [repoAt(prefixed("plugins/kit/skills/kit", SKILL_FILES), marketplace)], registryDown: true });
    const { addCommand } = await import("../add.js");
    await addCommand(`${OWNER}/${REPO}`, { yes: true, agent: ["claude-code"], copy: true, allowUnverified: true } as never);
    expectOnlyGatedWrites();
  });

  it("--repo --plugin with a skill and commands", async () => {
    const marketplace = JSON.stringify({ name: "example", plugins: [{ name: "tools", source: "./plugins/tools", version: "1.0.0" }] });
    const commit = {
      ...prefixed("plugins/tools/skills/kit", SKILL_FILES),
      "plugins/tools/commands/go.md": "# Go\n\nSay hello.\n",
    };
    useNetwork({ repos: [repoAt(commit, marketplace)], registryDown: true });
    const { addCommand } = await import("../add.js");
    await addCommand("tools", { repo: `${OWNER}/${REPO}`, plugin: "tools", yes: true, agent: ["claude-code"], allowUnverified: true } as never);
    expectOnlyGatedWrites();
    expect(writtenSkillFiles().some((f) => f.endsWith("go.md"))).toBe(true);
  });
});

describe("registry installs and updates write only gated files", () => {
  it("an inline registry install, then a registry update", async () => {
    vi.stubGlobal("fetch", createFakeNetwork({ repos: [], registryDown: true }).fetch);
    rec.registry = { content: SKILL_MD, version: "1.0.0" };
    const { addCommand } = await import("../add.js");
    await addCommand("kit", { yes: true, agent: ["claude-code"] } as never);
    expectOnlyGatedWrites();
    rec.gated.length = 0;
    rec.registry = { content: SKILL_MD.replace("before answering", "in full"), version: "1.0.1" };
    const { updateCommand } = await import("../update.js");
    await updateCommand(undefined, {});
    expect(readFileSync(join(project(), ".claude", "skills", "kit", "SKILL.md"), "utf8")).toContain("in full");
    expectOnlyGatedWrites();
  });
});
