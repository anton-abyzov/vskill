// 1996 (AC-05, AC-18): the hard-fail rule set is the only set of local
// findings that refuses an install outright. It mirrors the platform's
// judge-guard.ts HARD_FAIL_RULE_IDS; platform-parity.test.ts compares the
// source text when a platform checkout is present, and this file pins the ids
// so a change shows up in CI without one.
import { describe, expect, it } from "vitest";
import { HARD_FAIL_RULE_IDS, hardFailIds, isHardFailFinding } from "./judge-guard.js";

describe("HARD_FAIL_RULE_IDS", () => {
  it("is exactly the loader and indicator code rules and the hard bundle shapes", () => {
    expect([...HARD_FAIL_RULE_IDS].sort()).toEqual([
      "BND-001", "BND-003", "BND-004", "BND-005",
      "IOC-001", "IOC-002", "IOC-003", "IOC-004", "IOC-005",
      "LC-001", "LC-002", "LC-003", "LC-004", "LC-005", "LC-006", "LC-007", "LC-008",
    ]);
  });

  it("holds code rules only at critical and bundle shapes at any severity above info", () => {
    expect(isHardFailFinding({ patternId: "LC-001", severity: "critical", match: "" })).toBe(true);
    expect(isHardFailFinding({ patternId: "LC-001", severity: "high", match: "" })).toBe(false);
    expect(isHardFailFinding({ patternId: "IOC-005", severity: "high", match: "" })).toBe(false);
    expect(isHardFailFinding({ patternId: "BND-001", severity: "high", match: "" })).toBe(true);
    expect(isHardFailFinding({ patternId: "BND-004", severity: "info", match: "" })).toBe(false);
  });

  it("never includes the agent-directive, front matter or legacy regex families", () => {
    for (const id of ["AD-001", "AD-002", "FM-001", "FM-002", "BND-002", "DCI-015", "DE-001", "CI-005", "PE-002", "CT-006", "FS-004"]) {
      expect(isHardFailFinding({ patternId: id, severity: "critical", match: "" })).toBe(false);
    }
  });

  it("lists the sorted hard-fail ids of a finding set", () => {
    expect(
      hardFailIds([
        { patternId: "LC-002", severity: "critical", match: "" },
        { patternId: "DE-001", severity: "high", match: "" },
        { patternId: "BND-001", severity: "critical", match: "" },
        { patternId: "LC-002", severity: "critical", match: "" },
      ]),
    ).toEqual(["BND-001", "LC-002"]);
  });
});
