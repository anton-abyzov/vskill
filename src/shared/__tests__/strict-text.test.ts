// 1996: fetched SKILL.md, command and agent files decode like bundled files.
import { describe, expect, it } from "vitest";
import { decodeStrictUtf8, NotTextError, responseText } from "../strict-text.js";
import { notInertByType } from "../../scanner/inert.js";
import { readLockfile } from "../../lockfile/lockfile.js";
import { mergedSkills } from "../../lockfile/scope.js";
import { withAgents } from "../../lockfile/entry-agents.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const bytes = (...b: number[]) => new Uint8Array(b);
const md = new TextEncoder().encode("# Title\n");

describe("responseText", () => {
  it("returns valid UTF-8 text byte for byte, a leading BOM kept", async () => {
    const body = new Uint8Array([0xef, 0xbb, 0xbf, ...md]);
    expect(await responseText(new Response(body))).toBe("﻿# Title\n");
  });
  it.each([
    ["an overlong sequence", bytes(0xc0, 0xaf)],
    ["an encoded surrogate", bytes(0xed, 0xa0, 0x80)],
    ["a Latin-1 byte", bytes(0x63, 0x61, 0x66, 0xe9)],
    ["a NUL byte", bytes(0x41, 0x00, 0x42)],
  ])("refuses %s", async (_label, body) => {
    await expect(responseText(new Response(body))).rejects.toBeInstanceOf(NotTextError);
    expect(decodeStrictUtf8(body)).toBeNull();
  });
  it("keeps a second BOM, so the inert check sees it", async () => {
    const body = new Uint8Array([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, ...md]);
    const text = await responseText(new Response(body));
    expect(text.startsWith("﻿﻿")).toBe(true);
    expect(notInertByType("SKILL.md", text)).not.toBeNull();
  });
});

describe("lock maps", () => {
  it("an inherited key such as toString reads as absent", () => {
    const dir = mkdtempSync(join(tmpdir(), "vskill-1996-lock-"));
    try {
      writeFileSync(join(dir, "vskill.lock"), JSON.stringify({ version: 1, agents: [], skills: { kit: { version: "1.0.0", tier: "VERIFIED", sha: "x", source: "github:o/r", installedAt: "t" } } }));
      const lock = readLockfile(dir)!;
      expect(lock.skills.toString).toBeUndefined();
      expect(lock.skills.kit).toBeDefined();
      expect(withAgents({ version: "1.0.0" } as never, ["codex"], lock.skills.toString)).toEqual({ version: "1.0.0", agents: ["codex"] });
      const merged = mergedSkills([{ lock, names: ["toString", "kit"] } as never]);
      expect(merged.toString).toBeUndefined();
      expect(merged.kit).toBeDefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
