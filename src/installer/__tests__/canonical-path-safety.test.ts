import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, linkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getInstallableAgents } from "../../agents/agents-registry.js";
import { installCopy, installSymlink } from "../canonical.js";
import { installSkillToMultipleAgents } from "../multi-install.js";
import { UnsafePathError } from "../safe-segment.js";
let root: string;
const name = "private-team-skill-123456789012";
const content = "---\nname: helpful\ndescription: Helpful skill\n---\nNew skill bytes.\n";
const agents = getInstallableAgents().filter((agent) => ["codex", "claude-code"].includes(agent.id));
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "vskill-path-safety-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });
for (const [mode, install] of [["copy", installCopy], ["symlink", installSymlink]] as const) {
  describe(`canonical ${mode} containment`, () => {
    it("never deletes a stale file through a child directory symlink", () => {
      const dir = join(root, ".agents/skills", name);
      const outside = join(root, "outside");
      mkdirSync(dir, { recursive: true }); mkdirSync(outside);
      writeFileSync(join(outside, "old.sh"), "outside sentinel");
      symlinkSync(outside, join(dir, "scripts"), "dir");
      install(name, content, agents, { global: false, projectRoot: root }, {}, { anyPath: true, previousFiles: ["SKILL.md", "scripts/old.sh"] });
      expect(readFileSync(join(outside, "old.sh"), "utf8")).toBe("outside sentinel");
      expect(existsSync(join(dir, "scripts"))).toBe(false);
    });
    it("replaces a symlinked SKILL.md without writing through it", () => {
      const dir = join(root, ".agents/skills", name);
      const outside = join(root, "outside.md");
      mkdirSync(dir, { recursive: true }); writeFileSync(outside, "outside sentinel");
      symlinkSync(outside, join(dir, "SKILL.md"));
      install(name, content, agents, { global: false, projectRoot: root });
      expect(readFileSync(outside, "utf8")).toBe("outside sentinel");
      expect(lstatSync(join(dir, "SKILL.md")).isSymbolicLink()).toBe(false);
      expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toContain("New skill bytes");
    });
    it("detaches a symlinked canonical skill root without mutating its target", () => {
      const dir = join(root, ".agents/skills", name);
      const outside = join(root, "outside");
      mkdirSync(dirname(dir), { recursive: true }); mkdirSync(outside);
      writeFileSync(join(outside, "SKILL.md"), "outside sentinel");
      symlinkSync(outside, dir, "dir");
      install(name, content, agents, { global: false, projectRoot: root });
      expect(readFileSync(join(outside, "SKILL.md"), "utf8")).toBe("outside sentinel");
      expect(lstatSync(dir).isSymbolicLink()).toBe(false);
      expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toContain("New skill bytes");
    });
    it.each([".agents", ".agents/skills"])("rejects a symlinked shared parent %s before writing outside", (parent) => {
      const outside = join(root, "outside");
      const path = join(root, parent);
      mkdirSync(outside); mkdirSync(dirname(path), { recursive: true });
      writeFileSync(join(outside, "sentinel"), "outside sentinel");
      symlinkSync(outside, path, "dir");
      expect(() => install(name, content, agents, { global: false, projectRoot: root })).toThrow("unsafe parent directory");
      expect(readFileSync(join(outside, "sentinel"), "utf8")).toBe("outside sentinel");
      expect(existsSync(join(outside, name))).toBe(false);
      expect(existsSync(join(outside, "skills"))).toBe(false);
    });
    it("replaces a hard-linked SKILL.md without overwriting its other link", () => {
      const dir = join(root, ".agents/skills", name);
      const outside = join(root, "outside.md");
      mkdirSync(dir, { recursive: true }); writeFileSync(outside, "outside sentinel");
      linkSync(outside, join(dir, "SKILL.md"));
      install(name, content, agents, { global: false, projectRoot: root });
      expect(readFileSync(outside, "utf8")).toBe("outside sentinel");
      expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toContain("New skill bytes");
    });
    it("replaces bundle entry and ancestor links without touching outside files", () => {
      const dir = join(root, ".agents/skills", name);
      const outside = join(root, "outside");
      mkdirSync(dir, { recursive: true }); mkdirSync(outside);
      writeFileSync(join(outside, "entry"), "outside sentinel");
      symlinkSync(outside, join(dir, "scripts"), "dir");
      symlinkSync(join(outside, "entry"), join(dir, "NOTICE.md"));
      install(name, content, agents, { global: false, projectRoot: root }, { "scripts/new.sh": "new script", "NOTICE.md": "new notice" }, { anyPath: true });
      expect(readFileSync(join(outside, "entry"), "utf8")).toBe("outside sentinel");
      expect(existsSync(join(outside, "new.sh"))).toBe(false);
      expect(lstatSync(join(dir, "scripts")).isSymbolicLink()).toBe(false);
      expect(lstatSync(join(dir, "NOTICE.md")).isSymbolicLink()).toBe(false);
    });
  });
}
it("keeps normal Claude symlink updates linked to the canonical skill", () => {
  installSymlink(name, content, agents, { global: false, projectRoot: root }, { "scripts/old.sh": "old" }, { anyPath: true });
  installSymlink(name, content + "Updated.\n", agents, { global: false, projectRoot: root }, {}, { anyPath: true, previousFiles: ["SKILL.md", "scripts/old.sh"] });
  const canonical = join(root, ".agents/skills", name);
  const claude = join(root, ".claude/skills", name);
  expect(lstatSync(claude).isSymbolicLink()).toBe(true);
  expect(realpathSync(claude)).toBe(realpathSync(canonical));
  expect(readFileSync(join(claude, "SKILL.md"), "utf8")).toContain("Updated.");
  expect(existsSync(join(canonical, "scripts/old.sh"))).toBe(false);
});
it("a Claude-only copy cannot write through its SKILL.md symlink", () => {
  const dir = join(root, ".claude/skills", name);
  const outside = join(root, "outside.md");
  mkdirSync(dir, { recursive: true }); writeFileSync(outside, "outside sentinel");
  symlinkSync(outside, join(dir, "SKILL.md"));
  installSymlink(name, content, agents.filter((agent) => agent.id === "claude-code"), { global: false, projectRoot: root });
  expect(readFileSync(outside, "utf8")).toBe("outside sentinel");
  expect(lstatSync(join(dir, "SKILL.md")).isSymbolicLink()).toBe(false);
});

// Linked folders between a skills folder and a namespaced skill (`ns/name`).
describe("namespaced skills never write or delete through a linked folder", () => {
  let base: string;
  let project: string;
  let outside: string;
  const opts = () => ({ global: false, projectRoot: project });
  /** Every entry under `dir`: type, link target or bytes. */
  function snapshot(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (d: string) => {
      for (const entry of readdirSync(d)) {
        const p = join(d, entry);
        const st = lstatSync(p);
        if (st.isSymbolicLink()) out[p] = `link:${readlinkSync(p)}`;
        else if (st.isDirectory()) { out[p] = "dir"; walk(p); }
        else out[p] = `file:${readFileSync(p, "utf8")}`;
      }
    };
    walk(dir);
    return out;
  }
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "vskill-ns-safety-"));
    project = join(base, "project");
    outside = join(base, "outside");
    mkdirSync(project);
    mkdirSync(join(outside, "kit"), { recursive: true });
    writeFileSync(join(outside, "kit", "SKILL.md"), "outside sentinel");
    writeFileSync(join(outside, "sentinel"), "outside sentinel");
  });
  afterEach(() => { rmSync(base, { recursive: true, force: true }); });

  for (const [mode, install] of [["copy", installCopy], ["symlink", installSymlink]] as const) {
    it.each([".agents/skills/sw", ".claude/skills/sw"])(`${mode}: refuses a linked namespace folder %s and changes nothing outside`, (linked) => {
      mkdirSync(join(project, dirname(linked)), { recursive: true });
      symlinkSync(outside, join(project, linked), "dir");
      const before = snapshot(outside);
      expect(() => install("sw/kit", content, agents, opts(), { "references/a.md": "a" }, { anyPath: true })).toThrow(UnsafePathError);
      expect(snapshot(outside)).toEqual(before);
      // Checked before anything was written: no half install either.
      expect(existsSync(join(project, ".agents/skills/sw/kit"))).toBe(false);
      expect(existsSync(join(project, ".claude/skills/sw/kit"))).toBe(false);
    });
  }

  it("symlink: a first namespaced install creates real namespace folders and links the skill", () => {
    installSymlink("sw/kit", content, agents, opts());
    const claudeNs = join(project, ".claude/skills/sw");
    expect(lstatSync(claudeNs).isDirectory()).toBe(true);
    expect(lstatSync(claudeNs).isSymbolicLink()).toBe(false);
    expect(lstatSync(join(claudeNs, "kit")).isSymbolicLink()).toBe(true);
    expect(realpathSync(join(claudeNs, "kit"))).toBe(realpathSync(join(project, ".agents/skills/sw/kit")));
    expect(readFileSync(join(claudeNs, "kit", "SKILL.md"), "utf8")).toContain("New skill bytes");
  });

  it("symlink: a skill named like the namespace blocks the namespaced install without losing either", () => {
    installSymlink("sw", content, agents, opts());
    const claudeLink = join(project, ".claude/skills/sw");
    expect(lstatSync(claudeLink).isSymbolicLink()).toBe(true);
    const before = snapshot(project);
    expect(() => installSymlink("sw/kit", content, agents, opts())).toThrow(/installed skill named "sw"/);
    expect(snapshot(project)).toEqual(before);
    expect(readFileSync(join(project, ".agents/skills/sw/SKILL.md"), "utf8")).toContain("New skill bytes");
  });

  it.each([".windsurf", ".windsurf/rules", ".windsurf/skills", ".windsurf/skills/sw"])("Tier 2: refuses a linked folder at %s and changes nothing outside", async (linked) => {
    mkdirSync(join(project, dirname(linked)), { recursive: true });
    symlinkSync(outside, join(project, linked), "dir");
    const before = snapshot(outside);
    const skill = { name: "sw/kit", description: "d", body: "Body.\n", originalFrontmatter: "name: kit\ndescription: d", files: { "references/a.md": "a" } };
    const result = await installSkillToMultipleAgents({ skill, agentIds: ["windsurf"], scope: "project", projectRoot: project });
    expect(result.agents[0].status).toBe("error");
    expect(result.agents[0].detail).toMatch(/symbolic link/);
    expect(snapshot(outside)).toEqual(before);
  });

  it("Tier 2: writes a namespaced skill into real folders", async () => {
    const skill = { name: "sw/kit", description: "d", body: "Body.\n", originalFrontmatter: "name: kit\ndescription: d", files: { "references/a.md": "a" } };
    const result = await installSkillToMultipleAgents({ skill, agentIds: ["windsurf"], scope: "project", projectRoot: project });
    expect(result.agents[0].status).toBe("installed");
    expect(readFileSync(join(project, ".windsurf/skills/sw/kit/references/a.md"), "utf8")).toBe("a");
  });
});
