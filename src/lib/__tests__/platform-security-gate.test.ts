// 1996 (AC-05): an unknown, unreachable or PENDING platform answer is
// "unverified". It installs with --allow-unverified, after a yes at a
// terminal (default No), and never in a non-interactive run.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const report = vi.hoisted(() => ({ value: null as unknown }));
const lookups = vi.hoisted(() => ({ names: [] as string[] }));
vi.mock("../../security/index.js", () => ({
  checkPlatformSecurity: async (name: string) => {
    lookups.names.push(name);
    return report.value;
  },
}));
const visibility = vi.hoisted(() => ({ failure: undefined as undefined | "rate_limited" | "unavailable" }));
vi.mock("../repo-visibility.js", () => ({
  getRepoVisibility: () => "unknown",
  getRepoVisibilityFailure: () => visibility.failure,
}));

import { decideUnverifiedInstall, platformSecurityGate, platformSecurityVerdict } from "../platform-security.js";

const base = { owner: "example-owner", repo: "example-skill", skillName: "s", privateRepo: false, force: false };
const pass = { hasCritical: false, overallVerdict: "PASS", providers: [{ provider: "p", status: "PASS", verdict: "PASS", criticalCount: 0 }], reportUrl: "" };
const pending = { hasCritical: false, overallVerdict: "PENDING", providers: [{ provider: "p", status: "PENDING", verdict: null, criticalCount: 0 }], reportUrl: "" };
const critical = { hasCritical: true, overallVerdict: "FAIL", providers: [{ provider: "p", status: "FAIL", verdict: "FAIL", criticalCount: 1 }], reportUrl: "" };

beforeEach(() => {
  lookups.names = [];
  visibility.failure = undefined;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("platformSecurityGate", () => {
  it("passes a clean report", async () => {
    report.value = pass;
    expect(await platformSecurityGate({ ...base, interactive: false })).toBe("ok");
  });

  it.each([["no answer (404 or unreachable)", null], ["PENDING", pending]])(
    "blocks %s in a non-interactive run",
    async (_label, value) => {
      report.value = value;
      expect(await platformSecurityGate({ ...base, interactive: false })).toBe("blocked");
    },
  );

  it("installs an unverified skill with --allow-unverified", async () => {
    report.value = null;
    expect(await platformSecurityGate({ ...base, interactive: false, allowUnverified: true })).toBe("ok");
  });

  it("does not let --force stand in for --allow-unverified", async () => {
    report.value = pending;
    expect(await platformSecurityGate({ ...base, force: true, interactive: false })).toBe("blocked");
  });

  it("asks at a terminal and follows the answer", async () => {
    report.value = null;
    const no = vi.fn(async () => false);
    const yes = vi.fn(async () => true);
    expect(await platformSecurityGate({ ...base, interactive: true, confirm: no })).toBe("blocked");
    expect(await platformSecurityGate({ ...base, interactive: true, confirm: yes })).toBe("ok");
    expect(no).toHaveBeenCalledWith(expect.stringContaining("unverified"));
  });

  it("never asks with -y, in CI or without a TTY", async () => {
    report.value = null;
    const confirm = vi.fn(async () => true);
    expect(await platformSecurityGate({ ...base, yes: true, confirm })).toBe("blocked");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("keeps blocking a CRITICAL report unless --force", async () => {
    report.value = critical;
    expect(await platformSecurityGate({ ...base, interactive: true, confirm: async () => true })).toBe("blocked");
    expect(await platformSecurityGate({ ...base, force: true, interactive: false })).toBe("ok");
  });

  it("does not look up a private repo", async () => {
    report.value = null;
    expect(await platformSecurityGate({ ...base, privateRepo: true, interactive: false })).toBe("ok");
    expect(lookups.names).toEqual([]);
  });

  it.each(["rate_limited", "unavailable"] as const)(
    "treats a repo whose visibility GitHub could not confirm (%s) as unverified, without a lookup",
    async (failure) => {
      visibility.failure = failure;
      report.value = pass;
      expect(await platformSecurityGate({ ...base, privateRepo: true, interactive: false })).toBe("blocked");
      expect(await platformSecurityGate({ ...base, privateRepo: true, interactive: false, allowUnverified: true })).toBe("ok");
      expect(lookups.names).toEqual([]);
    },
  );
});

describe("decideUnverifiedInstall after the bundle scan", () => {
  const docs = { clean: true, docsOnly: true, reasons: [] };
  const scripted = { clean: true, docsOnly: false, reasons: ["scripts/run.sh (script)"] };

  it("installs a clean docs-only bundle in every mode and says the platform did not verify it", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const confirm = vi.fn(async () => false);
    expect(await decideUnverifiedInstall({ ...base, interactive: false }, "no answer", docs)).toBe("ok");
    expect(await decideUnverifiedInstall({ ...base, interactive: true, confirm }, "no answer", docs)).toBe("ok");
    expect(confirm).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join("\n")).toContain("Not verified by the platform; local scan clean");
  });

  it("does not treat a docs-only bundle with findings as clean", async () => {
    expect(await decideUnverifiedInstall({ ...base, interactive: false }, "no answer", { ...docs, clean: false })).toBe("blocked");
  });

  it("refuses executable content in a non-interactive run and names the flag", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await decideUnverifiedInstall({ ...base, interactive: false }, "no answer", scripted)).toBe("blocked");
    expect(err.mock.calls.flat().join("\n")).toContain("--allow-unverified");
  });

  it("asks at a terminal (default No) and takes --allow-unverified", async () => {
    expect(await decideUnverifiedInstall({ ...base, interactive: true, confirm: async () => true }, "x", scripted)).toBe("ok");
    expect(await decideUnverifiedInstall({ ...base, interactive: true, confirm: async () => false }, "x", scripted)).toBe("blocked");
    expect(await decideUnverifiedInstall({ ...base, allowUnverified: true, interactive: false }, "x", scripted)).toBe("ok");
  });

  it("reports a rate-limited visibility lookup as unverified, not refused", async () => {
    visibility.failure = "rate_limited";
    const verdict = await platformSecurityVerdict({ ...base, privateRepo: true });
    expect(verdict.state).toBe("unverified");
    expect(lookups.names).toEqual([]);
  });
});

describe("platformSecurityVerdict counts only an explicit pass as clean", () => {
  const provider = (status: string, criticalCount = 0) => ({ provider: "p", status, verdict: status, criticalCount });
  const r = (overallVerdict: string, providers = [provider("PASS")], hasCritical = false) => ({ hasCritical, overallVerdict, providers, reportUrl: "" });

  it.each([
    ["PASS", r("PASS")],
    ["CERTIFIED", r("CERTIFIED")],
  ])("%s with every provider passing is ok", async (_label, value) => {
    report.value = value;
    expect(await platformSecurityVerdict(base)).toEqual({ state: "ok" });
  });

  it.each([
    ["FAIL with no CRITICAL finding", r("FAIL", [provider("FAIL")])],
    ["FAIL with a passing provider", r("FAIL", [provider("PASS")])],
    ["CONCERNS", r("CONCERNS")],
    ["PENDING", r("PENDING", [provider("PENDING")])],
    ["TIMED_OUT", r("TIMED_OUT", [provider("TIMED_OUT")])],
    ["an unknown verdict", r("APPROVED")],
    ["a missing verdict", { hasCritical: false, providers: [provider("PASS")], reportUrl: "" }],
    ["PASS with no providers", r("PASS", [])],
    ["PASS with a failing provider", r("PASS", [provider("PASS"), provider("FAIL")])],
    ["PASS with a critical count on a passing provider", r("PASS", [provider("PASS", 2)])],
    ["PASS with a provider verdict CONCERNS", r("PASS", [{ provider: "p", status: "PASS", verdict: "CONCERNS", criticalCount: 0 }])],
    ["PASS with a provider verdict FAIL", r("PASS", [{ provider: "p", status: "PASS", verdict: "FAIL", criticalCount: 0 }])],
  ])("%s is unverified, never ok", async (_label, value) => {
    report.value = value;
    const verdict = await platformSecurityVerdict(base);
    expect(verdict.state).toBe("unverified");
    // Unverified goes to the exit 3 path, not a refusal.
    expect(await platformSecurityGate({ ...base, interactive: false })).toBe("blocked");
    expect(await platformSecurityGate({ ...base, interactive: false, allowUnverified: true })).toBe("ok");
  });

  it("FAIL without a CRITICAL finding does not install a script bundle on an approved tree", async () => {
    const { gateBundle } = await import("../../commands/bundle-gate.js");
    const { settleBundle } = await import("../../commands/install-trust.js");
    const { platformClean } = await import("../platform-security.js");
    const tree = `git-tree:${"ab".repeat(20)}`;
    const gate = gateBundle({ "SKILL.md": "# Kit\n\nRun `bash scripts/run.sh`.\n", "scripts/run.sh": "echo vskill-probe-marker\n" });
    const lookup = { ok: true as const, versions: [{ version: "1.0.0", certTier: "VERIFIED", bundleHash: tree, gitSha: "ef".repeat(20) }] };
    for (const overall of ["FAIL", "CONCERNS", "BOGUS"]) {
      report.value = r(overall, [provider(overall === "FAIL" ? "FAIL" : "PASS")]);
      const raw = await platformSecurityVerdict(base);
      const args = { ...base, interactive: false, allowUnverified: false, yes: false };
      expect(await settleBundle(args, raw, gate, { treeHash: tree, lookup: lookup as never, platformOk: platformClean(raw) })).toBe("blocked");
    }
    report.value = pass;
    const raw = await platformSecurityVerdict(base);
    expect(await settleBundle({ ...base, interactive: false }, raw, gate, { treeHash: tree, lookup: lookup as never, platformOk: platformClean(raw) })).toBe("ok");
  });

  it("a CRITICAL finding still blocks (exit 1 path)", async () => {
    report.value = critical;
    expect(await platformSecurityVerdict(base)).toEqual({ state: "blocked" });
    expect(await platformSecurityGate({ ...base, interactive: false, allowUnverified: true })).toBe("blocked");
  });
});

describe("install --help", () => {
  it("lists --allow-unverified and --force on the install command", () => {
    const src = readFileSync(new URL("../../index.ts", import.meta.url), "utf8");
    const install = src.match(/\.command\("install \[source\]"\)[\s\S]*?\.action\(/)?.[0] ?? "";
    expect(install).toContain('"--allow-unverified"');
    expect(install).toContain('"--force"');
  });
});
