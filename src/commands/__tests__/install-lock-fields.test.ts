// 1792: an install records the agents it wrote to, and marks a placeholder
// version as not declared. Declared versions leave no field behind.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeNetwork, type FakeRepo } from "./helpers/fake-network.js";

const state = vi.hoisted(() => ({
  lock: null as null | { skills: Record<string, Record<string, unknown>>; agents: string[] },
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
  installSkillToAgents: (o: { skillName: string }) => [`/project/.claude/skills/${o.skillName}`],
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

const HEAD = "4".repeat(40);
const declared = "---\nname: greet\ndescription: Greets\nmetadata:\n  version: 2.3.4\n---\n# Greet\n";
const undeclared = "---\nname: plain\ndescription: Plain\n---\n# Plain\n";

function repo(): FakeRepo {
  return {
    owner: "acme",
    repo: "skills",
    defaultBranch: "main",
    headSha: HEAD,
    commits: {
      [HEAD]: { "skills/greet/SKILL.md": declared, "skills/plain/SKILL.md": undeclared },
    },
  };
}

beforeEach(() => {
  vi.resetModules();
  state.lock = null;
  vi.stubGlobal("fetch", createFakeNetwork({ repos: [repo()] }).fetch);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`exit:${code}`);
  }) as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("install lock entry fields (1792)", () => {
  it("records the agents it installed for", async () => {
    const { addCommand } = await import("../add.js");
    await addCommand("acme/skills/greet", { yes: true });
    expect(state.lock!.skills.greet.agents).toEqual(["claude-code"]);
  });

  it("keeps agents recorded by an earlier install of the same skill", async () => {
    state.lock = {
      agents: ["claude-code", "codex"],
      skills: { greet: { version: "2.3.4", sha: "x", tier: "UNSCANNED", installedAt: "", source: "github:acme/skills", agents: ["codex"] } },
    };
    const { addCommand } = await import("../add.js");
    await addCommand("acme/skills/greet", { yes: true });
    expect(state.lock!.skills.greet.agents).toEqual(["claude-code", "codex"]);
  });

  it("leaves versionDeclared off when the source declares a version", async () => {
    const { addCommand } = await import("../add.js");
    await addCommand("acme/skills/greet", { yes: true });
    const entry = state.lock!.skills.greet;
    expect(entry.version).toBe("2.3.4");
    expect(entry).not.toHaveProperty("versionDeclared");
  });

  it("marks the placeholder version as not declared", async () => {
    const { addCommand } = await import("../add.js");
    await addCommand("acme/skills/plain", { yes: true });
    const entry = state.lock!.skills.plain;
    expect(entry.version).toBe("1.0.0");
    expect(entry.versionDeclared).toBe(false);
  });
});
