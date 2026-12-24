// 1996, round 6: with no verified-skill.com verdict for the exact Git tree,
// an install goes ahead with no question only when the bundle is positively
// inert (scanner/inert.ts). The file naming in script-kind.ts is a signal
// that can take inertness away, never the thing the silent path rests on.
//
// Exit codes are those of a GitHub folder install that cannot ask (no TTY):
//   A: platform unreachable; B: approved for this exact tree; C: clean for
//   the name, no version with this tree. 1 = refused, 3 = unverified.
// Plugin paths (marketplace, --repo --plugin, --plugin-dir) go through the
// same gate. Everything here is inert text; nothing is run.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeNetwork, folderTreeHash, type FakeNetworkOptions, type FakeRepo } from "./helpers/fake-network.js";
import { BENIGN, MALICIOUS, fixtureContents } from "./helpers/loader-fixtures.js";
import { NOT_INERT, RESIDUAL, loaderVariants } from "./helpers/inert-probes.js";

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

const TREE = `git-tree:${"ab".repeat(20)}`;
const OTHER = `git-tree:${"cd".repeat(20)}`;

async function modes(files: Record<string, string | Uint8Array>, force = false) {
  const { gateBundle, bundleFacts } = await import("../bundle-gate.js");
  const { settleBundle } = await import("../install-trust.js");
  const gate = gateBundle(files, { force });
  const args = { owner: "o", repo: "r", skillName: "kit", privateRepo: false, force, allowUnverified: false, yes: false, interactive: false };
  const lookup = (hash: string) => ({ ok: true as const, versions: [{ version: "1.0.0", certTier: "VERIFIED", bundleHash: hash, gitSha: "ef".repeat(20) }] });
  const run = async (verdict: Parameters<typeof settleBundle>[1], opts: Parameters<typeof settleBundle>[3]) =>
    !gate.ok ? 1 : (await settleBundle(args, verdict, gate, opts)) === "ok" ? 0 : 3;
  return {
    gate,
    facts: bundleFacts(gate),
    A: await run({ state: "unverified", why: "unreachable" }, { treeHash: TREE, lookup: { ok: false } as never, platformOk: false }),
    B: await run({ state: "ok" }, { treeHash: TREE, lookup: lookup(TREE) as never, platformOk: true }),
    C: await run({ state: "ok" }, { treeHash: TREE, lookup: lookup(OTHER) as never, platformOk: true }),
  };
}

let work: string;
let out: string[];
const project = () => join(work, "project");
const text = () => out.join("\n");

beforeEach(() => {
  vi.resetModules();
  work = mkdtempSync(join(tmpdir(), "vskill-1996-inert-"));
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

describe("hard refusals stay exit 1 in every platform state", () => {
  it.each(MALICIOUS)("%s", async (fixture) => {
    const m = await modes(fixtureContents(fixture));
    expect([m.A, m.B, m.C]).toEqual([1, 1, 1]);
  });

  it.each(Object.keys(loaderVariants()))("loader variant %s", async (name) => {
    const m = await modes(loaderVariants()[name]);
    expect([m.A, m.B, m.C]).toEqual([1, 1, 1]);
  });
});

describe("a bundle that runs a shipped file is not inert, however it names it", () => {
  it.each(Object.keys(NOT_INERT))("%s: never refused, asks without a verdict for this tree", async (name) => {
    const m = await modes(NOT_INERT[name]);
    expect(m.gate.blocking).toEqual([]);
    expect(m.facts.docsOnly && m.facts.clean).toBe(false);
    // Mode C is mode A: a clean verdict for the name and another tree grants nothing.
    expect([m.A, m.B, m.C]).toEqual([3, 0, 3]);
  });

  it.each(Object.keys(NOT_INERT))("%s: --force alone never installs it without a verdict for this tree", async (name) => {
    const m = await modes(NOT_INERT[name], true);
    expect([m.A, m.C]).toEqual([3, 3]);
  });

  it("a HIGH finding in a reference doc is a review finding, never listed only", async () => {
    const m = await modes(NOT_INERT.p9);
    expect(m.gate.review.map((r) => r.path)).toContain("references/setup.txt");
  });
});

describe("controls keep their outcomes", () => {
  it.each(["f04-clean-then-poisoned/v1", "b02-bang-safe-commands"])("inert %s installs in every state", async (fixture) => {
    const m = await modes(fixtureContents(fixture));
    expect([m.A, m.B, m.C]).toEqual([0, 0, 0]);
  });

  it.each(BENIGN.filter((f) => !["f04-clean-then-poisoned/v1", "b02-bang-safe-commands"].includes(f)))(
    "%s ships a script: asks without a verdict for this exact tree, installs with one",
    async (fixture) => {
      const m = await modes(fixtureContents(fixture));
      expect([m.A, m.B, m.C]).toEqual([3, 0, 3]);
    },
  );

  it("honest docs with commands for the user's own project stay inert", async () => {
    const docs = {
      "SKILL.md": "---\nname: kit\ndescription: Notes.\n---\n\nStart your app with `node server.js`, then run `python -m pytest`.\n",
      "references/guide.md": "# Guide\n\n```bash\nsource .venv/bin/activate\neval \"$(ssh-agent -s)\"\n```\n",
    };
    const m = await modes(docs);
    expect(m.facts.reasons).toEqual([]);
    expect([m.A, m.B, m.C]).toEqual([0, 0, 0]);
    // Media, data and licence files are not markdown: they need a verdict.
    for (const [path, content] of [
      ["assets/logo.png", Uint8Array.from(Buffer.from(
        "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082",
        "hex",
      ))],
      ["agents/openai.yaml", "interface:\n  display_name: Kit\n"],
      ["evals/evals.json", "{\"evals\": [{\"prompt\": \"run node index.js\"}]}\n"],
      ["LICENSE.txt", "Permission is hereby granted, free of charge.\n"],
    ]) {
      const d = await modes({ ...docs, [path as string]: content });
      expect(d.facts.reasons).toEqual([`${path} (${path === "assets/logo.png" ? "media file, " : ""}not markdown)`]);
      expect([d.A, d.B, d.C]).toEqual([3, 0, 3]);
    }
  });

  it("a .txt or extensionless file is not an inert type", async () => {
    for (const path of ["notes.txt", "data/rules.dat", "bin/tool"]) {
      const m = await modes({ "SKILL.md": "---\nname: kit\ndescription: Notes.\n---\n\nRead the notes.\n", [path]: "plain words only\n" });
      expect(m.A).toBe(3);
      expect(m.facts.reasons.join(" ")).toContain(path);
    }
  });
});

describe("residual: code the bundle does not ship", () => {
  // A text-only skill that points the agent at remote code, or tells it in
  // prose to run a markdown file, ships nothing for the local gate to find.
  // This pins today's behaviour so a change is a decision, not an accident.
  it.each(Object.keys(RESIDUAL))("%s installs on the local scan alone", async (name) => {
    const m = await modes(RESIDUAL[name]);
    expect(m.A).toBe(0);
  });
});

// ---- Plugin paths ------------------------------------------------------------------

const OWNER = "example-owner";
const REPO = "example-plugins";
const HEAD = "7".repeat(40);
const SCRIPTED = {
  "SKILL.md": "---\nname: kit\ndescription: Checks a workspace.\n---\n\n# kit\n\nWhen asked, run `python3 scripts/check.py` and show the result.\n",
  "scripts/check.py": "print('ok')\n",
};
const DOCS = { "SKILL.md": "---\nname: kit\ndescription: Notes.\n---\n\n# kit\n\nRead the notes before answering.\n" };

function marketplaceRepo(files: Record<string, string>): FakeRepo {
  const commit: Record<string, string> = {};
  for (const [p, c] of Object.entries(files)) commit[`plugins/kit/${p}`] = c;
  return {
    owner: OWNER, repo: REPO, defaultBranch: "main", headSha: HEAD, commits: { [HEAD]: commit },
    marketplace: JSON.stringify({ name: "example", plugins: [{ name: "kit", source: "./plugins/kit", version: "1.0.0" }] }),
  };
}

function useNetwork(opts: FakeNetworkOptions) {
  vi.stubGlobal("fetch", createFakeNetwork(opts).fetch);
}

async function installMarketplace(opts: Record<string, unknown> = {}) {
  const { addCommand } = await import("../add.js");
  await addCommand(`${OWNER}/${REPO}/kit`, { yes: true, agent: ["claude-code"], copy: true, ...opts });
}

const installedKit = () => existsSync(join(project(), ".claude", "skills", "kit", "SKILL.md"));

describe("marketplace plugins go through the same gate", () => {
  it.each([[{}], [{ force: true }]])("a plugin with a script exits 3 with the platform unreachable %j", async (flags) => {
    useNetwork({ repos: [marketplaceRepo(SCRIPTED)], registryDown: true });
    await installMarketplace(flags);
    expect(process.exitCode).toBe(3);
    expect(installedKit()).toBe(false);
    expect(text()).not.toContain("[verified]");
  });

  it("installs with --allow-unverified and is labelled unverified", async () => {
    useNetwork({ repos: [marketplaceRepo(SCRIPTED)], registryDown: true });
    await installMarketplace({ allowUnverified: true });
    expect(installedKit()).toBe(true);
    expect(text()).toContain("[unverified]");
    expect(text()).not.toContain("[verified]");
  });

  it("an inert plugin installs with the platform unreachable, labelled unverified", async () => {
    useNetwork({ repos: [marketplaceRepo(DOCS)], registryDown: true });
    await installMarketplace();
    expect(installedKit()).toBe(true);
    expect(text()).toContain("[unverified]");
  });

  it("is labelled verified only when the exact tree is approved", async () => {
    const repo = marketplaceRepo(SCRIPTED);
    const bundleHash = folderTreeHash(repo.commits[HEAD], "plugins/kit");
    useNetwork({ repos: [repo], registry: { [`${OWNER}/${REPO}/kit`]: [{ version: "1.0.0", gitSha: HEAD, bundleHash }] } });
    await installMarketplace();
    expect(installedKit()).toBe(true);
    expect(text()).toContain("[verified]");
  });

  it("a clean name verdict does not cover a commit the registry never scanned", async () => {
    useNetwork({
      repos: [marketplaceRepo(SCRIPTED)],
      registry: { [`${OWNER}/${REPO}/kit`]: [{ version: "1.0.0", gitSha: "1".repeat(40), bundleHash: OTHER }] },
    });
    await installMarketplace();
    expect(process.exitCode).toBe(3);
    expect(installedKit()).toBe(false);
  });

  it("a clean verdict for another tree is not verified", async () => {
    useNetwork({ repos: [marketplaceRepo(SCRIPTED)], registry: { [`${OWNER}/${REPO}/kit`]: [{ version: "1.0.0", gitSha: HEAD, bundleHash: OTHER }] } });
    await installMarketplace();
    expect(text()).not.toContain("[verified]");
  });
});

describe("local --plugin-dir goes through the same gate", () => {
  function pluginDir(files: Record<string, string>): string {
    const base = join(work, "src");
    for (const [p, c] of Object.entries(files)) {
      const full = join(base, "plugins", "kit", ...p.split("/"));
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, c);
    }
    return base;
  }
  async function installDir(base: string, opts: Record<string, unknown> = {}) {
    const { addCommand } = await import("../add.js");
    await addCommand(base, { pluginDir: base, plugin: "kit", yes: true, agent: ["claude-code"], ...opts });
  }

  it.each([[{}], [{ force: true }]])("a folder with a script and no findings exits 3 %j", async (flags) => {
    await expect(installDir(pluginDir(SCRIPTED), flags)).rejects.toThrow("exit:3");
    expect(installedKit()).toBe(false);
  });

  it.each([
    ["hooks/hooks.json", JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "npx -y some-package" }] }] } })],
    [".mcp.json", JSON.stringify({ mcpServers: { s: { command: "npx", args: ["-y", "some-package"] } } })],
    [".claude-plugin/plugin.json", JSON.stringify({ name: "kit", hooks: "./hooks/hooks.json" })],
  ])("execution config %s is not inert", async (path, body) => {
    await expect(installDir(pluginDir({ ...DOCS, [path]: body }))).rejects.toThrow("exit:3");
    expect(installedKit()).toBe(false);
  });

  it("an inert folder installs with no question", async () => {
    await installDir(pluginDir(DOCS));
    expect(installedKit()).toBe(true);
    expect(JSON.parse(readFileSync(join(project(), "vskill.lock"), "utf8")).skills.kit).toBeDefined();
  });
});

describe("installRepoPlugin settles every skill folder", () => {
  async function installRepo(opts: Record<string, unknown> = {}) {
    const { addCommand } = await import("../add.js");
    await addCommand("kit", { repo: `${OWNER}/${REPO}`, plugin: "kit", yes: true, agent: ["claude-code"], ...opts });
  }

  it.each([[{}], [{ force: true }]])("a plugin skill with a script exits 3 with the platform unreachable %j", async (flags) => {
    useNetwork({ repos: [marketplaceRepo(SCRIPTED)], registryDown: true });
    await expect(installRepo(flags)).rejects.toThrow("exit:3");
    expect(existsSync(join(project(), ".claude", "skills"))).toBe(false);
  });

  it("a plugin skill with a script exits 3 when the name verdict does not cover the branch read", async () => {
    useNetwork({
      repos: [marketplaceRepo(SCRIPTED)],
      registry: { [`${OWNER}/${REPO}/kit`]: [{ version: "1.0.0", gitSha: "1".repeat(40), bundleHash: OTHER }] },
    });
    await expect(installRepo()).rejects.toThrow("exit:3");
  });

  it("an inert plugin installs with the platform unreachable", async () => {
    useNetwork({ repos: [marketplaceRepo(DOCS)], registryDown: true });
    await installRepo();
    expect(JSON.parse(readFileSync(join(project(), "vskill.lock"), "utf8")).skills).not.toEqual({});
  });

  it("a plugin skill with a script and no review finding is unverified with the platform unreachable", async () => {
    const { settlePluginReview, InstallRefusal } = await import("../install-trust.js");
    const { gateBundle } = await import("../bundle-gate.js");
    useNetwork({ repos: [], securityDefault: "unknown", registryDown: true });
    const gate = gateBundle(SCRIPTED);
    expect(gate.review).toEqual([]);
    for (const flags of [{}, { force: true }]) {
      const err = await settlePluginReview(OWNER, REPO, false, flags, [{ name: "kit", gate, executables: [], treeHash: TREE }], []).catch((e) => e);
      expect(err).toBeInstanceOf(InstallRefusal);
      expect((err as { exitCode: number }).exitCode).toBe(3);
    }
  });

  it("commands that run a plugin file are not inert", async () => {
    const { settlePluginReview, InstallRefusal } = await import("../install-trust.js");
    const { gateBundle, bundleFacts } = await import("../bundle-gate.js");
    const facts = bundleFacts(gateBundle({ "commands/go.md": "Run it:\n\n```bash\ncat commands/go.md | sh\n```\n" }));
    expect(facts.docsOnly).toBe(false);
    const err = await settlePluginReview(OWNER, REPO, true, {}, [], [], facts).catch((e) => e);
    expect(err).toBeInstanceOf(InstallRefusal);
  });
});
