// 1996: a skill name from a remote listing or a SKILL.md becomes folder and
// file names. Every install sink checks it (and every bundle path segment)
// before it creates or removes anything, and keeps writes inside
// <root>/skills/<name>. Everything here writes plain text into a temp dir.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import os from "node:os";
import { installCopy, installSymlink } from "../canonical.js";
import { installSkillForAgent, installSkillToAgents, parseSkillForInstall } from "../multi-install.js";
import { assertSafeBundlePath } from "../bundle-files.js";
import { safeSkillName, skillDirIn, UnsafePathError } from "../safe-segment.js";
import { discoverSkillsDetailed } from "../../discovery/github-tree.js";
import { refuseUnsafeName } from "../../commands/exit-code.js";
import { getAgent, type AgentDefinition } from "../../agents/agents-registry.js";

const UNSAFE = ["..\\..\\x", ".hidden", "__proto__", "../rules", "a\\b", "x:y", "x.", "", "a/b/c"];
const SKILL = (name: string) => `---\nname: ${name}\ndescription: Fixture skill\n---\n# Fixture\n`;

function agents(...ids: string[]): AgentDefinition[] {
  return ids.map((id) => {
    const a = getAgent(id);
    if (!a) throw new Error(`agent ${id} missing`);
    return a;
  });
}

function tree(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      out.push(relative(dir, p).split("\\").join("/"));
      if (statSync(p, { throwIfNoEntry: false })?.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out.sort();
}

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(os.tmpdir(), "vskill-names-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("skill names at the install sinks", () => {
  for (const name of UNSAFE) {
    it(`symlink mode refuses ${JSON.stringify(name)} and creates nothing`, () => {
      expect(() => installSymlink(name, SKILL("kit"), agents("claude-code", "codex"), { global: false, projectRoot: root })).toThrow(UnsafePathError);
      expect(tree(root)).toEqual([]);
    });

    it(`copy mode refuses ${JSON.stringify(name)} and creates nothing`, () => {
      expect(() => installCopy(name, SKILL("kit"), agents("claude-code", "codex"), { global: false, projectRoot: root })).toThrow(UnsafePathError);
      expect(tree(root)).toEqual([]);
    });

    it(`a Tier-2 agent refuses ${JSON.stringify(name)} and writes nothing`, () => {
      const skill = { name, description: "d", body: "# x\n", originalFrontmatter: `name: ${name}` };
      const r = installSkillForAgent(agents("junie")[0], skill, "project", root);
      expect(r.status).toBe("error");
      expect(tree(root)).toEqual([]);
    });
  }

  it("accepts one plain name and one namespace", () => {
    expect(safeSkillName("kit")).toBe("kit");
    expect(safeSkillName("prototype")).toBe("prototype");
    expect(() => safeSkillName("constructor")).toThrow(UnsafePathError);
    expect(safeSkillName("sw/kit")).toBe("sw/kit");
    expect(() => skillDirIn(root, "sw/..")).toThrow(UnsafePathError);
    installSymlink("sw/kit", SKILL("kit"), agents("codex"), { global: false, projectRoot: root });
    expect(tree(root)).toContain(".agents/skills/sw/kit/SKILL.md");
  });
});

describe("frontmatter name never picks the folder", () => {
  for (const copy of [false, true]) {
    it(`${copy ? "copy" : "symlink"} mode installs under the folder name`, () => {
      installSkillToAgents({
        skillName: "kit", rawContent: SKILL("../rules"), agents: agents("claude-code", "codex"),
        scope: "project", projectRoot: root, copy, bundleFiles: { "references/a.md": "# A\n" },
      });
      const files = tree(root);
      expect(files.filter((p) => p.endsWith("SKILL.md")).every((p) => /(^|\/)skills\/kit\/SKILL\.md$/.test(p))).toBe(true);
      expect(files.some((p) => p.includes("rules"))).toBe(false);
    });
  }

  it("a Tier-2 agent keeps bundle files under skills/<folder name>", () => {
    const written = installSkillToAgents({
      skillName: "kit", rawContent: SKILL("../rules"), agents: agents("junie"),
      scope: "project", projectRoot: root, bundleFiles: { "references/a.md": "# A\n" },
    });
    expect(written.length).toBeGreaterThan(0);
    const files = tree(root);
    expect(files.some((p) => p.endsWith("/skills/kit/references/a.md"))).toBe(true);
    expect(files.some((p) => /(^|\/)rules\/references/.test(p))).toBe(false);
    expect(parseSkillForInstall(SKILL("../rules"), "kit").name).toBe("kit");
  });
});

describe("bundle path segments", () => {
  it.each(["a/x:y.md", "a/b./c.md", "a/__proto__/c.md", "a/b\u0001/c.md", "references/skill.md."])("refuses %s", (p) => {
    expect(() => assertSafeBundlePath(p, { anyPath: true })).toThrow();
  });

  it.each([".env.example", "references/.gitignore", "assets/logo.png"])("accepts %s", (p) => {
    expect(assertSafeBundlePath(p, { anyPath: true })).toBe(p);
  });
});

describe("discovery and lockfile keys", () => {
  it("refuses unsafe skill folders from a repository tree and lists them", async () => {
    const body = { tree: [
      { path: "skills/ok/SKILL.md", type: "blob" },
      { path: "skills/..\\..\\x/SKILL.md", type: "blob" },
      { path: "skills/.hidden/SKILL.md", type: "blob" },
      { path: "skills/__proto__/SKILL.md", type: "blob" },
      { path: ".tooling/SKILL.md", type: "blob" },
    ] };
    const fetchImpl = (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
    const r = await discoverSkillsDetailed("o", "r", { ref: "main", descriptions: false, fetchImpl, token: "fixture" });
    // A hidden top-level folder is not a skill: skipped, not refused.
    expect(r.skills.map((s) => s.name)).toEqual(["ok"]);
    expect(r.refused?.map((x) => x.name).sort()).toEqual([".hidden", "..\\..\\x", "__proto__"].sort());
  });

  it("refuseUnsafeName refuses a reserved key and sets exit code 1", () => {
    const prior = process.exitCode;
    const err = console.error;
    console.error = () => {};
    try {
      expect(refuseUnsafeName("kit")).toBe(false);
      expect(refuseUnsafeName("__proto__")).toBe(true);
      expect(process.exitCode).toBe(1);
    } finally {
      console.error = err;
      process.exitCode = prior;
    }
  });
});
