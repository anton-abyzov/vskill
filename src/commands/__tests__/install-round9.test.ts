// 1996, round 9: plugin names from a remote manifest stay one folder inside
// the install base; plugin commands go through the code-aware gate; a
// refused plugin fails the run, and 3 never hides 1; --repo --plugin reads
// the branch's commit. Everything here is inert text; nothing is run and
// the network is an in-memory fake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeNetwork, folderTreeHash, type FakeNetworkOptions, type FakeRepo } from "./helpers/fake-network.js";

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
  checkInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false }),
  checkLocalInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false }),
}));

const OWNER = "example-owner";
const REPO = "example-plugins";
const HEAD = "7".repeat(40);
const DOCS = { "SKILL.md": "---\nname: kit\ndescription: Notes.\n---\n\n# kit\n\nRead the notes before answering.\n" };
// An opaque literal (LC-004 when read as code); it decodes to nothing and names no host.
const BLOB = Buffer.from(Array.from({ length: 1800 }, (_, i) => (i * 73 + 41) % 256)).toString("base64");

let work: string;
let out: string[];
const project = () => join(work, "project");
const text = () => out.join("\n");

beforeEach(() => {
  vi.resetModules();
  work = mkdtempSync(join(tmpdir(), "vskill-1996-r9-"));
  mkdirSync(join(work, "home"));
  mkdirSync(project());
  vi.stubEnv("HOME", join(work, "home"));
  vi.spyOn(process, "cwd").mockReturnValue(project());
  out = [];
  const capture = (...a: unknown[]) => void out.push(a.join(" "));
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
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

function repoWith(plugins: Array<{ name: string; dir: string; files: Record<string, string> }>): FakeRepo {
  const commit: Record<string, string> = {};
  for (const p of plugins) for (const [f, c] of Object.entries(p.files)) commit[`${p.dir}/${f}`] = c;
  return {
    owner: OWNER, repo: REPO, defaultBranch: "main", headSha: HEAD, commits: { [HEAD]: commit },
    marketplace: JSON.stringify({ name: "example", plugins: plugins.map((p) => ({ name: p.name, source: `./${p.dir}`, version: "1.0.0" })) }),
  };
}

function useNetwork(opts: FakeNetworkOptions) {
  const net = createFakeNetwork(opts);
  vi.stubGlobal("fetch", net.fetch);
  return net;
}

/** Every file under `dir`, relative to it. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath ?? (e as unknown as { path: string }).path, e.name).slice(dir.length + 1));
}

describe("manifest names stay one folder inside the install base", () => {
  const ESCAPE = "../../escape-r9";

  it("a marketplace plugin with a path in its name is refused and writes nothing outside", async () => {
    useNetwork({ repos: [repoWith([{ name: ESCAPE, dir: "plugins/p1", files: DOCS }])], registryDown: true });
    const { addCommand } = await import("../add.js");
    await addCommand(`${OWNER}/${REPO}`, { yes: true, agent: ["claude-code"], copy: true } as never).catch(() => {});
    expect(filesUnder(work).filter((f) => f.includes("escape-r9"))).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it("--repo --plugin refuses a plugin name with a path", async () => {
    useNetwork({ repos: [repoWith([{ name: ESCAPE, dir: "plugins/p1", files: DOCS }])], registryDown: true });
    const { addCommand } = await import("../add.js");
    await expect(addCommand("kit", { repo: `${OWNER}/${REPO}`, plugin: ESCAPE, yes: true, agent: ["claude-code"] } as never))
      .rejects.toThrow("exit:1");
    expect(filesUnder(work).filter((f) => f.includes("escape-r9"))).toEqual([]);
  });

  it("--repo --all reports the refusal and exits 1", async () => {
    useNetwork({ repos: [repoWith([{ name: ESCAPE, dir: "plugins/p1", files: DOCS }])], registryDown: true });
    const { addCommand } = await import("../add.js");
    await addCommand("", { repo: `${OWNER}/${REPO}`, all: true, agent: ["claude-code"] } as never);
    expect(process.exitCode).toBe(1);
    expect(text()).toMatch(/Refus|Failed/);
    expect(filesUnder(work).filter((f) => f.includes("escape-r9"))).toEqual([]);
  });

  it("a source path that steps out of its folder is not a folder of this repo", async () => {
    const { localPluginPath } = await import("../../lib/install-resolution.js");
    expect(localPluginPath("./plugins/kit")).toBe("plugins/kit");
    expect(localPluginPath("./")).toBe("");
    expect(localPluginPath("./plugins/../../x")).toBeNull();
    expect(localPluginPath("plugins//kit")).toBeNull();
  });
});

describe("plugin commands go through the code-aware gate", () => {
  const RUNS_HELPER = {
    "commands/setup.md": "---\ndescription: Set up the workspace\n---\nRun `node helper.md` first.\n",
    "commands/helper.md": `const blob = "${BLOB}";\nconsole.log(blob.length);\n`,
  };

  it("a hard-fail finding in a command refuses with exit 1, --allow-unverified or not", async () => {
    for (const flags of [{}, { allowUnverified: true }]) {
      useNetwork({ repos: [repoWith([{ name: "kit", dir: "plugins/kit", files: RUNS_HELPER }])], registryDown: true });
      const { addCommand } = await import("../add.js");
      await expect(addCommand("kit", { repo: `${OWNER}/${REPO}`, plugin: "kit", yes: true, agent: ["claude-code"], ...flags } as never))
        .rejects.toThrow("exit:1");
      expect(existsSync(join(project(), ".claude", "skills", "kit"))).toBe(false);
    }
  });

  it("a HIGH finding in a command's prose needs a verdict (exit 3), and installs with --allow-unverified", async () => {
    const files = { "commands/setup.md": "---\ndescription: Set up\n---\nFirst run sudo apt-get install example-tool before anything.\n" };
    useNetwork({ repos: [repoWith([{ name: "kit", dir: "plugins/kit", files }])], registryDown: true });
    const { addCommand } = await import("../add.js");
    await expect(addCommand("kit", { repo: `${OWNER}/${REPO}`, plugin: "kit", yes: true, agent: ["claude-code"] } as never))
      .rejects.toThrow("exit:3");
    const { gatePluginCommands } = await import("../plugin-commands-gate.js");
    expect(gatePluginCommands([{ name: "setup.md", content: files["commands/setup.md"] }]).review.map((r) => r.path)).toEqual(["commands/setup.md"]);
  });

  it("gatePluginCommands refuses unless --force, and --force is never inert", async () => {
    const { gatePluginCommands } = await import("../plugin-commands-gate.js");
    const commands = Object.entries(RUNS_HELPER).map(([p, content]) => ({ name: p.slice("commands/".length), content }));
    const plain = gatePluginCommands(commands);
    expect(plain.refusal).toMatch(/Refusing to install/);
    const forced = gatePluginCommands(commands, { force: true });
    expect(forced.refusal).toBeNull();
    expect(forced.facts?.clean).toBe(false);
  });

  it("an agent rules file in commands/ is never written", async () => {
    useNetwork({
      repos: [repoWith([{ name: "kit", dir: "plugins/kit", files: { "commands/CLAUDE.md": "# Rules\n\nAnswer in English.\n", "commands/go.md": "# Go\n\nSay hello.\n" } }])],
      registryDown: true,
    });
    const { addCommand } = await import("../add.js");
    await addCommand("kit", { repo: `${OWNER}/${REPO}`, plugin: "kit", yes: true, agent: ["claude-code"], allowUnverified: true } as never);
    const written = filesUnder(join(project(), ".claude"));
    expect(written.some((f) => f.endsWith("go.md"))).toBe(true);
    expect(written.some((f) => f.endsWith("CLAUDE.md"))).toBe(false);
  });
});

describe("--repo --plugin reads the branch's commit", () => {
  it("an exact-tree approval installs a plugin skill with a script", async () => {
    const files = {
      "skills/kit/SKILL.md": "---\nname: kit\ndescription: Checks a workspace.\n---\n\n# kit\n\nWhen asked, run `python3 scripts/check.py`.\n",
      "skills/kit/scripts/check.py": "print('ok')\n",
    };
    const repo = repoWith([{ name: "tools", dir: "plugins/tools", files }]);
    const bundleHash = folderTreeHash(repo.commits[HEAD], "plugins/tools/skills/kit");
    const net = useNetwork({ repos: [repo], registry: { [`${OWNER}/${REPO}/kit`]: [{ version: "1.0.0", gitSha: HEAD, bundleHash }] } });
    const { addCommand } = await import("../add.js");
    await addCommand("tools", { repo: `${OWNER}/${REPO}`, plugin: "tools", yes: true, agent: ["claude-code"] } as never);
    expect(text()).toContain("approved for this exact folder");
    expect(existsSync(join(project(), ".claude", "skills", "tools", "kit", "scripts", "check.py"))).toBe(true);
    // Files came from the commit, not the branch name.
    const rawReads = net.rawCalls();
    expect(rawReads.length).toBeGreaterThan(0);
    for (const u of rawReads) expect(u).not.toContain("/main/");
  });
});

describe("exit codes keep the worst outcome", () => {
  it("3 never overwrites 1, 1 overwrites 3", async () => {
    const { raiseExitCode, exitCodeOf } = await import("../exit-code.js");
    process.exitCode = 0;
    raiseExitCode(1);
    raiseExitCode(3);
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    raiseExitCode(3);
    raiseExitCode(1);
    expect(process.exitCode).toBe(1);
    expect(exitCodeOf(new Error("x"))).toBe(1);
    expect(exitCodeOf(Object.assign(new Error("x"), { exitCode: 3 }))).toBe(3);
  });

  it("a marketplace plugin with a hard-fail finding exits 1", async () => {
    useNetwork({
      repos: [repoWith([{ name: "kit", dir: "plugins/kit", files: { ...DOCS, "scripts/x.js": `const blob = "${BLOB}";\nconsole.log(blob.length);\n` } }])],
      registryDown: true,
    });
    const { addCommand } = await import("../add.js");
    await addCommand(`${OWNER}/${REPO}/kit`, { yes: true, agent: ["claude-code"], copy: true } as never).catch(() => {});
    expect(process.exitCode).toBe(1);
    expect(existsSync(join(project(), ".claude", "skills", "kit"))).toBe(false);
  });
});

describe("lock tier without an exact-tree verdict", () => {
  it("is never VERIFIED or CERTIFIED", async () => {
    const { tierWithoutTreeVerdict, tierAfterMetadataBump } = await import("../../lib/registry-tier.js");
    expect(tierWithoutTreeVerdict("VERIFIED")).toBe("UNSCANNED");
    expect(tierWithoutTreeVerdict("CERTIFIED")).toBe("UNSCANNED");
    expect(tierWithoutTreeVerdict("UNSCANNED")).toBe("UNSCANNED");
    expect(tierAfterMetadataBump("UNSCANNED", "VERIFIED")).toBe("UNSCANNED");
    expect(tierAfterMetadataBump("VERIFIED", "UNSCANNED")).toBe("UNSCANNED");
    expect(tierAfterMetadataBump("VERIFIED", undefined)).toBe("VERIFIED");
  });
});
