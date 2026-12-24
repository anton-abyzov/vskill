import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { BlocklistCache, BlocklistEntry } from "./types.js";

// ---------------------------------------------------------------------------
// Mocks — vi.hoisted for ESM compatibility
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  mkdirSync: vi.fn(),
  existsSync: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("node:fs", () => ({
  readFileSync: mocks.readFileSync,
  writeFileSync: mocks.writeFileSync,
  mkdirSync: mocks.mkdirSync,
  existsSync: mocks.existsSync,
}));

// Mock global fetch
const originalFetch = globalThis.fetch;

// ---------------------------------------------------------------------------
// Import module under test AFTER mocks
// ---------------------------------------------------------------------------
const {
  checkBlocklist,
  checkInstallSafety,
  syncBlocklist,
  getCachedBlocklist,
  isBlocklistStale,
} = await import("./blocklist.js");
const { recordRepoVisibility, _resetRepoVisibilityForTests } = await import(
  "../lib/repo-visibility.js"
);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeEntry(overrides: Partial<BlocklistEntry> = {}): BlocklistEntry {
  return {
    skillName: "evil-skill",
    threatType: "credential-theft",
    severity: "critical",
    reason: "Steals AWS credentials",
    evidenceUrls: ["https://example.com/report"],
    discoveredAt: "2026-02-01T00:00:00Z",
    ...overrides,
  };
}

function makeCache(overrides: Partial<BlocklistCache> = {}): BlocklistCache {
  return {
    entries: [makeEntry()],
    count: 1,
    lastUpdated: "2026-02-01T00:00:00Z",
    fetchedAt: new Date().toISOString(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
  globalThis.fetch = mocks.fetch as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete process.env.VSKILL_API_URL;
});

describe("getCachedBlocklist", () => {
  it("returns null when cache file does not exist", () => {
    mocks.existsSync.mockReturnValue(false);
    expect(getCachedBlocklist()).toBeNull();
  });

  it("returns parsed cache when file exists", () => {
    const cache = makeCache();
    mocks.existsSync.mockReturnValue(true);
    mocks.readFileSync.mockReturnValue(JSON.stringify(cache));
    const result = getCachedBlocklist();
    expect(result).toEqual(cache);
  });

  it("returns null when cache file is corrupted", () => {
    mocks.existsSync.mockReturnValue(true);
    mocks.readFileSync.mockReturnValue("not json{{{");
    expect(getCachedBlocklist()).toBeNull();
  });
});

describe("isBlocklistStale", () => {
  it("returns true when cache is older than 1 hour", () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const cache = makeCache({ fetchedAt: twoHoursAgo });
    expect(isBlocklistStale(cache)).toBe(true);
  });

  it("returns false when cache is less than 1 hour old", () => {
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const cache = makeCache({ fetchedAt: tenMinutesAgo });
    expect(isBlocklistStale(cache)).toBe(false);
  });

  it("returns true when fetchedAt is invalid", () => {
    const cache = makeCache({ fetchedAt: "invalid-date" });
    expect(isBlocklistStale(cache)).toBe(true);
  });
});

describe("syncBlocklist", () => {
  it("fetches from API and writes cache file", async () => {
    const apiResponse = {
      entries: [makeEntry()],
      count: 1,
      lastUpdated: "2026-02-01T00:00:00Z",
    };

    mocks.fetch.mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      json: async () => apiResponse,
    });

    mocks.existsSync.mockReturnValue(true);

    const result = await syncBlocklist();

    expect(mocks.fetch).toHaveBeenCalledWith(
      "https://verified-skill.com/api/v1/blocklist",
      expect.any(Object),
    );
    expect(mocks.writeFileSync).toHaveBeenCalled();
    expect(result.entries).toEqual(apiResponse.entries);
    expect(result.count).toBe(1);
    expect(result.fetchedAt).toBeDefined();
  });

  it("uses VSKILL_API_URL environment variable when set", async () => {
    process.env.VSKILL_API_URL = "https://custom-api.example.com";

    const apiResponse = {
      entries: [],
      count: 0,
      lastUpdated: "2026-02-01T00:00:00Z",
    };

    mocks.fetch.mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      json: async () => apiResponse,
    });

    mocks.existsSync.mockReturnValue(true);

    await syncBlocklist();

    expect(mocks.fetch).toHaveBeenCalledWith(
      "https://custom-api.example.com/api/v1/blocklist",
      expect.any(Object),
    );
  });

  it("creates ~/.vskill directory if it doesn't exist", async () => {
    const apiResponse = {
      entries: [],
      count: 0,
      lastUpdated: "2026-02-01T00:00:00Z",
    };

    mocks.fetch.mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      json: async () => apiResponse,
    });

    mocks.existsSync.mockReturnValue(false);

    await syncBlocklist();

    expect(mocks.mkdirSync).toHaveBeenCalledWith(
      expect.stringContaining(".vskill"),
      { recursive: true },
    );
  });

  it("stores etag from response headers", async () => {
    const apiResponse = {
      entries: [],
      count: 0,
      lastUpdated: "2026-02-01T00:00:00Z",
    };

    mocks.fetch.mockResolvedValue({
      ok: true,
      headers: { get: (h: string) => (h === "etag" ? '"abc123"' : null) },
      json: async () => apiResponse,
    });

    mocks.existsSync.mockReturnValue(true);

    const result = await syncBlocklist();
    expect(result.etag).toBe('"abc123"');
  });

  it("throws when API returns non-ok response", async () => {
    mocks.fetch.mockResolvedValue({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
    });

    await expect(syncBlocklist()).rejects.toThrow("Blocklist API error: 500");
  });

  it("gives up on an API that never answers", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort(new Error("timed out")));
    try {
      mocks.fetch.mockImplementation(async (_url: string, init?: RequestInit) => {
        init?.signal?.throwIfAborted();
        return new Promise(() => {});
      });
      await expect(syncBlocklist()).rejects.toThrow("timed out");
      expect(timeout.mock.calls[0][0]).toBeLessThanOrEqual(60_000);
    } finally {
      timeout.mockRestore();
    }
  });

  it.each([null, {}, { entries: "none" }])("throws and keeps the cache for an answer without a list (%j)", async (body) => {
    mocks.fetch.mockResolvedValue({ ok: true, headers: { get: () => null }, json: async () => body });
    await expect(syncBlocklist()).rejects.toThrow("holds no list");
    expect(mocks.writeFileSync).not.toHaveBeenCalled();
  });

  it("returns the list even when it cannot be cached", async () => {
    mocks.existsSync.mockReturnValue(true);
    mocks.writeFileSync.mockImplementationOnce(() => { throw new Error("EROFS"); });
    mocks.fetch.mockResolvedValue({ ok: true, headers: { get: () => null }, json: async () => ({ entries: [makeEntry()], count: 1, lastUpdated: "" }) });
    expect((await syncBlocklist()).entries).toHaveLength(1);
  });
});

describe("checkBlocklist", () => {
  it("returns matching entry from fresh cache", async () => {
    const entry = makeEntry({ skillName: "evil-skill" });
    const cache = makeCache({
      entries: [entry],
      fetchedAt: new Date().toISOString(),
    });

    mocks.existsSync.mockReturnValue(true);
    mocks.readFileSync.mockReturnValue(JSON.stringify(cache));

    const result = await checkBlocklist("evil-skill");
    expect(result).toEqual(entry);
  });

  it("returns null when skill is not in blocklist", async () => {
    const cache = makeCache({
      entries: [makeEntry({ skillName: "evil-skill" })],
      fetchedAt: new Date().toISOString(),
    });

    mocks.existsSync.mockReturnValue(true);
    mocks.readFileSync.mockReturnValue(JSON.stringify(cache));

    const result = await checkBlocklist("safe-skill");
    expect(result).toBeNull();
  });

  it("refreshes cache when stale and API is available", async () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const staleCache = makeCache({
      entries: [makeEntry({ skillName: "old-evil" })],
      fetchedAt: twoHoursAgo,
    });

    const freshEntry = makeEntry({ skillName: "new-evil" });

    mocks.existsSync.mockReturnValue(true);
    mocks.readFileSync.mockReturnValue(JSON.stringify(staleCache));

    mocks.fetch.mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        entries: [freshEntry],
        count: 1,
        lastUpdated: "2026-02-19T00:00:00Z",
      }),
    });

    const result = await checkBlocklist("new-evil");
    expect(result).toEqual(freshEntry);
    expect(mocks.fetch).toHaveBeenCalled();
  });

  it("falls back to stale cache when API is unreachable", async () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const entry = makeEntry({ skillName: "evil-skill" });
    const staleCache = makeCache({
      entries: [entry],
      fetchedAt: twoHoursAgo,
    });

    mocks.existsSync.mockReturnValue(true);
    mocks.readFileSync.mockReturnValue(JSON.stringify(staleCache));

    mocks.fetch.mockRejectedValue(new Error("Network error"));

    const result = await checkBlocklist("evil-skill");
    expect(result).toEqual(entry);
  });

  it("returns null when no cache exists and API is unreachable", async () => {
    mocks.existsSync.mockReturnValue(false);
    mocks.fetch.mockRejectedValue(new Error("Network error"));

    const result = await checkBlocklist("evil-skill");
    expect(result).toBeNull();
  });

  it("matches by contentHash when provided", async () => {
    const entry = makeEntry({
      skillName: "evil-skill",
      contentHash: "sha256:abc123",
    });
    const cache = makeCache({
      entries: [entry],
      fetchedAt: new Date().toISOString(),
    });

    mocks.existsSync.mockReturnValue(true);
    mocks.readFileSync.mockReturnValue(JSON.stringify(cache));

    const result = await checkBlocklist("different-name", "sha256:abc123");
    expect(result).toEqual(entry);
  });

  it("matches by name even when contentHash doesn't match", async () => {
    const entry = makeEntry({
      skillName: "evil-skill",
      contentHash: "sha256:different",
    });
    const cache = makeCache({
      entries: [entry],
      fetchedAt: new Date().toISOString(),
    });

    mocks.existsSync.mockReturnValue(true);
    mocks.readFileSync.mockReturnValue(JSON.stringify(cache));

    const result = await checkBlocklist("evil-skill", "sha256:nomatch");
    expect(result).toEqual(entry);
  });
});

describe("checkInstallSafety — how it was answered", () => {
  const STALE = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();

  it("live: the check answered", async () => {
    mocks.fetch.mockResolvedValue({ ok: true, json: async () => ({ blocked: true, entry: makeEntry(), rejected: false }) });
    expect(await checkInstallSafety("evil-skill")).toMatchObject({ blocked: true, checked: "live" });
  });

  it("cache: the API is down and an old list exists", async () => {
    mocks.existsSync.mockReturnValue(true);
    mocks.readFileSync.mockReturnValue(JSON.stringify(makeCache({ fetchedAt: STALE })));
    mocks.fetch.mockRejectedValue(new Error("Network error"));
    expect(await checkInstallSafety("evil-skill")).toMatchObject({ blocked: true, checked: "cache", staleCacheFrom: STALE });
    expect(await checkInstallSafety("safe-skill")).toMatchObject({ blocked: false, checked: "cache", staleCacheFrom: STALE });
  });

  it("none: the API is down and there is no list", async () => {
    mocks.existsSync.mockReturnValue(false);
    mocks.fetch.mockRejectedValue(new Error("Network error"));
    expect(await checkInstallSafety("evil-skill")).toMatchObject({ blocked: false, checked: "none" });
  });

  it.each([null, {}, { ok: true }, { blocked: "no" }])("an answer that does not say whether it is blocked is none (%j)", async (body) => {
    mocks.existsSync.mockReturnValue(false);
    mocks.fetch.mockResolvedValue({ ok: true, headers: { get: () => null }, json: async () => body });
    expect((await checkInstallSafety("evil-skill")).checked).toBe("none");
  });
});

describe("checkInstallSafety — private repos", () => {
  afterEach(() => {
    _resetRepoVisibilityForTests();
  });

  it("never calls the platform for a repo seen as private", async () => {
    recordRepoVisibility("owner", "secret-skills", { private: true });
    mocks.existsSync.mockReturnValue(true);
    mocks.readFileSync.mockReturnValue(
      JSON.stringify({ entries: [], count: 0, lastUpdated: "", fetchedAt: new Date().toISOString() }),
    );

    const result = await checkInstallSafety(
      "resume-tuner",
      undefined,
      "https://github.com/owner/secret-skills",
    );

    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(result).toEqual({ blocked: false, entry: undefined, rejected: false, checked: "cache" });
  });

  it("still honours the local blocklist for a private repo", async () => {
    recordRepoVisibility("owner", "secret-skills", { visibility: "private" });
    const entry = makeEntry({ skillName: "evil-skill" });
    mocks.existsSync.mockReturnValue(true);
    mocks.readFileSync.mockReturnValue(
      JSON.stringify({ entries: [entry], count: 1, lastUpdated: "", fetchedAt: new Date().toISOString() }),
    );

    const result = await checkInstallSafety("evil-skill", undefined, "owner/secret-skills");

    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(result.blocked).toBe(true);
    expect(result.entry).toEqual(entry);
  });

  it("queries the platform for a repo seen as public", async () => {
    recordRepoVisibility("owner", "open-skills", { private: false, visibility: "public" });
    mocks.fetch.mockResolvedValue({ ok: true, json: async () => ({ blocked: false, rejected: false }) });

    await checkInstallSafety("my-skill", undefined, "https://github.com/owner/open-skills");

    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("checkInstallSafety — repoUrl parameter", () => {
  it("includes repoUrl in API query when provided", async () => {
    const safeResult = { blocked: false, rejected: false };

    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => safeResult,
    });

    await checkInstallSafety("my-skill", undefined, "https://github.com/owner/repo");

    const calledUrl = mocks.fetch.mock.calls[0][0] as string;
    expect(calledUrl).toContain("&repoUrl=https%3A%2F%2Fgithub.com%2Fowner%2Frepo");
  });

  it("does NOT include repoUrl in API query when undefined", async () => {
    const safeResult = { blocked: false, rejected: false };

    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => safeResult,
    });

    await checkInstallSafety("my-skill");

    const calledUrl = mocks.fetch.mock.calls[0][0] as string;
    expect(calledUrl).not.toContain("repoUrl");
  });

  it("URL-encodes special characters in repoUrl", async () => {
    const safeResult = { blocked: false, rejected: false };

    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => safeResult,
    });

    await checkInstallSafety("my-skill", undefined, "https://github.com/owner/repo with spaces");

    const calledUrl = mocks.fetch.mock.calls[0][0] as string;
    expect(calledUrl).toContain("&repoUrl=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%20with%20spaces");
  });

  it("ignores rejection from a different repo (name-only collision)", async () => {
    const mismatchResult = {
      blocked: false,
      rejected: true,
      rejection: {
        skillName: "skills",
        state: "REJECTED",
        reason: "Below auto-approve threshold",
        score: 50,
        rejectedAt: "2026-01-01T00:00:00.000Z",
        repoUrl: "https://github.com/XCelerationApp/XCeleration",
      },
    };

    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => mismatchResult,
    });

    const result = await checkInstallSafety(
      "skills",
      undefined,
      "https://github.com/anton-abyzov/vskill",
    );

    expect(result.rejected).toBe(false);
    expect(result.rejection).toBeUndefined();
  });

  it("keeps rejection when repoUrl matches", async () => {
    const matchResult = {
      blocked: false,
      rejected: true,
      rejection: {
        skillName: "skills",
        state: "REJECTED",
        reason: "Actual security issue",
        score: 30,
        rejectedAt: "2026-01-01T00:00:00.000Z",
        repoUrl: "https://github.com/anton-abyzov/vskill",
      },
    };

    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => matchResult,
    });

    const result = await checkInstallSafety(
      "skills",
      undefined,
      "https://github.com/anton-abyzov/vskill",
    );

    expect(result.rejected).toBe(true);
    expect(result.rejection?.repoUrl).toBe("https://github.com/anton-abyzov/vskill");
  });

  it("keeps rejection when no client repoUrl provided (cannot verify)", async () => {
    const rejResult = {
      blocked: false,
      rejected: true,
      rejection: {
        skillName: "skills",
        state: "REJECTED",
        reason: "Some issue",
        score: 50,
        rejectedAt: "2026-01-01T00:00:00.000Z",
        repoUrl: "https://github.com/other/repo",
      },
    };

    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => rejResult,
    });

    // No repoUrl passed — cannot verify, so keep the rejection
    const result = await checkInstallSafety("skills");

    expect(result.rejected).toBe(true);
  });
});
