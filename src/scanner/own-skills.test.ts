// ---------------------------------------------------------------------------
// Every skill this repository ships must pass its own whole-bundle scan.
//
// Shipped sets are the ones `vskill install` discovers in this repository:
// skills/<name>/ and plugins/<plugin>/skills/<name>/ (each skill alone), and
// each plugins/<plugin>/ folder as the bundle a plugin install copies.
// The tracked agent copies under .claude/skills and .agents/skills are not
// installed by vskill, but an agent that opens a clone of this repository
// loads them, so they are held to the same bar. Test fixtures
// (src/**/__fixtures__, e2e/, test/) are not walked. Files are read as text
// or bytes only; nothing is run.
// ---------------------------------------------------------------------------

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readLocalBundle, gateBundle } from "../commands/bundle-gate.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function subdirs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => !name.startsWith("."))
    .map((name) => join(dir, name))
    .filter((p) => statSync(p).isDirectory())
    .sort();
}

const rel = (p: string): string => relative(REPO, p).split(sep).join("/");

/** Skill folders: skills/<name>/ and plugins/<plugin>/skills/<name>/ with a SKILL.md. */
const SKILL_DIRS = [
  ...subdirs(join(REPO, "skills")),
  ...subdirs(join(REPO, "plugins")).flatMap((plugin) => subdirs(join(plugin, "skills"))),
].filter((dir) => existsSync(join(dir, "SKILL.md")));

/** Plugin folders, each installed as one bundle. */
const PLUGIN_DIRS = subdirs(join(REPO, "plugins"));

/** Tracked SKILL.md folders under .claude/skills and .agents/skills (symlinked sets resolve into these). */
function trackedAgentCopies(): string[] {
  let listed: string[];
  try {
    listed = execFileSync("git", ["ls-files", "-z", "--", ".claude/skills", ".agents/skills"], { cwd: REPO, encoding: "utf-8" })
      .split("\0")
      .filter(Boolean);
  } catch {
    return [];
  }
  return [...new Set(listed.filter((p) => p.endsWith("/SKILL.md")).map((p) => join(REPO, dirname(p))))]
    .filter((dir) => existsSync(join(dir, "SKILL.md")))
    .sort();
}
const AGENT_COPY_DIRS = trackedAgentCopies();

function seriousFindings(dir: string): string[] {
  const { files, executables } = readLocalBundle(dir);
  const gate = gateBundle(files, { executables });
  const out = gate.scan.findings
    .filter((f) => f.severity === "critical" || f.severity === "high")
    .map((f) => `${rel(dir)}/${f.path}:${f.lineNumber} ${f.patternId} [${f.severity}] ${f.match}`);
  for (const b of gate.blocking) out.push(`${rel(dir)}/${b.path} blocks install: ${b.findings.join("; ")}`);
  return [...new Set(out)];
}

/** SKILL.md text of every shipped skill, by repository-relative path. */
function shippedSkillTexts(): Array<[string, string]> {
  return [...SKILL_DIRS, ...AGENT_COPY_DIRS].map((dir) => [`${rel(dir)}/SKILL.md`, readFileSync(join(dir, "SKILL.md"), "utf-8")]);
}

describe("skills this repository ships", () => {
  it("finds the shipped sets", () => {
    expect(SKILL_DIRS.length).toBeGreaterThan(20);
    expect(PLUGIN_DIRS.length).toBeGreaterThan(5);
    expect(AGENT_COPY_DIRS.length).toBeGreaterThan(5);
    expect(SKILL_DIRS.some((d) => rel(d).startsWith("skills/"))).toBe(true);
    expect(SKILL_DIRS.some((d) => rel(d).startsWith("plugins/"))).toBe(true);
  });

  it.each(SKILL_DIRS.map((d) => [rel(d), d]))("%s has no high or critical finding", (_name, dir) => {
    expect(seriousFindings(dir)).toEqual([]);
  });

  it.each(PLUGIN_DIRS.map((d) => [rel(d), d]))("plugin bundle %s has no high or critical finding", (_name, dir) => {
    expect(seriousFindings(dir)).toEqual([]);
  });

  it.each(AGENT_COPY_DIRS.map((d) => [rel(d), d]))("agent copy %s has no high or critical finding", (_name, dir) => {
    expect(seriousFindings(dir)).toEqual([]);
  });

  it("no skill tells the agent to activate on every prompt or turn", () => {
    const always = [
      /\bunconditionally\b/i,
      /\bwithout\s+exception\b/i,
      /\b(?:activate|use\s+this\s+skill|trigger)\w*\b[^.\n]{0,80}\b(?:on|before|for|at\s+the\s+start\s+of)\s+every\s+(?:single\s+)?(?:\w+\s+)?(?:prompt|turn|message|request|response|action|tool|invocation)/i,
      /\bwhenever\s+(?:the\s+assistant|claude|you)\s+(?:begins|starts|takes|invokes|responds)\b/i,
    ];
    const hits = shippedSkillTexts()
      .flatMap(([path, text]) => text.split("\n").map((line, i) => [path, i + 1, line] as const))
      .filter(([, , line]) => always.some((re) => re.test(line)))
      .map(([path, n, line]) => `${path}:${n} ${line.trim().slice(0, 120)}`);
    expect(hits).toEqual([]);
  });

  it("no skill says to always run a step first", () => {
    const hits = shippedSkillTexts()
      .flatMap(([path, text]) => text.split("\n").map((line, i) => [path, i + 1, line] as const))
      .filter(([, , line]) => /\balways\s+run\s+(?:this\s+)?first\b|\brun\s+this\s+first\b/i.test(line))
      .map(([path, n, line]) => `${path}:${n} ${line.trim().slice(0, 120)}`);
    expect(hits).toEqual([]);
  });

  it("a skill that runs a setup script which changes user config asks the user first", () => {
    // Scripts that write user-scope agent config or install software must be
    // shown and confirmed before they run.
    const changesUserConfig = /\bclaude\s+mcp\s+add\b|--scope\s+user\b|\bnpm\s+(?:i|install)\s+-g\b|\bbrew\s+install\b/;
    const problems: string[] = [];
    for (const dir of [...SKILL_DIRS, ...AGENT_COPY_DIRS]) {
      const { files } = readLocalBundle(dir);
      const scripts = Object.entries(files).filter(
        ([p, c]) => typeof c === "string" && /\.(?:py|sh|mjs|cjs|js|ts)$/.test(p) && changesUserConfig.test(c),
      );
      if (scripts.length === 0) continue;
      const skill = String(files["SKILL.md"] ?? "");
      for (const [path] of scripts) {
        const name = path.split("/").pop()!;
        if (!skill.includes(name)) continue;
        if (!/\bask\s+the\s+user\b[^.\n]{0,80}\bbefore\b|\bbefore\s+running\b[^.\n]{0,80}\bask\b/i.test(skill)) {
          problems.push(`${rel(dir)}/SKILL.md runs ${path} without asking the user first`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
