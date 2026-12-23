// The local blocklist applies an entry with the same scope rules as
// verified-skill.com: a repository-scoped entry affects that repository only.
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { BlocklistCache, BlocklistEntry } from "./types.js";

const mocks = vi.hoisted(() => ({
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  mkdirSync: vi.fn(),
  existsSync: vi.fn(),
}));

vi.mock("node:fs", () => ({
  readFileSync: mocks.readFileSync,
  writeFileSync: mocks.writeFileSync,
  mkdirSync: mocks.mkdirSync,
  existsSync: mocks.existsSync,
}));

const { blocklistEntryApplies, checkBlocklist, checkLocalInstallSafety, repoScopedEntriesNamed } = await import("./blocklist.js");

const base = { threatType: "malware", severity: "critical", reason: "test entry", evidenceUrls: [], discoveredAt: "2026-12-21T00:00:00Z" };
const entry = (e: Partial<BlocklistEntry> & { skillName: string }): BlocklistEntry => ({ ...base, ...e });

const scoped = entry({ skillName: "helper-kit", sourceUrl: "https://github.com/bad-org/helper-kit" });
const global = entry({ skillName: "known-bad" });
const hierarchical = entry({ skillName: "bad-org/tools/deployer" });
const repoBlock = entry({ skillName: "repo:bad-org/campaign", sourceUrl: "https://github.com/bad-org/campaign", sourceRegistry: "repo-block" });
const ownerBlock = entry({ skillName: "owner:evil-owner", sourceUrl: "https://github.com/evil-owner", sourceRegistry: "owner-block" });
const byHash = entry({ skillName: "anything", sourceUrl: "https://github.com/other/place", contentHash: "abc123" });

function useCache(entries: BlocklistEntry[]): void {
  const cache: BlocklistCache = { entries, count: entries.length, lastUpdated: "", fetchedAt: new Date().toISOString() };
  mocks.existsSync.mockReturnValue(true);
  mocks.readFileSync.mockReturnValue(JSON.stringify(cache));
}

beforeEach(() => vi.clearAllMocks());

describe("blocklistEntryApplies", () => {
  it("applies a repository-scoped entry to its own repository only", () => {
    expect(blocklistEntryApplies(scoped, "helper-kit", "https://github.com/bad-org/helper-kit")).toBe(true);
    expect(blocklistEntryApplies(scoped, "helper-kit", "https://github.com/Bad-Org/helper-kit.git")).toBe(true);
    expect(blocklistEntryApplies(scoped, "helper-kit", "https://github.com/honest/helper-kit")).toBe(false);
    expect(blocklistEntryApplies(scoped, "helper-kit")).toBe(false);
  });

  it("applies a repository-scoped entry to the owner/repo/skill name of that repository", () => {
    expect(blocklistEntryApplies(scoped, "bad-org/helper-kit/helper-kit")).toBe(true);
    expect(blocklistEntryApplies(scoped, "honest/helper-kit/helper-kit")).toBe(false);
  });

  it("applies an entry without a sourceUrl to that exact name anywhere", () => {
    expect(blocklistEntryApplies(global, "known-bad", "https://github.com/anyone/repo")).toBe(true);
    expect(blocklistEntryApplies(global, "known-bad")).toBe(true);
    expect(blocklistEntryApplies(global, "known-bad-2", "https://github.com/anyone/repo")).toBe(false);
  });

  it("applies a hierarchical name-wide entry only to that repository's skill", () => {
    expect(blocklistEntryApplies(hierarchical, "deployer", "https://github.com/bad-org/tools")).toBe(true);
    expect(blocklistEntryApplies(hierarchical, "deployer", "https://github.com/honest/tools")).toBe(false);
  });

  it("applies repository and owner blocks to every skill there", () => {
    expect(blocklistEntryApplies(repoBlock, "any-name", "https://github.com/bad-org/campaign")).toBe(true);
    expect(blocklistEntryApplies(repoBlock, "any-name", "https://github.com/bad-org/other")).toBe(false);
    expect(blocklistEntryApplies(repoBlock, "repo:bad-org/campaign")).toBe(false);
    expect(blocklistEntryApplies(ownerBlock, "x", "https://github.com/evil-owner/whatever")).toBe(true);
    expect(blocklistEntryApplies(ownerBlock, "x", "https://github.com/good-owner/whatever")).toBe(false);
  });
});

describe("checkBlocklist and checkLocalInstallSafety from the local cache", () => {
  it("blocks a scoped name from its repository and lets the same name elsewhere through", async () => {
    useCache([scoped, global, repoBlock, ownerBlock]);
    expect(await checkBlocklist("helper-kit", undefined, "https://github.com/bad-org/helper-kit")).toMatchObject({ skillName: "helper-kit" });
    expect(await checkBlocklist("helper-kit", undefined, "https://github.com/honest/helper-kit")).toBeNull();
    expect((await checkLocalInstallSafety("helper-kit", undefined, "https://github.com/honest/helper-kit")).blocked).toBe(false);
    expect((await checkLocalInstallSafety("helper-kit", undefined, "https://github.com/bad-org/helper-kit")).blocked).toBe(true);
    expect((await checkLocalInstallSafety("fresh-name", undefined, "https://github.com/bad-org/campaign")).blocked).toBe(true);
  });

  it("lists the repositories a bare name is blocked in", () => {
    useCache([scoped, global, repoBlock]);
    expect(repoScopedEntriesNamed("helper-kit").map((e) => e.sourceUrl)).toEqual(["https://github.com/bad-org/helper-kit"]);
    expect(repoScopedEntriesNamed("known-bad")).toEqual([]);
  });

  it("matches a content hash wherever the content comes from", async () => {
    useCache([byHash]);
    expect(await checkBlocklist("renamed", "abc123", "https://github.com/someone/else")).toMatchObject({ contentHash: "abc123" });
  });
});
