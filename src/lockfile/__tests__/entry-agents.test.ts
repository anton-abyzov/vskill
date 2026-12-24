import { describe, it, expect } from "vitest";
import { agentIds, entryAgents, hasStaleCopy, withAgents } from "../entry-agents.js";
import type { SkillLockEntry } from "../types.js";

const detected = [{ id: "claude-code" }, { id: "codex" }, { id: "gemini-cli" }];

const base = (extra: Partial<SkillLockEntry> = {}): SkillLockEntry => ({
  version: "1.0.0",
  sha: "abc",
  tier: "VERIFIED",
  installedAt: "2026-01-01T00:00:00.000Z",
  source: "github:o/r",
  ...extra,
});

describe("entryAgents", () => {
  it("returns every detected agent for an entry without recorded agents", () => {
    expect(entryAgents(base(), detected)).toEqual(detected);
    expect(entryAgents(undefined, detected)).toEqual(detected);
  });

  it("treats an empty recorded list like an old entry", () => {
    expect(entryAgents(base({ agents: [] }), detected)).toEqual(detected);
  });

  it("narrows to the recorded agents that are detected", () => {
    expect(entryAgents(base({ agents: ["claude-code"] }), detected)).toEqual([{ id: "claude-code" }]);
    expect(entryAgents(base({ agents: ["codex", "cursor"] }), detected)).toEqual([{ id: "codex" }]);
  });

  it("returns nothing when no recorded agent is detected", () => {
    expect(entryAgents(base({ agents: ["cursor"] }), detected)).toEqual([]);
  });

  it("does not return the caller's array", () => {
    const out = entryAgents(base(), detected);
    expect(out).not.toBe(detected);
  });
});

describe("withAgents", () => {
  it("records sorted, unique ids", () => {
    expect(withAgents(base(), ["gemini-cli", "claude-code", "claude-code"]).agents).toEqual([
      "claude-code",
      "gemini-cli",
    ]);
  });

  it("leaves the field unset for an empty list", () => {
    const entry = base();
    const out = withAgents(entry, []);
    expect(out).toBe(entry);
    expect(out).not.toHaveProperty("agents");
  });

  it("merges the agents recorded by the entry it replaces", () => {
    expect(withAgents(base(), ["codex"], base({ agents: ["claude-code"] })).agents).toEqual([
      "claude-code",
      "codex",
    ]);
  });

  it("keeps a replaced legacy entry's meaning: no agents field, so update reaches every agent", () => {
    const out = withAgents(base(), ["codex"], base());
    expect(out).not.toHaveProperty("agents");
    expect(entryAgents(out, detected)).toEqual(detected);
    expect(withAgents(base(), ["codex"], base({ agents: [] }))).not.toHaveProperty("agents");
    expect(withAgents(base({ agents: ["codex"] }), ["codex"], base())).not.toHaveProperty("agents");
  });

  it("records the agents of a first install", () => {
    expect(withAgents(base(), ["codex"], undefined).agents).toEqual(["codex"]);
  });

  it("does not mutate the input entry", () => {
    const entry = base();
    withAgents(entry, ["codex"]);
    expect(entry).not.toHaveProperty("agents");
  });

  it("round-trips through JSON unchanged", () => {
    const entry = withAgents(base(), ["claude-code"]);
    expect(JSON.parse(JSON.stringify(entry))).toEqual(entry);
  });
});

describe("agentIds", () => {
  it("maps agent definitions to ids", () => {
    expect(agentIds(detected)).toEqual(["claude-code", "codex", "gemini-cli"]);
  });
});

describe("copies left behind", () => {
  const next = base({ bundleSha: "new", files: ["SKILL.md"] });
  const old = (extra: Partial<SkillLockEntry> = {}) => base({ bundleSha: "old", files: ["SKILL.md", "old.md"], agents: ["claude-code", "codex"], ...extra });

  it("names the agents and files, and stays VERIFIED only over an approved copy", () => {
    expect(withAgents(next, ["codex"], old())).toMatchObject({ tier: "VERIFIED", stale: { agents: ["claude-code"], files: ["old.md"] } });
    expect(withAgents(next, ["codex"], old({ tier: "UNSCANNED" })).tier).toBe("UNSCANNED");
  });

  it("readers of one shared folder share its copy", () => {
    const known = ["codex", "cursor"].map((id) => ({ id, readsSharedSkills: { project: true } }));
    expect(withAgents(next, ["codex"], old({ agents: ["codex", "cursor"] }), known).stale).toBeUndefined();
  });

  it("the mark stays until that agent is written, also when the version is the same", () => {
    const marked = withAgents(next, ["codex"], old());
    expect(hasStaleCopy(marked, [{ id: "claude-code" }])).toBe(true);
    expect(hasStaleCopy(marked, [{ id: "codex" }])).toBe(false);
    expect(withAgents(next, ["codex"], marked).stale?.agents).toEqual(["claude-code"]);
    expect(withAgents(next, ["claude-code"], marked).stale).toBeUndefined();
  });

  it("an entry that names no agents may have copies anywhere", () => {
    expect(withAgents(next, ["codex"], old({ agents: undefined })).stale?.agents).toEqual(["*"]);
    expect(withAgents(next, ["codex"], old({ agents: undefined }), [{ id: "codex" }]).stale).toBeUndefined();
  });

  it("another chosen branch is another source", () => {
    const branch = old({ sourceRefExplicit: true, sourceBranch: "dev" });
    expect(withAgents(next, ["codex"], branch).agents).toEqual(["codex"]);
  });
});
