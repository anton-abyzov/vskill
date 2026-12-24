// 1996: a temp project next to an `outside` folder that no command may
// change. Links are created in the test's own temp folder; every file is
// inert text and the network is an in-memory fake.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { vi } from "vitest";
import { createFakeNetwork, type FakeNetworkOptions, type FakeRepo } from "./fake-network.js";

export const OWNER = "example-owner";
export const REPO = "example-skills";
export const HEAD = "6".repeat(40);
export const SKILL_MD = "---\nname: kit\ndescription: Notes.\n---\n\n# kit\n\nRead the notes before answering.\n";
export type Files = Record<string, string | Uint8Array>;

export const AGENTS = [
  { id: "claude-code", displayName: "Claude Code", localSkillsDir: ".claude/skills", globalSkillsDir: "~/.claude/skills" },
  { id: "cursor", displayName: "Cursor", localSkillsDir: ".cursor/skills", globalSkillsDir: "~/.cursor/skills", readsSharedSkills: { project: true, global: true } },
];

export class LinkedProject {
  readonly work = mkdtempSync(join(tmpdir(), "vskill-1996-r14-"));
  readonly project = join(this.work, "project");
  readonly home = join(this.work, "home");
  readonly outside = join(this.work, "outside");
  readonly output: string[] = [];

  constructor() {
    for (const d of [this.project, this.home]) mkdirSync(d);
    this.write(this.outside, { "kit/SKILL.md": SKILL_MD, "kit/keep.txt": "keep\n", "keep.txt": "keep\n", "skills/kit/keep.txt": "keep\n" });
    vi.stubEnv("HOME", this.home);
    vi.spyOn(process, "cwd").mockReturnValue(this.project);
    const capture = (...a: unknown[]) => void this.output.push(a.join(" "));
    for (const m of ["log", "error", "warn"] as const) vi.spyOn(console, m).mockImplementation(capture);
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    process.exitCode = 0;
  }

  dispose(): void {
    process.exitCode = 0;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(this.work, { recursive: true, force: true });
  }

  write(base: string, files: Files): void {
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(dirname(join(base, rel)), { recursive: true });
      writeFileSync(join(base, rel), content);
    }
  }

  /** Link `rel` in the project to `target`. */
  link(rel: string, target: string): void {
    const at = join(this.project, rel);
    mkdirSync(dirname(at), { recursive: true });
    symlinkSync(target, at);
  }

  lock(skills: Record<string, unknown>, dir = this.project): void {
    const entry = { version: "1.0.0", sha: "old", tier: "VERIFIED", installedAt: "2026-01-01T00:00:00.000Z" };
    this.write(dir, {
      "vskill.lock": JSON.stringify({
        version: 1, agents: [], createdAt: entry.installedAt, updatedAt: entry.installedAt,
        skills: Object.fromEntries(Object.entries(skills).map(([k, v]) => [k, { ...entry, ...(v as object) }])),
      }),
    });
  }

  lockedSkills(): Record<string, { files?: string[]; version: string; sha: string }> {
    return JSON.parse(readFileSync(join(this.project, "vskill.lock"), "utf8")).skills;
  }

  /** Run a command; the exit code it ends with. */
  async exitCode(run: () => Promise<unknown>): Promise<number> {
    try {
      await run();
    } catch (err) {
      const m = /^exit:(\d+)/.exec((err as Error).message);
      if (m) return Number(m[1]);
      this.output.push((err as Error).message); // index.ts prints it and exits 1
      return 1;
    }
    return Number(process.exitCode ?? 0);
  }

  network(opts: Partial<FakeNetworkOptions> = {}): void {
    vi.stubGlobal("fetch", createFakeNetwork({ repos: [], registryDown: true, ...opts }).fetch);
  }
}

/** Every entry under `dir` with its content; links are listed, not followed. */
export function snapshot(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((e) => {
      const p = join(e.parentPath ?? (e as unknown as { path: string }).path, e.name);
      const kind = e.isSymbolicLink() ? "link" : e.isDirectory() ? "dir" : readFileSync(p).toString("hex");
      return `${relative(dir, p)} ${kind}`;
    })
    .sort();
}

/** A repo whose marketplace lists `plugins` (name -> folder files), at HEAD. */
export function pluginRepo(plugins: Record<string, Files>): FakeRepo {
  const commit: Files = {};
  for (const [name, files] of Object.entries(plugins)) for (const [f, c] of Object.entries(files)) commit[`plugins/${name}/${f}`] = c;
  return {
    ...skillRepo(commit),
    marketplace: JSON.stringify({ name: "example", plugins: Object.keys(plugins).map((name) => ({ name, source: `./plugins/${name}`, version: "1.0.0" })) }),
  };
}

export function skillRepo(commit: Files): FakeRepo {
  return { owner: OWNER, repo: REPO, defaultBranch: "main", headSha: HEAD, commits: { [HEAD]: commit } };
}
