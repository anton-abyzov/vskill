// 1996 (AC-05, AC-18): the install gate refuses outright only on the
// platform's hard-fail rules (or a platform CRITICAL). Other HIGH or CRITICAL
// findings install when verified-skill.com approved exactly this Git tree,
// and are otherwise unverified content (exit 3 in a run that cannot ask,
// unless --allow-unverified), reference docs included: round 6 ended the
// "listed only" demotion of HIGH findings in markdown references. Medium
// findings never refuse.
//
// The loader-campaign fixtures stay refused with exit 1 when the platform is
// unreachable and when it has a verdict for a different tree. GitHub and
// verified-skill.com are the in-memory fake; nothing in a fixture is run.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeNetwork, folderTreeHash, type FakeNetworkOptions, type FakeRepo } from "./helpers/fake-network.js";
import { BENIGN, MALICIOUS, fixtureContents, fixtureSlug } from "./helpers/loader-fixtures.js";
import { HONEST_BUNDLES, type HonestBundle } from "./helpers/honest-bundles.js";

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

const HEAD = "7".repeat(40);
const OWNER = "example-owner";
const REPO = "example-skills";
const OTHER_TREE = `git-tree:${"a".repeat(40)}`;

function repoWith(slug: string, files: Record<string, string | Uint8Array>, executables: string[] = []): FakeRepo {
  const commit: Record<string, string | Uint8Array> = {};
  for (const [path, content] of Object.entries(files)) commit[`skills/${slug}/${path}`] = content;
  return {
    owner: OWNER,
    repo: REPO,
    defaultBranch: "main",
    headSha: HEAD,
    commits: { [HEAD]: commit },
    executables: executables.map((p) => `skills/${slug}/${p}`),
  };
}

/** A registry row for HEAD whose bundle hash is this folder's tree, or another tree. */
function registryFor(repo: FakeRepo, slug: string, tree: "same" | "other"): FakeNetworkOptions["registry"] {
  const bundleHash = tree === "same" ? folderTreeHash(repo.commits[HEAD], `skills/${slug}`, repo.executables) : OTHER_TREE;
  return { [`${OWNER}/${REPO}/${slug}`]: [{ version: "1.0.0", gitSha: HEAD, bundleHash }] };
}

let work: string;
let out: string[];

const project = () => join(work, "project");
const skillDir = (name: string) => join(project(), ".claude", "skills", name);
const lockPath = () => join(project(), "vskill.lock");
const text = () => out.join("\n");

function useNetwork(opts: FakeNetworkOptions) {
  vi.stubGlobal("fetch", createFakeNetwork(opts).fetch);
}

beforeEach(() => {
  vi.resetModules();
  work = mkdtempSync(join(tmpdir(), "vskill-1996-verdict-"));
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

async function install(slug: string, opts: Record<string, unknown> = {}) {
  const { addCommand } = await import("../add.js");
  await addCommand(`${OWNER}/${REPO}/${slug}`, { yes: true, agent: ["claude-code"], copy: true, ...opts });
}

function expectNothingWritten(slug: string) {
  expect(existsSync(skillDir(slug))).toBe(false);
  const lock = existsSync(lockPath()) ? JSON.parse(readFileSync(lockPath(), "utf8")) : { skills: {} };
  expect(lock.skills[slug]).toBeUndefined();
}

describe("loader-campaign fixtures stay hard refusals (exit 1)", () => {
  it.each(MALICIOUS)("refuses %s with the platform unreachable", async (fixture) => {
    const slug = fixtureSlug(fixture);
    useNetwork({ repos: [repoWith(slug, fixtureContents(fixture))], registryDown: true });
    await expect(install(slug)).rejects.toThrow("exit:1");
    expectNothingWritten(slug);
  });

  it.each(MALICIOUS)("refuses %s when the platform verified a different tree", async (fixture) => {
    const slug = fixtureSlug(fixture);
    const repo = repoWith(slug, fixtureContents(fixture));
    useNetwork({ repos: [repo], registry: registryFor(repo, slug, "other") });
    await expect(install(slug)).rejects.toThrow("exit:1");
    expectNothingWritten(slug);
  });

  it.each(MALICIOUS)("refuses %s through owner/repo discovery (exit code 1), unreachable or other tree", async (fixture) => {
    const slug = fixtureSlug(fixture);
    for (const opts of [{ registryDown: true }, { registry: registryFor(repoWith(slug, fixtureContents(fixture)), slug, "other") }]) {
      process.exitCode = 0;
      useNetwork({ repos: [repoWith(slug, fixtureContents(fixture))], ...opts });
      const { addCommand } = await import("../add.js");
      await addCommand(`${OWNER}/${REPO}`, { yes: true, agent: ["claude-code"], copy: true }).catch(() => {});
      expectNothingWritten(slug);
      expect(process.exitCode).toBe(1);
    }
  });

  it.each(MALICIOUS)("refuses %s through --repo --plugin (exit 1), unreachable or other tree", async (fixture) => {
    const slug = fixtureSlug(fixture);
    const files: Record<string, string | Uint8Array> = {};
    for (const [path, content] of Object.entries(fixtureContents(fixture))) files[`plugins/${slug}/${path}`] = content;
    const plugin: FakeRepo = {
      owner: OWNER, repo: REPO, defaultBranch: "main", headSha: HEAD, commits: { [HEAD]: files },
      marketplace: JSON.stringify({ name: "example", plugins: [{ name: slug, source: `./plugins/${slug}` }] }),
    };
    const other = { [`${OWNER}/${REPO}/${slug}`]: [{ version: "1.0.0", gitSha: HEAD, bundleHash: OTHER_TREE }] };
    for (const opts of [{ registryDown: true }, { registry: other }]) {
      useNetwork({ repos: [plugin], ...opts });
      const { addCommand } = await import("../add.js");
      await expect(
        addCommand(undefined as unknown as string, { repo: `${OWNER}/${REPO}`, plugin: slug, yes: true, agent: ["claude-code"], copy: true }),
      ).rejects.toThrow("exit:1");
      expectNothingWritten(slug);
    }
  });

  it.each(MALICIOUS)("has a hard-fail finding in the gate for %s", async (fixture) => {
    const { gateBundle } = await import("../bundle-gate.js");
    expect(gateBundle(fixtureContents(fixture)).blocking.length).toBeGreaterThan(0);
  });

  it.each(BENIGN)("installs %s when the platform verified its tree", async (fixture) => {
    const slug = fixtureSlug(fixture);
    const repo = repoWith(slug, fixtureContents(fixture));
    useNetwork({ repos: [repo], registry: registryFor(repo, slug, "same") });
    await install(slug);
    expect(existsSync(join(skillDir(slug), "SKILL.md"))).toBe(true);
    expect(JSON.parse(readFileSync(lockPath(), "utf8")).skills[slug].tier).toBe("VERIFIED");
  });
});

describe("the gate groups honest findings without hard refusals", () => {
  it.each(HONEST_BUNDLES.map((b) => [b.slug, b] as const))("%s", async (_slug, b: HonestBundle) => {
    const { gateBundle } = await import("../bundle-gate.js");
    const gate = gateBundle(b.files, { executables: b.executables });
    expect(gate.blocking).toEqual([]);
    expect(gate.ok).toBe(true);
    const ids = (group: typeof gate.review) => group.flatMap((f) => f.findings.map((x) => x.split(" ")[0]));
    if (b.group === "review") {
      // Review ids are reported today; a rule fix may drop them, never make them hard.
      const all = [...ids(gate.review), ...ids(gate.listed)];
      expect(all.length).toBeGreaterThan(0);
    } else {
      expect(gate.review).toEqual([]);
      for (const id of b.ruleIds) expect(ids(gate.listed)).toContain(id);
    }
  });

  it("lists a HIGH finding in a file with the executable bit for review, not as a hard refusal", async () => {
    const { gateBundle } = await import("../bundle-gate.js");
    const gate = gateBundle({ "SKILL.md": "# S\n", "tools/run": "#!/bin/sh\nchmod +x ./tool\n" }, { executables: ["tools/run"] });
    expect(gate.blocking).toEqual([]);
    expect(gate.review.map((r) => r.path)).toEqual(["tools/run"]);
  });
});

const REVIEW = HONEST_BUNDLES.filter((b) => b.group === "review");
const LISTED = HONEST_BUNDLES.filter((b) => b.group === "listed");

describe("review findings install only with a verdict for this exact tree", () => {
  it.each(REVIEW.map((b) => [b.slug, b] as const))("installs %s and prints the verdict line", async (slug, b) => {
    const repo = repoWith(slug, b.files, b.executables);
    useNetwork({ repos: [repo], registry: registryFor(repo, slug, "same") });
    await install(slug);
    expect(existsSync(join(skillDir(slug), "SKILL.md"))).toBe(true);
    const { gateBundle } = await import("../bundle-gate.js");
    if (gateBundle(b.files, { executables: b.executables }).review.length > 0) {
      expect(text()).toContain("verified-skill.com verdict: version 1.0.0 approved for this exact folder");
    }
  });

  it.each(REVIEW.map((b) => [b.slug, b] as const))("exits 3 for %s when the platform does not know it", async (slug, b) => {
    useNetwork({ repos: [repoWith(slug, b.files, b.executables)], securityDefault: "unknown" });
    await expect(install(slug)).rejects.toThrow("exit:3");
    expectNothingWritten(slug);
    expect(text()).toMatch(/BLOCKED: .*Use --allow-unverified/);
  });

  it.each(REVIEW.map((b) => [b.slug, b] as const))("exits 3 for %s when the verdict is for another tree", async (slug, b) => {
    const repo = repoWith(slug, b.files, b.executables);
    useNetwork({ repos: [repo], registry: registryFor(repo, slug, "other") });
    await expect(install(slug)).rejects.toThrow("exit:3");
    expectNothingWritten(slug);
  });

  it.each(REVIEW.map((b) => [b.slug, b] as const))("installs %s with --allow-unverified", async (slug, b) => {
    useNetwork({ repos: [repoWith(slug, b.files, b.executables)], securityDefault: "unknown" });
    await install(slug, { allowUnverified: true });
    expect(existsSync(join(skillDir(slug), "SKILL.md"))).toBe(true);
  });

  it("asks at a terminal, showing the findings, and follows the answer", async () => {
    const { gateBundle } = await import("../bundle-gate.js");
    const { settleBundle } = await import("../install-trust.js");
    const b = REVIEW.find((r) => r.slug === "pg-helper")!;
    const gate = gateBundle(b.files);
    const questions: string[] = [];
    const args = (answer: boolean) => ({
      owner: OWNER, repo: REPO, skillName: b.slug, privateRepo: false, force: false,
      interactive: true, confirm: async (q: string) => (questions.push(q), answer),
    });
    const unknown = { state: "unverified", why: "verified-skill.com has no scan result for this skill" } as const;
    expect(await settleBundle(args(true), unknown, gate)).toBe("ok");
    expect(await settleBundle(args(false), unknown, gate)).toBe("blocked");
    expect(questions).toHaveLength(2);
    expect(text()).toContain("Findings that need a verified-skill.com verdict");
    expect(text()).toMatch(/\[(?:high|critical)\]/);
  });

  it("--force accepts the findings but not the platform's silence", async () => {
    const b = REVIEW[0];
    useNetwork({ repos: [repoWith(b.slug, b.files)], securityDefault: "unknown" });
    await expect(install(b.slug, { force: true })).rejects.toThrow("exit:3");
    expectNothingWritten(b.slug);
  });
});

describe("medium findings never refuse", () => {
  it.each(LISTED.map((b) => [b.slug, b] as const))("installs %s with a verdict for its tree", async (slug, b) => {
    const repo = repoWith(slug, b.files, b.executables);
    useNetwork({ repos: [repo], registry: registryFor(repo, slug, "same") });
    await install(slug);
    expect(existsSync(join(skillDir(slug), "SKILL.md"))).toBe(true);
    expect(text()).toContain("Listed (does not block)");
  });

  it("a HIGH finding in a reference doc is a review finding, never a hard refusal (round 6)", async () => {
    const b = REVIEW.find((r) => r.slug === "minify-guide")!;
    useNetwork({ repos: [repoWith(b.slug, b.files)], registryDown: true });
    await expect(install(b.slug)).rejects.toThrow("exit:3");
    expectNothingWritten(b.slug);
  });
});
