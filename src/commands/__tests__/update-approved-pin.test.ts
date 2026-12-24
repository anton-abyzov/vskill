// `update` and `outdated` follow the install pin: with an approved version on
// verified-skill.com they compare against, and move to, that version's
// commit, not the branch head; a ref the user chose still wins. A changed
// bundle that passed the scan then goes through the same platform gate as
// install (a CRITICAL provider finding refuses it; an uncovered or unknown
// version with executable content needs --allow-unverified). Real files in a
// temp project; GitHub and the registry are an in-memory fake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeNetwork, folderTreeHash, sha256, type FakeNetworkOptions, type FakeRepo } from "./helpers/fake-network.js";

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
vi.mock("../../api/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client.js")>()),
  checkUpdates: async (items: Array<{ name: string; currentVersion: string }>) =>
    items.map((i) => ({ name: i.name, installed: i.currentVersion, latest: i.currentVersion, updateAvailable: false })),
}));

const C1 = "1".repeat(40);
const C2 = "2".repeat(40);
const C3 = "3".repeat(40);
const SKILL = "fmt";
const DIR = `skills/${SKILL}`;

const md = (v: string) => `---\nname: ${SKILL}\ndescription: Formats a file when the user asks.\nversion: ${v}\n---\n# fmt\n\nRun scripts/fmt.py on request.\n`;
const files = (v: string, body: string) => ({
  [`${DIR}/SKILL.md`]: md(v),
  [`${DIR}/scripts/fmt.py`]: `import sys\nprint(sys.argv[1].strip())  # ${body}\n`,
});
const F1 = files("1.0.0", "one");
const F2 = files("2.0.0", "two");
const F3 = files("3.0.0", "three");

const approved = (v: string, gitSha: string, f: Record<string, string>) => ({
  version: v,
  gitSha,
  contentHash: sha256(f[`${DIR}/SKILL.md`]),
  bundleHash: folderTreeHash(f, DIR),
});
const CRITICAL = {
  overallVerdict: "FAIL",
  reportUrl: `/skills/acme/tools/${SKILL}/security`,
  providers: [{ provider: "snyk", status: "FAIL", verdict: "FAIL", criticalCount: 1 }],
};

let repo: FakeRepo;
let net: ReturnType<typeof createFakeNetwork>;
let netOpts: Omit<FakeNetworkOptions, "repos">;
let work: string;
let out: string[];

const project = () => join(work, "project");
const installedScript = () => readFileSync(join(project(), ".claude", "skills", SKILL, "scripts", "fmt.py"), "utf8");
const readLock = () => JSON.parse(readFileSync(join(project(), "vskill.lock"), "utf8"));
const writeLock = (lock: unknown) => writeFileSync(join(project(), "vskill.lock"), JSON.stringify(lock, null, 2));
const text = () => out.join("\n");

function network(opts: Omit<FakeNetworkOptions, "repos">) {
  netOpts = opts;
  net = createFakeNetwork({ repos: [repo], ...opts });
  vi.stubGlobal("fetch", net.fetch);
}

beforeEach(() => {
  vi.resetModules();
  work = mkdtempSync(join(tmpdir(), "vskill-update-pin-"));
  mkdirSync(join(work, "home"));
  mkdirSync(project());
  vi.stubEnv("HOME", join(work, "home"));
  vi.spyOn(process, "cwd").mockReturnValue(project());
  repo = { owner: "acme", repo: "tools", defaultBranch: "main", headSha: C1, commits: { [C1]: F1, [C2]: F2, [C3]: F3 } };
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

async function install(opts: Record<string, unknown> = {}) {
  const { addCommand } = await import("../add.js");
  await addCommand(`acme/tools/${SKILL}`, { yes: true, agent: ["claude-code"], copy: true, ...opts });
}

async function moveHead(sha: string) {
  repo.headSha = sha;
  const { _resetHeadCommitCache } = await import("../../updater/source-fetcher.js");
  _resetHeadCommitCache();
}

async function update(opts: Record<string, unknown> = {}) {
  const { updateCommand } = await import("../update.js");
  await updateCommand(undefined, opts);
}

async function outdatedRow() {
  const { getOutdatedJson } = await import("../outdated.js");
  const res = await getOutdatedJson({ scope: "project", root: project() });
  return res?.results.find((r) => r.name.endsWith(`/${SKILL}`));
}

describe("update and outdated follow the approved version", () => {
  it("stay on the approved commit when only the branch head moved", async () => {
    network({ registry: { [`acme/tools/${SKILL}`]: [approved("1.0.0", C1, F1)] } });
    await install();
    expect(readLock().skills[SKILL].sourceCommitSha).toBe(C1);
    await moveHead(C3);

    expect((await outdatedRow())?.updateAvailable ?? false).toBe(false);
    net.calls.length = 0;
    await update();
    expect(readLock().skills[SKILL].sourceCommitSha).toBe(C1);
    expect(installedScript()).toContain("# one");
    expect(text()).toContain(`${SKILL}: already up to date`);
    expect(net.rawCalls().some((u) => u.includes(`/${C3}/`) || u.includes("/main/"))).toBe(false);
  });

  it("move to a newer approved version, not past it to the head", async () => {
    network({ registry: { [`acme/tools/${SKILL}`]: [approved("1.0.0", C1, F1)] } });
    await install();
    await moveHead(C3);
    netOpts.registry![`acme/tools/${SKILL}`] = [approved("2.0.0", C2, F2), approved("1.0.0", C1, F1)];

    expect((await outdatedRow())?.updateAvailable).toBe(true);
    await update();
    const entry = readLock().skills[SKILL];
    expect(entry.sourceCommitSha).toBe(C2);
    expect(entry.tier).toBe("VERIFIED");
    expect(installedScript()).toContain("# two");
    expect(text()).toContain("Reading verified-skill.com version 2.0.0");
  });

  it("keep reading a ref the user chose", async () => {
    network({ registry: { [`acme/tools/${SKILL}`]: [approved("1.0.0", C1, F1)] } });
    await install();
    const lock = readLock();
    Object.assign(lock.skills[SKILL], { sourceBranch: C3, sourceRefExplicit: true });
    writeLock(lock);

    await update({ allowUnverified: true });
    expect(readLock().skills[SKILL].sourceCommitSha).toBe(C3);
    expect(installedScript()).toContain("# three");
  });

  it("treat an older entry's non-default branch as the user's ref", async () => {
    const { entryHasExplicitRef } = await import("../install-trust.js");
    network({});
    expect(await entryHasExplicitRef("acme", "tools", { sourceBranch: "main" })).toBe(false);
    expect(await entryHasExplicitRef("acme", "tools", { sourceBranch: "release-2" })).toBe(true);
    expect(await entryHasExplicitRef("acme", "tools", { sourceBranch: "release-2", sourceRefExplicit: false })).toBe(false);
    expect(await entryHasExplicitRef("acme", "tools", {})).toBe(false);
  });
});

describe("update runs the install platform gate", () => {
  it("refuses an unverified change with executable content in a run that cannot ask", async () => {
    network({ registry: { [`acme/tools/${SKILL}`]: [approved("1.0.0", C1, F1)] } });
    await install();
    const lock = readLock();
    Object.assign(lock.skills[SKILL], { sourceBranch: C3, sourceRefExplicit: true });
    writeLock(lock);

    await update({ yes: true });
    expect(readLock().skills[SKILL].sourceCommitSha).toBe(C1);
    expect(installedScript()).toContain("# one");
    expect(text()).toContain("is not a version verified-skill.com scanned");
    expect(process.exitCode).toBe(3);
  });

  it("names the flag in one line when a run without a terminal refuses an unverified change", async () => {
    // Studio runs `vskill update <name>` without --yes and without a TTY.
    network({ registry: { [`acme/tools/${SKILL}`]: [approved("1.0.0", C1, F1)] } });
    await install();
    const lock = readLock();
    Object.assign(lock.skills[SKILL], { sourceBranch: C3, sourceRefExplicit: true });
    writeLock(lock);
    out.length = 0;

    await update();
    expect(process.exitCode).toBe(3);
    expect(installedScript()).toContain("# one");
    const line = out.find((l) => l.includes(`Refusing to update ${SKILL}`)) ?? "";
    expect(line).toContain("--allow-unverified");
    expect(line).not.toContain("\n");

    const { classifyUpdateRun } = await import("../../eval-server/vskill-cli-runner.js");
    const outcome = classifyUpdateRun({ code: 3, stdout: out.join("\n"), stderr: "", timedOut: false, bundled: false });
    expect(outcome.status).toBe("error");
    expect(outcome.message).toContain(`Refusing to update ${SKILL}`);
    expect(outcome.message).toContain("--allow-unverified");
  });

  it("refuses a change the platform reports CRITICAL, whatever --force says", async () => {
    network({ securityDefault: "pass" });
    await install({ allowUnverified: true });
    await moveHead(C2);
    netOpts.security = { [`acme/tools/${SKILL}`]: CRITICAL };
    network(netOpts);

    await update({ force: true });
    expect(readLock().skills[SKILL].sourceCommitSha).toBe(C1);
    expect(installedScript()).toContain("# one");
    expect(text()).toContain("BLOCKED: External security scan found CRITICAL findings");
    expect(process.exitCode).toBe(1);
  });

  it("takes a change verified-skill.com approved for its exact tree", async () => {
    network({ registry: { [`acme/tools/${SKILL}`]: [approved("1.0.0", C1, F1)] } });
    await install();
    await moveHead(C2);
    network({ registry: { [`acme/tools/${SKILL}`]: [approved("2.0.0", C2, F2), approved("1.0.0", C1, F1)] } });
    await update();
    expect(readLock().skills[SKILL].sourceCommitSha).toBe(C2);
    expect(installedScript()).toContain("# two");
  });
});
