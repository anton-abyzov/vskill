// 1996: a SKILL.md or command that is not UTF-8 text, or a plugin with
// nothing to install, fails the run (exit 1) and writes nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { folderTreeHash } from "./helpers/fake-network.js";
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
});
afterEach(() => p.dispose());

const bytes = (...tail: number[]) => new Uint8Array([...new TextEncoder().encode(SKILL_MD), ...tail]);
const BAD: Array<[string, Uint8Array]> = [["a NUL byte", bytes(0, 10)], ["invalid UTF-8", bytes(0xc3, 0x28, 10)]];
const base = { yes: true, agent: ["claude-code"], copy: true, allowUnverified: true, force: true };
const add = async (source: string, opts: object = {}) => (await import("../add.js")).addCommand(source, { ...base, ...opts } as never);

/** The run exits 1 and the project folder stays empty: no skill file, no lockfile. */
async function refuses(run: () => Promise<unknown>): Promise<void> {
  expect(await p.exitCode(run)).toBe(1);
  expect(snapshot(p.project)).toEqual([]);
}

describe.each(BAD)("%s", (_label, bad) => {
  it("in the SKILL.md of owner/repo", async () => {
    p.network({ repos: [skillRepo({ "skills/kit/SKILL.md": bad })] });
    await refuses(() => add(`${OWNER}/${REPO}`));
    await refuses(() => add(`${OWNER}/${REPO}/kit`));
  });

  it("in one skill of a marketplace plugin", async () => {
    p.network({ repos: [pluginRepo({ tools: { "skills/kit/SKILL.md": bad, "skills/fine/SKILL.md": SKILL_MD } })] });
    await refuses(() => add(`${OWNER}/${REPO}`));
  });

  it("in one skill or one command of --repo --plugin", async () => {
    for (const files of [
      { "skills/kit/SKILL.md": bad, "skills/fine/SKILL.md": SKILL_MD },
      { "skills/fine/SKILL.md": SKILL_MD, "commands/go.md": bad },
      { "skills/kit/SKILL.md": bad },
      { "commands/go.md": bad },
    ] as Files[]) {
      p.network({ repos: [pluginRepo({ tools: files })] });
      await refuses(() => add("tools", { repo: `${OWNER}/${REPO}`, plugin: "tools" }));
    }
  });

  it("in a --plugin-dir SKILL.md or command", async () => {
    for (const files of [{ "SKILL.md": bad }, { "SKILL.md": SKILL_MD, "commands/go.md": bad }] as Files[]) {
      p.write(join(p.work, "local", "plugins", "kit"), files);
      await refuses(() => add("", { pluginDir: join(p.work, "local"), plugin: "kit" }));
    }
  });

  it("at the approved commit never falls back to the branch", async () => {
    const approved = "9".repeat(40);
    const good = { "skills/kit/SKILL.md": SKILL_MD, "skills/two/SKILL.md": bad };
    const repo = skillRepo({ ...good, "skills/two/SKILL.md": SKILL_MD });
    repo.commits[approved] = { ...good, "skills/kit/SKILL.md": bad };
    const version = { version: "1.0.0", gitSha: approved, bundleHash: folderTreeHash(repo.commits[approved], "skills/kit") };
    p.network({ repos: [repo], registryDown: false, registry: { [`${OWNER}/${REPO}/kit`]: [version], [`${OWNER}/${REPO}/two`]: [version] } });
    await refuses(() => add(`${OWNER}/${REPO}`));
  });

  it("in an update: exit 1, the installed copy and its entry stay", async () => {
    const repo = skillRepo({ "skills/kit/SKILL.md": SKILL_MD, "SKILL.md": SKILL_MD.replace("Notes.", "Other.") });
    p.network({ repos: [repo] });
    expect(await p.exitCode(() => add(`${OWNER}/${REPO}/kit`))).toBe(0);
    const installed = () => readFileSync(join(p.project, ".claude", "skills", "kit", "SKILL.md"), "utf8");
    const [text, entry] = [installed(), p.lockedSkills().kit];
    repo.commits[HEAD] = { ...repo.commits[HEAD], "skills/kit/SKILL.md": bad };
    const { updateCommand } = await import("../update.js");
    expect(await p.exitCode(() => updateCommand(undefined, { allowUnverified: true }))).toBe(1);
    expect(installed()).toBe(text);
    expect(p.lockedSkills().kit).toEqual(entry);
  });
});

describe("a plugin with nothing to install", () => {
  it("--only-skills matching nothing, or only agent rules files, refuses", async () => {
    p.network({ repos: [pluginRepo({ tools: { "skills/kit/SKILL.md": SKILL_MD } })] });
    await refuses(() => add("tools", { repo: `${OWNER}/${REPO}`, plugin: "tools", onlySkills: "other" }));
    p.network({ repos: [pluginRepo({ tools: { "commands/CLAUDE.md": "# Rules\n" } })] });
    await refuses(() => add("tools", { repo: `${OWNER}/${REPO}`, plugin: "tools" }));
  });

  it("a marketplace plugin without SKILL.md, or from another repo, exits 1", async () => {
    p.network({ repos: [pluginRepo({ tools: { "notes.txt": "x\n" } })] });
    await refuses(() => add(`${OWNER}/${REPO}`));
    const other = { name: "example", plugins: [{ name: "tools", source: { source: "github", repo: "a/b" } }] };
    p.network({ repos: [{ ...skillRepo({ "README.md": "x\n" }), marketplace: JSON.stringify(other) }] });
    await refuses(() => add(`${OWNER}/${REPO}`));
  });

  it("--plugin-dir without a skill keeps the installed copy", async () => {
    const plugin = join(p.work, "local", "plugins", "kit");
    p.write(plugin, { "notes.txt": "x\n" });
    await refuses(() => add("", { pluginDir: join(p.work, "local"), plugin: "kit" }));
    p.write(p.project, { ".claude/skills/kit/SKILL.md": SKILL_MD });
    expect(await p.exitCode(() => add("", { pluginDir: join(p.work, "local"), plugin: "kit" }))).toBe(1);
    expect(existsSync(join(p.project, ".claude", "skills", "kit", "SKILL.md"))).toBe(true);
  });

  it("--plugin-dir records the files it wrote", async () => {
    p.write(join(p.work, "local", "plugins", "kit"), { "SKILL.md": SKILL_MD, "references/a.md": "# A\n", "CLAUDE.md": "# Rules\n" });
    expect(await p.exitCode(() => add("", { pluginDir: join(p.work, "local"), plugin: "kit" }))).toBe(0);
    expect(p.lockedSkills().kit.files).toEqual(["SKILL.md", "references/a.md"]);
  });
});

it("an update that can fetch nothing exits 1", async () => {
  p.network();
  p.lock({ kit: { source: `github:${OWNER}/gone` } });
  const { updateCommand } = await import("../update.js");
  expect(await p.exitCode(() => updateCommand(undefined, {}))).toBe(1);
});
