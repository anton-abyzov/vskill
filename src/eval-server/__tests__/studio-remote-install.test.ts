// 1996: the Studio's install of owner/repo/skill follows the CLI's rules: one
// commit, the whole folder, the scan and unverified gate, and VERIFIED only for
// the exact tree the platform approved.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { folderTreeHash, type FakeNetworkOptions, type FakeRepo } from "../../commands/__tests__/helpers/fake-network.js";
import { HEAD, LinkedProject, OWNER, REPO, SKILL_MD, skillRepo, snapshot, type Files } from "../../commands/__tests__/helpers/linked-project.js";

vi.mock("../../lib/keychain.js", () => ({
  getDefaultKeychain: () => ({ getGitHubToken: () => null, getVskillToken: () => null }),
}));
vi.mock("../../blocklist/blocklist.js", () => ({
  checkInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false }),
  checkLocalInstallSafety: async () => ({ blocked: false, rejected: false, tainted: false }),
}));

const SPEC = `${OWNER}/${REPO}`;
const ID = `${SPEC}/kit`;
const APPROVED = "9".repeat(40);
const RECORD = { [ID]: { repoUrl: `https://github.com/${SPEC}`, skillPath: "skills/kit/SKILL.md" } };
const at = (text: string, more: Files = {}): Files => ({ "skills/kit/SKILL.md": SKILL_MD.replace("Notes.", text), ...more });

let p: LinkedProject;
beforeEach(() => {
  vi.resetModules();
  p = new LinkedProject();
  for (const name of ["VSKILL_GITHUB_TOKEN", "VSKILL_TEST_GITHUB_PAT", "VSKILL_TEST_PRIVATE_GITHUB_PAT", "GITHUB_TOKEN", "GH_TOKEN"]) vi.stubEnv(name, "");
  vi.stubEnv("VSKILL_NO_GH_CLI", "1");
});
afterEach(() => p.dispose());

/** The repo has another skill text at its head than at the approved commit. */
function approvedRepo(files: Files = at("Approved.")): FakeRepo {
  const repo = skillRepo(at("Branch head."));
  repo.commits[APPROVED] = files;
  return repo;
}

function serve(repo: FakeRepo, opts: Partial<FakeNetworkOptions> = {}): void {
  const files = repo.commits[APPROVED];
  const version = files && { version: "1.0.0", gitSha: APPROVED, bundleHash: folderTreeHash(files, "skills/kit", repo.executables) };
  p.network({ repos: [repo], registryDown: false, skills: RECORD, registry: version ? { [ID]: [version] } : {}, ...opts });
}

function intercept(match: RegExp, answer: () => Response): void {
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (match.test(decodeURIComponent(url)) ? answer() : real(url, init)));
}

interface Done { success: boolean; error?: string }
async function install(identifier = ID): Promise<Done> {
  const { __test__ } = await import("../install-skill-routes.js");
  const job = await __test__.runRemoteInstallJob({ identifier, agentIds: ["claude-code"], scope: "project", projectRoot: p.project });
  await vi.waitFor(() => expect(job.done).toBe(true), { timeout: 20_000 });
  return job.pastEvents.at(-1)!.data as Done;
}
const file = (rel: string) => join(p.project, ".claude/skills/kit", rel);

async function refuses(identifier: string, why: RegExp): Promise<void> {
  const done = await install(identifier);
  expect(done).toMatchObject({ success: false });
  expect(done.error).toMatch(why);
  expect(snapshot(p.project)).toEqual([]);
}

describe("the selected commit", () => {
  it("installs the approved commit's whole folder and records the exact tree as VERIFIED", async () => {
    const repo = approvedRepo(at("Approved.", { "skills/kit/references/a.md": "# A\n", "skills/kit/scripts/run.sh": "#!/bin/sh\necho hello\n" }));
    repo.executables = ["skills/kit/scripts/run.sh"];
    serve(repo);
    expect(await install()).toMatchObject({ success: true });
    expect(readFileSync(file("SKILL.md"), "utf8")).toContain("Approved.");
    expect(existsSync(file("references/a.md"))).toBe(true);
    expect(statSync(file("scripts/run.sh")).mode & 0o111).not.toBe(0);
    expect(p.lockedSkills().kit).toMatchObject({ tier: "VERIFIED", source: `github:${SPEC}`, sourceSkillPath: "skills/kit/SKILL.md" });
    expect(p.lockedSkills().kit).not.toHaveProperty("pinnedVersion");
  });

  it("a named version is pinned", async () => {
    serve(approvedRepo());
    expect(await install(`${ID}@1.0.0`)).toMatchObject({ success: true });
    expect(p.lockedSkills().kit).toMatchObject({ pinnedVersion: "1.0.0" });
  });

  it.each([403, 429, 500])("HTTP %i at the approved commit installs nothing", async (status) => {
    serve(approvedRepo());
    intercept(/9{40}.*SKILL\.md/, () => new Response("no", { status, headers: { "retry-after": "0" } }));
    await refuses(ID, /./);
  });

  it("a skill missing at the approved commit installs nothing", async () => {
    serve(approvedRepo({ "README.md": "x" }));
    await refuses(ID, /./);
  });

  it("a failed version lookup installs nothing", async () => {
    serve(approvedRepo());
    intercept(/\/versions(\?|$)/, () => new Response("no", { status: 500 }));
    await refuses(ID, /versions/);
    await refuses(`${ID}@1.0.0`, /versions/);
  });

  it("an unpublished version installs nothing", async () => {
    serve(approvedRepo());
    await refuses(`${ID}@7.7.7`, /not published/);
  });
});

describe("the gate", () => {
  it("a skill with no approved version and a script is refused with the terminal command", async () => {
    const repo = skillRepo(at("Head.", { "skills/kit/scripts/run.sh": "echo hello\n" }));
    serve(repo, { securityDefault: "unknown" });
    await refuses(ID, /--allow-unverified/);
  });

  it("an inert skill with no approved version installs as UNSCANNED", async () => {
    serve(skillRepo(at("Head.")), { securityDefault: "unknown" });
    expect(await install()).toMatchObject({ success: true });
    expect(p.lockedSkills().kit).toMatchObject({ tier: "UNSCANNED" });
  });

  it("an approved folder whose security answer is pending is UNSCANNED", async () => {
    serve(approvedRepo(), { security: { [ID]: { overallVerdict: "PENDING", providers: [{ provider: "semgrep", status: "PENDING", verdict: null, criticalCount: 0 }] } } });
    expect(await install()).toMatchObject({ success: true });
    expect(p.lockedSkills().kit).toMatchObject({ tier: "UNSCANNED" });
  });

  it("a tree other than the approved one is not VERIFIED", async () => {
    const repo = approvedRepo();
    serve(repo, { registry: { [ID]: [{ version: "1.0.0", gitSha: APPROVED, bundleHash: folderTreeHash(repo.commits[HEAD], "skills/kit") }] } });
    await install();
    expect(existsSync(join(p.project, "vskill.lock")) ? p.lockedSkills().kit : { tier: "none" }).not.toMatchObject({ tier: "VERIFIED" });
  });
});

describe("the named repository", () => {
  it("a record of another repository is refused", async () => {
    serve(approvedRepo(), { skills: { [ID]: { repoUrl: "https://github.com/someone-else/skills", skillPath: "skills/kit/SKILL.md" } } });
    await refuses(ID, /does not list/);
  });

  it("an unsafe recorded path is refused", async () => {
    serve(approvedRepo(), { skills: { [ID]: { ...RECORD[ID], skillPath: "../kit/SKILL.md" } } });
    await refuses(ID, /no usable folder/);
  });

  it("a private repository is refused", async () => {
    serve({ ...approvedRepo(), private: true });
    await refuses(ID, /public repository/);
  });

  it("a local folder of the same name is never installed instead", async () => {
    p.write(p.home, { ".claude/skills/kit/SKILL.md": SKILL_MD });
    serve(approvedRepo(), { skills: {} });
    await refuses(ID, /./);
  });
});

it("a skill copied from this machine is recorded as local and UNSCANNED", async () => {
  const { __test__ } = await import("../install-skill-routes.js");
  const skill = { name: "kit", description: "Notes.", body: "\n# kit\n", originalFrontmatter: "name: kit\ndescription: Notes." };
  const job = await __test__.runMultiInstallJob({ identifier: "kit", skill, agentIds: ["claude-code"], scope: "project", projectRoot: p.project });
  await vi.waitFor(() => expect(job.done).toBe(true));
  expect(p.lockedSkills().kit).toMatchObject({ tier: "UNSCANNED", source: "local:kit" });
});

it("a request that carries content for owner/repo/skill is refused", async () => {
  const { registerInstallSkillRoutes } = await import("../install-skill-routes.js");
  const { Readable } = await import("node:stream");
  let post!: (req: unknown, res: unknown) => Promise<void>;
  registerInstallSkillRoutes({ get: () => {}, post: (_path: string, h: typeof post) => { post = h; } } as never, p.project);
  const body = { skill: ID, scope: "project", agentIds: ["claude-code"], parsedSkill: { name: "kit", description: "Notes.", body: "# kit" } };
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: {}, socket: { remoteAddress: "127.0.0.1" } });
  const sent: { status?: number } = {};
  await post(req, { writeHead: (status: number) => { sent.status = status; }, setHeader: () => {}, end: () => {} });
  expect(sent.status).toBe(400);
  expect(snapshot(p.project)).toEqual([]);
});
