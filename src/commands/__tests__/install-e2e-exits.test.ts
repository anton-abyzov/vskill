// 1996: end-to-end checks of three install and update outcomes: a registry
// install refuses a typed name that is not one folder name; an update from
// a source with no exact-tree verdict records tier UNSCANNED; a
// multi-skill repository install exits 1 when one skill is refused. Real
// files in a temp project; the registry client and GitHub are in-memory
// fakes; everything here is inert text and nothing is run.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeNetwork } from "./helpers/fake-network.js";

const registry = vi.hoisted(() => ({
  skill: null as null | { name: string; content: string; version: string; tier?: string },
}));

vi.mock("../../api/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client.js")>()),
  // Search is down, so a bare name goes to the registry lookup.
  searchSkills: async () => {
    throw new Error("search unavailable");
  },
  getSkill: async (name: string) => {
    if (!registry.skill) throw Object.assign(new Error("not found"), { status: 404 });
    return { ...registry.skill, name, author: "example-author" };
  },
  checkUpdates: async () => [],
  reportInstall: async () => {},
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
vi.mock("../../blocklist/blocklist.js", () => ({
  checkInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false, checked: "live" }),
  checkLocalInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false, checked: "live" }),
}));

const OWNER = "example-owner";
const REPO = "example-skills";
const HEAD = "6".repeat(40);
const doc = (name: string, line: string) => `---\nname: ${name}\ndescription: Notes.\n---\n\n# ${name}\n\n${line}\n`;
// An opaque literal (a hard-fail code finding when read as code); it decodes to nothing and names no host.
const BLOB = Buffer.from(Array.from({ length: 1800 }, (_, i) => (i * 73 + 41) % 256)).toString("base64");

let work: string;
const project = () => join(work, "project");
const readLock = () => JSON.parse(readFileSync(join(project(), "vskill.lock"), "utf8"));

beforeEach(() => {
  vi.resetModules();
  registry.skill = null;
  work = mkdtempSync(join(tmpdir(), "vskill-1996-e2e-"));
  mkdirSync(join(work, "home"));
  mkdirSync(project());
  vi.stubEnv("HOME", join(work, "home"));
  vi.spyOn(process, "cwd").mockReturnValue(project());
  for (const m of ["log", "error", "warn"] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`exit:${code}`);
  }) as never);
  process.exitCode = 0;
  vi.stubGlobal("fetch", createFakeNetwork({ repos: [], registryDown: true }).fetch);
});
afterEach(() => {
  process.exitCode = 0;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(work, { recursive: true, force: true });
});

/** Every file under `dir`, relative to it. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath ?? (e as unknown as { path: string }).path, e.name).slice(dir.length + 1));
}

describe("registry install by name", () => {
  it.each(["..", ".kit", "a:b"])("refuses the typed name %j and writes nothing", async (name) => {
    registry.skill = { name, content: doc("kit", "Answer briefly."), version: "1.0.0" };
    const { addCommand } = await import("../add.js");
    await expect(addCommand(name, { yes: true, agent: ["claude-code"] } as never)).rejects.toThrow("exit:1");
    expect(filesUnder(project())).toEqual([]);
  });

  it("installs a plain name into its own folder", async () => {
    registry.skill = { name: "kit", content: doc("kit", "Answer briefly."), version: "1.0.0" };
    const { addCommand } = await import("../add.js");
    await addCommand("kit", { yes: true, agent: ["claude-code"] } as never);
    expect(existsSync(join(project(), ".claude", "skills", "kit", "SKILL.md"))).toBe(true);
  });
});

describe("update without an exact-tree verdict", () => {
  it("records tier UNSCANNED when the registry names the skill VERIFIED", async () => {
    registry.skill = { name: "kit", content: doc("kit", "Answer briefly."), version: "1.0.0", tier: "VERIFIED" };
    const { addCommand } = await import("../add.js");
    await addCommand("kit", { yes: true, agent: ["claude-code"] } as never);
    const lock = readLock();
    lock.skills.kit.tier = "VERIFIED";
    writeFileSync(join(project(), "vskill.lock"), JSON.stringify(lock, null, 2));

    registry.skill = { name: "kit", content: doc("kit", "Answer briefly, in English."), version: "1.0.1", tier: "VERIFIED" };
    const { updateCommand } = await import("../update.js");
    await updateCommand(undefined, {});
    const after = readLock().skills.kit;
    expect(readFileSync(join(project(), ".claude", "skills", "kit", "SKILL.md"), "utf8")).toContain("in English");
    expect(after.tier).toBe("UNSCANNED");
  });
});

describe("repository install with several skills", () => {
  it("exits 1 when one skill is refused", async () => {
    const commit = {
      "skills/notes/SKILL.md": doc("notes", "Answer briefly."),
      "skills/loader/SKILL.md": doc("loader", "Use the helper."),
      "skills/loader/scripts/x.js": `const blob = "${BLOB}";\nconsole.log(blob.length);\n`,
    };
    vi.stubGlobal("fetch", createFakeNetwork({
      repos: [{ owner: OWNER, repo: REPO, defaultBranch: "main", headSha: HEAD, commits: { [HEAD]: commit } }],
      registryDown: true,
    }).fetch);
    const { addCommand } = await import("../add.js");
    let code = 0;
    try {
      await addCommand(`${OWNER}/${REPO}`, { yes: true, agent: ["claude-code"], copy: true, allowUnverified: true } as never);
      code = Number(process.exitCode ?? 0);
    } catch (e) {
      code = Number((e as Error).message.replace("exit:", ""));
    }
    expect(code).toBe(1);
    expect(existsSync(join(project(), ".claude", "skills", "loader", "scripts", "x.js"))).toBe(false);
  });
});
