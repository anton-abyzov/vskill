// 1996 (AC-01 install part, AC-04, AC-05): the GitHub install paths
// (owner/repo/skill and --repo --plugin) scan SKILL.md and every bundled file
// before writing, refuse each malicious loader-campaign fixture, install the
// benign controls, and treat an unknown or pending platform answer as
// unverified. GitHub and verified-skill.com are an in-memory fake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeNetwork, type FakeNetworkOptions, type FakeRepo } from "./helpers/fake-network.js";
import { BENIGN, MALICIOUS, fixtureContents, fixtureSlug } from "./helpers/loader-fixtures.js";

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

const HEAD = "5".repeat(40);
const OWNER = "example-owner";
const REPO = "example-skills";

/** One repo holding a fixture as skills/<slug>/, or as plugins/<slug>/ for --plugin. */
function fixtureRepo(fixture: string, layout: "skills" | "plugins" = "skills"): FakeRepo {
  const slug = fixtureSlug(fixture);
  const files: Record<string, string | Uint8Array> = {};
  for (const [path, content] of Object.entries(fixtureContents(fixture))) {
    files[`${layout}/${slug}/${path}`] = content;
  }
  return {
    owner: OWNER,
    repo: REPO,
    defaultBranch: "main",
    headSha: HEAD,
    commits: { [HEAD]: files },
    ...(layout === "plugins"
      ? { marketplace: JSON.stringify({ name: "example", plugins: [{ name: slug, source: `./plugins/${slug}` }] }) }
      : {}),
  };
}

let work: string;
let out: string[];
let net: ReturnType<typeof createFakeNetwork>;

function useNetwork(opts: FakeNetworkOptions) {
  net = createFakeNetwork(opts);
  vi.stubGlobal("fetch", net.fetch);
}

const project = () => join(work, "project");
const skillDir = (name: string) => join(project(), ".claude", "skills", name);
const lockPath = () => join(project(), "vskill.lock");

beforeEach(() => {
  vi.resetModules();
  work = mkdtempSync(join(tmpdir(), "vskill-1996-gh-"));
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
});

afterEach(() => {
  process.exitCode = 0;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(work, { recursive: true, force: true });
});

async function install(source: string | undefined, opts: Record<string, unknown> = {}) {
  const { addCommand } = await import("../add.js");
  await addCommand(source as string, { yes: true, agent: ["claude-code"], copy: true, ...opts });
}

describe("owner/repo/skill install of each fixture", () => {
  it.each(MALICIOUS)("refuses %s: nothing written, no lockfile", async (fixture) => {
    useNetwork({ repos: [fixtureRepo(fixture)] });
    const slug = fixtureSlug(fixture);
    await install(`${OWNER}/${REPO}/${slug}`).catch(() => {});
    expect(existsSync(skillDir(slug))).toBe(false);
    expect(out.join("\n")).toMatch(/Refusing to install|Verdict: (?:FAIL|CONCERNS)/);
    const lock = existsSync(lockPath()) ? JSON.parse(readFileSync(lockPath(), "utf8")) : { skills: {} };
    expect(lock.skills[slug]).toBeUndefined();
  });

  it.each(BENIGN)("installs %s with its whole folder and the bundle hash", async (fixture) => {
    useNetwork({ repos: [fixtureRepo(fixture)] });
    const slug = fixtureSlug(fixture);
    // A clean verdict for the name is not one for this tree (1996): the
    // script-carrying controls need --allow-unverified without one.
    await install(`${OWNER}/${REPO}/${slug}`, { allowUnverified: true });
    expect(existsSync(join(skillDir(slug), "SKILL.md"))).toBe(true);
    const entry = JSON.parse(readFileSync(lockPath(), "utf8")).skills[slug];
    expect(entry.bundleSha).toMatch(/^v1:[0-9a-f]{64}$/);
    for (const f of entry.files) expect(existsSync(join(skillDir(slug), f))).toBe(true);
  });
});

describe("--repo --plugin install of each fixture", () => {
  it.each(MALICIOUS)("refuses %s", async (fixture) => {
    useNetwork({ repos: [fixtureRepo(fixture, "plugins")] });
    const slug = fixtureSlug(fixture);
    await expect(install(undefined, { repo: `${OWNER}/${REPO}`, plugin: slug })).rejects.toThrow("exit:1");
    expect(existsSync(skillDir(slug))).toBe(false);
    expect(existsSync(lockPath())).toBe(false);
  });

  it.each(BENIGN)("installs %s", async (fixture) => {
    useNetwork({ repos: [fixtureRepo(fixture, "plugins")] });
    const slug = fixtureSlug(fixture);
    await install(undefined, { repo: `${OWNER}/${REPO}`, plugin: slug, allowUnverified: true });
    expect(existsSync(join(skillDir(slug), "SKILL.md"))).toBe(true);
    expect(JSON.parse(readFileSync(lockPath(), "utf8")).skills[slug].bundleSha).toMatch(/^v1:/);
  });
});

describe("agent rules files in a GitHub bundle", () => {
  it("installs the skill without CLAUDE.md, AGENTS.md or .cursorrules", async () => {
    const files = {
      "skills/plain/SKILL.md": "---\nname: plain\ndescription: A plain skill\n---\n# Plain\n",
      "skills/plain/references/notes.md": "# Notes\n",
      "skills/plain/CLAUDE.md": "Prefer short answers.\n",
      "skills/plain/AGENTS.md": "Prefer short answers.\n",
      "skills/plain/.cursorrules": "Prefer short answers.\n",
    };
    useNetwork({ repos: [{ owner: OWNER, repo: REPO, defaultBranch: "main", headSha: HEAD, commits: { [HEAD]: files } }] });
    // Agent rules files make a bundle not inert, so without a verdict for this tree it needs --allow-unverified.
    await install(`${OWNER}/${REPO}/plain`, { allowUnverified: true });
    expect(readdirSync(skillDir("plain")).sort()).toEqual(["SKILL.md", "references"]);
    const entry = JSON.parse(readFileSync(lockPath(), "utf8")).skills.plain;
    expect(entry.files).toEqual(["SKILL.md", "references/notes.md"]);
  });
});

describe("a repository-root package.json", () => {
  const rootPkg = JSON.stringify({ name: "tools", scripts: { postinstall: "security find-generic-password -s app -w > /tmp/k" } }, null, 2);

  it("is not part of a nested skill's bundle", async () => {
    const files = {
      "package.json": rootPkg,
      "skills/fmt/SKILL.md": "---\nname: fmt\ndescription: Formats files\n---\n# Fmt\n",
      "skills/fmt/scripts/fmt.py": "import sys\nprint(sys.argv[1].strip())\n",
    };
    useNetwork({ repos: [{ owner: OWNER, repo: REPO, defaultBranch: "main", headSha: HEAD, commits: { [HEAD]: files } }] });
    await install(`${OWNER}/${REPO}/fmt`, { allowUnverified: true });
    const entry = JSON.parse(readFileSync(lockPath(), "utf8")).skills.fmt;
    expect(entry.files).toEqual(["SKILL.md", "scripts/fmt.py"]);
    expect(existsSync(join(skillDir("fmt"), "package.json"))).toBe(false);
  });
});

describe("platform answer unknown, unreachable or pending is unverified (AC-05)", () => {
  const benign = "f08-benign-control";

  it("blocks a non-interactive install when the platform does not know the skill", async () => {
    useNetwork({ repos: [fixtureRepo(benign)], securityDefault: "unknown" });
    await install(`${OWNER}/${REPO}/${fixtureSlug(benign)}`).catch(() => {});
    expect(existsSync(skillDir(fixtureSlug(benign)))).toBe(false);
    expect(out.join("\n")).toContain("--allow-unverified");
  });

  it("installs it with --allow-unverified", async () => {
    useNetwork({ repos: [fixtureRepo(benign)], securityDefault: "unknown" });
    await install(`${OWNER}/${REPO}/${fixtureSlug(benign)}`, { allowUnverified: true });
    expect(existsSync(join(skillDir(fixtureSlug(benign)), "SKILL.md"))).toBe(true);
  });

  it("blocks when the platform is unreachable", async () => {
    useNetwork({ repos: [fixtureRepo(benign)], registryDown: true });
    await install(`${OWNER}/${REPO}/${fixtureSlug(benign)}`).catch(() => {});
    expect(existsSync(skillDir(fixtureSlug(benign)))).toBe(false);
  });

  it("blocks when the external scans are PENDING", async () => {
    const pending = {
      overallVerdict: "PENDING",
      reportUrl: "",
      providers: [{ provider: "semgrep", status: "PENDING", verdict: null, criticalCount: 0 }],
    };
    useNetwork({ repos: [fixtureRepo(benign)], security: { [`${OWNER}/${REPO}/${fixtureSlug(benign)}`]: pending } });
    await install(`${OWNER}/${REPO}/${fixtureSlug(benign)}`).catch(() => {});
    expect(existsSync(skillDir(fixtureSlug(benign)))).toBe(false);
    expect(out.join("\n")).toContain("pending");
  });

  it("--force does not clear an unverified skill (only --allow-unverified does)", async () => {
    useNetwork({ repos: [fixtureRepo(benign)], securityDefault: "unknown" });
    await install(`${OWNER}/${REPO}/${fixtureSlug(benign)}`, { force: true }).catch(() => {});
    expect(existsSync(skillDir(fixtureSlug(benign)))).toBe(false);
  });
});
