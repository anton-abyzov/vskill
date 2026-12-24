// 1996: a core skill that init could not sync is named and makes the run exit 1.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LinkedProject, SKILL_MD, snapshot } from "./helpers/linked-project.js";

vi.mock("../../utils/claude-plugin.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  claudePluginInstall: () => {},
  uninstallStalePlugins: () => [],
}));

let p: LinkedProject;
beforeEach(() => {
  vi.resetModules();
  p = new LinkedProject();
});
afterEach(() => p.dispose());

const CORE = ".claude/plugins/cache/specweave/sw/1.0.0/skills";
const init = async () => (await import("../init.js")).initCommand({ agent: ["claude-code"] });

it("exits 0 when every core skill was synced", async () => {
  p.write(p.home, { [`${CORE}/kit/SKILL.md`]: SKILL_MD });
  expect(await p.exitCode(init)).toBe(0);
  expect(snapshot(p.project).some((l) => l.includes("kit/SKILL.md"))).toBe(true);
});

it("names a core skill it could not read, syncs the rest and exits 1", async () => {
  p.write(p.home, { [`${CORE}/kit/SKILL.md`]: SKILL_MD, [`${CORE}/bad/SKILL.md`]: new Uint8Array([0x23, 0xff, 0xfe]) });
  expect(await p.exitCode(init)).toBe(1);
  expect(p.output.join("\n")).toContain("Core skill bad was not synced");
  expect(snapshot(p.project).some((l) => l.includes("kit/SKILL.md"))).toBe(true);
});
