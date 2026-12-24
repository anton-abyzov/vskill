import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillLockEntry } from "../lockfile/types.js";

const m = vi.hoisted(() => ({
  live: vi.fn(),
  local: vi.fn(),
  visibility: new Map<string, "public" | "private" | "rate_limited">(),
}));

vi.mock("./blocklist.js", () => ({ checkInstallSafety: m.live, checkLocalInstallSafety: m.local }));
vi.mock("../discovery/github-tree.js", async () => {
  const v = await import("../lib/repo-visibility.js");
  return {
    getDefaultBranch: async (owner: string, repo: string) => {
      const known = m.visibility.get(`${owner}/${repo}`);
      if (known === "rate_limited") v.recordRepoVisibilityFailure(owner, repo, "rate_limited");
      else if (known) v.recordRepoVisibility(owner, repo, { visibility: known });
      return "main"; // a repo not listed answers 404: neither public nor a failure
    },
  };
});

import {
  blockedReason,
  blockedUpdateMessage,
  blocklistAnswered,
  checkEntrySafety,
  checkRegistryRecord,
  checkRepoInstallSafety,
  staleListNote,
} from "./entry-safety.js";
import { _resetPrivateSourceForTests } from "../lib/private-source.js";
import { _resetRepoVisibilityForTests } from "../lib/repo-visibility.js";

const CLEAR = { blocked: false, rejected: false, checked: "live" as const };
const entry = (over: Partial<SkillLockEntry>): SkillLockEntry =>
  ({ version: "1.0.0", sha: "a", tier: "UNSCANNED", installedAt: "", source: "github:acme/tools", ...over });

beforeEach(() => {
  m.live.mockReset().mockResolvedValue(CLEAR);
  m.local.mockReset().mockResolvedValue({ ...CLEAR, checked: "cache" });
  m.visibility.clear();
  m.visibility.set("acme/tools", "public");
  m.visibility.set("acme/secret", "private");
  m.visibility.set("acme/unanswered", "rate_limited");
  _resetRepoVisibilityForTests();
  _resetPrivateSourceForTests();
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

describe("checkRepoInstallSafety", () => {
  it("asks the platform about a public repository only", async () => {
    expect((await checkRepoInstallSafety("kit", "acme", "tools")).checked).toBe("live");
    expect(m.live).toHaveBeenCalledWith("kit", undefined, "https://github.com/acme/tools");
    m.live.mockClear();
    for (const repo of ["secret", "unanswered", "hidden"]) {
      expect((await checkRepoInstallSafety("kit", "acme", repo)).checked).toBe("cache");
      expect(m.local).toHaveBeenLastCalledWith("kit", undefined, `https://github.com/acme/${repo}`);
    }
    expect(m.live).not.toHaveBeenCalled();
  });
});

describe("checkEntrySafety", () => {
  it.each([
    ["github:acme/tools", "kit"],
    ["github:acme/tools#plugin:bundle", "bundle"],
    ["marketplace:acme/tools#bundle", "bundle"],
  ])("checks %s under the name install checks", async (source, name) => {
    const safety = await checkEntrySafety("kit", entry({ source }));
    expect(m.live).toHaveBeenCalledWith(name, undefined, "https://github.com/acme/tools");
    expect(safety).toMatchObject({ checked: "live", ownSource: false });
  });

  describe("the skills a plugin entry records", () => {
    const REPO_URL = "https://github.com/acme/tools";
    const blocks = (name: string) => async (asked: string) => ({ ...CLEAR, blocked: asked === name });

    it.each([
      ["marketplace, by its skills", { source: "marketplace:acme/tools#bundle", skills: ["one", "two"] }],
      ["marketplace, by its files", { source: "marketplace:acme/tools#bundle", files: ["one/SKILL.md", "two/SKILL.md", "two/docs/a.md"] }],
      ["--plugin, by its files", { source: "github:acme/tools#plugin:bundle", files: ["SKILL.md", "go.md", "one/SKILL.md", "two/SKILL.md"] }],
    ])("are checked too (%s)", async (_what, over) => {
      m.live.mockImplementation(blocks("two"));
      const safety = await checkEntrySafety("bundle", entry(over));
      expect(m.live.mock.calls).toEqual(["bundle", "one", "two"].map((name) => [name, undefined, REPO_URL]));
      expect(safety).toMatchObject({ blocked: true, blockedSkill: "two", ownSource: false });
      expect(blockedReason(safety)).toContain("its skill two is on the verified-skill.com blocklist");
    });

    it("of a private repository are looked up in the downloaded list only", async () => {
      m.local.mockImplementation(blocks("one"));
      const safety = await checkEntrySafety("bundle", entry({ source: "marketplace:acme/secret#bundle", skills: ["one"] }));
      expect(safety).toMatchObject({ blocked: true, blockedSkill: "one", ownSource: true });
      expect(m.live).not.toHaveBeenCalled();
    });

    it("one name without an answer leaves the entry without one", async () => {
      m.live.mockImplementation(async (name: string) => ({ ...CLEAR, checked: name === "one" ? "none" : "live" }));
      expect(blocklistAnswered(await checkEntrySafety("bundle", entry({ source: "marketplace:acme/tools#bundle", skills: ["one", "two"] })))).toBe(false);
    });
  });

  it.each([
    ["a repository GitHub says is private", { source: "github:acme/secret" }, true],
    ["a repository GitHub hides", { source: "github:acme/hidden" }, true],
    ["an entry marked private", { source: "github:acme/tools", sourcePrivate: true }, true],
    ["a repository GitHub gave no answer about", { source: "github:acme/unanswered" }, false],
    ["a source nobody can parse", { source: "gitlab:acme/tools" }, false],
  ])("%s never reaches the platform", async (_what, over, ownSource) => {
    expect((await checkEntrySafety("kit", entry(over))).ownSource).toBe(ownSource);
    expect(m.live).not.toHaveBeenCalled();
    expect(m.local).toHaveBeenCalledTimes(1);
  });

  it("a registry entry is checked by name, and by its recorded repository only when that is public", async () => {
    await checkEntrySafety("kit", entry({ source: "registry:kit" }));
    expect(m.live).toHaveBeenLastCalledWith("kit", undefined, undefined);
    await checkEntrySafety("kit", entry({ source: "registry:kit", sourceRepoUrl: "https://github.com/acme/tools" }));
    expect(m.live).toHaveBeenLastCalledWith("kit", undefined, "https://github.com/acme/tools");
    m.live.mockClear();
    const hidden = await checkEntrySafety("kit", entry({ source: "registry:kit", sourceRepoUrl: "https://github.com/acme/secret" }));
    expect(m.live).not.toHaveBeenCalled();
    expect(hidden.ownSource).toBe(false);
  });

  it("an error is no answer from a public source", async () => {
    m.live.mockRejectedValue(new Error("bad list"));
    const safety = await checkEntrySafety("kit", entry({}));
    expect(safety).toMatchObject({ checked: "none", ownSource: false });
    expect(blocklistAnswered(safety)).toBe(false);
  });
});

describe("checkRegistryRecord", () => {
  it("T0 is blocked whatever the blocklist says", async () => {
    expect(await checkRegistryRecord("kit", { repoUrl: "https://github.com/acme/tools", trustTier: "T0" })).toMatchObject({ blocked: true, blockedTier: true });
  });

  it("checks the blocklist with the repository of the record", async () => {
    await checkRegistryRecord("kit", { repoUrl: "https://github.com/acme/tools", trustTier: "T4" });
    expect(m.live).toHaveBeenCalledWith("kit", undefined, "https://github.com/acme/tools");
  });

  it("takes the repository from the record's name when it names none", async () => {
    await checkRegistryRecord("kit", { name: "acme/tools/kit" });
    expect(m.live).toHaveBeenLastCalledWith("kit", undefined, "https://github.com/acme/tools");
    await checkRegistryRecord("kit", { name: "kit" });
    expect(m.live).toHaveBeenLastCalledWith("kit", undefined, undefined);
  });

  it("an error is no answer", async () => {
    m.live.mockRejectedValue(new Error("bad list"));
    expect(blocklistAnswered(await checkRegistryRecord("kit", {}))).toBe(false);
  });
});

describe("messages", () => {
  const listed = (reason: string) => ({
    ...CLEAR, blocked: true, ownSource: false,
    entry: { skillName: "kit", threatType: "malware", severity: "critical", reason, evidenceUrls: [], discoveredAt: "" },
  });

  it("starts with the words Studio looks for and names the reason and the remove command", () => {
    const message = blockedUpdateMessage("kit", listed("steals keys."), true);
    expect(message).toMatch(/^Refusing to update kit: /);
    expect(message).toContain("(malware, critical): steals keys. The installed copy");
    expect(message).toContain("vskill remove kit --global");
  });

  it("keeps platform text on one line without control characters", () => {
    expect(blockedReason(listed("one\n\u001b[2Jtwo"))).toBe("on the verified-skill.com blocklist (malware, critical): one [2Jtwo");
  });

  it("a block without an entry still gives a reason", () => {
    expect(blockedReason({ ...CLEAR, blocked: true, ownSource: false })).toContain("no reason given");
  });

  it("says how old a list is only when it could not be refreshed", () => {
    expect(staleListNote(CLEAR)).toBeNull();
    expect(staleListNote({ ...CLEAR, checked: "cache", staleCacheFrom: "2026-12-20T08:30:00.000Z" })).toContain("2026-12-20 08:30 UTC");
    expect(staleListNote({ ...CLEAR, checked: "cache", staleCacheFrom: "undefined" })).toContain("an unknown date");
  });
});
