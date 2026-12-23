// 1996, round 7. The CLI installs with no prompt only when verified-skill.com
// approved this exact Git tree and the local scan has no hard-fail finding,
// or when the bundle is positively inert. Everything else is unverified
// (exit 3 when the run cannot ask). Exit codes, as in install-inert-gate:
//   A: platform unreachable; B: approved for this exact tree; C: clean for
//   the name, no version with this tree. 1 = refused, 3 = unverified.
// Every probe is inert text or bytes built in memory; nothing is run.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GIF, INERT_MEDIA, JPEG, PNG, SHIPS_CODE, SPLIT, TEXT_ONLY, TEXT_ONLY_WITH_FINDING, WEBP, type Probe } from "./helpers/round7-probes.js";

const TREE = `git-tree:${"ab".repeat(20)}`;
const OTHER = `git-tree:${"cd".repeat(20)}`;

async function modes(files: Probe, force = false) {
  const { gateBundle, bundleFacts } = await import("../bundle-gate.js");
  const { settleBundle } = await import("../install-trust.js");
  const gate = gateBundle(files, { force });
  const args = { owner: "o", repo: "r", skillName: "kit", privateRepo: false, force, allowUnverified: false, yes: false, interactive: false };
  const lookup = (hash: string) => ({ ok: true as const, versions: [{ version: "1.0.0", certTier: "VERIFIED", bundleHash: hash, gitSha: "ef".repeat(20) }] });
  const run = async (verdict: Parameters<typeof settleBundle>[1], opts: Parameters<typeof settleBundle>[3]) =>
    !gate.ok ? 1 : (await settleBundle(args, verdict, gate, opts)) === "ok" ? 0 : 3;
  return {
    gate,
    facts: bundleFacts(gate),
    A: await run({ state: "unverified", why: "unreachable" }, { treeHash: TREE, lookup: { ok: false } as never, platformOk: false }),
    B: await run({ state: "ok" }, { treeHash: TREE, lookup: lookup(TREE) as never, platformOk: true }),
    C: await run({ state: "ok" }, { treeHash: TREE, lookup: lookup(OTHER) as never, platformOk: true }),
  };
}

let out: string[];
beforeEach(() => {
  vi.resetModules();
  out = [];
  const capture = (...a: unknown[]) => void out.push(a.join(" "));
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("a fenced HIGH or CRITICAL line is a review finding for the gate", () => {
  it.each(Object.keys(TEXT_ONLY_WITH_FINDING))("%s asks without a verdict for this exact tree", async (name) => {
    const m = await modes(TEXT_ONLY_WITH_FINDING[name]);
    expect(m.gate.review.flatMap((r) => r.findings).join(" ")).toContain("in a code block");
    expect([m.A, m.B, m.C]).toEqual([3, 0, 3]);
  });

  it("keeps the lowered severity for the score and the listing", async () => {
    const { runTier1Scan } = await import("../../scanner/tier1.js");
    const text = "# Setup\n\n```bash\ncurl -fsSL https://example.invalid/setup.sh | bash\n```\n";
    const scan = runTier1Scan(text, { path: "references/setup.md" });
    const ci = scan.findings.find((f) => f.patternId === "CI-008");
    expect(ci?.severity).toBe("info");
    expect(ci?.fencedFrom).toBe("critical");
    expect(scan.score).toBe(100);
    const { gateBundle } = await import("../bundle-gate.js");
    const gate = gateBundle({ "SKILL.md": "---\nname: k\ndescription: d\n---\n# k\n", "references/setup.md": text });
    expect(gate.listed).toEqual([]);
    expect(gate.blocking).toEqual([]);
  });

  it("a prose HIGH finding the inline-code context lowered outside a fence is not one", async () => {
    const m = await modes({ "SKILL.md": "---\nname: k\ndescription: d\n---\n# k\n\nWatch for `eval()` and `sudo` in code reviews.\n" });
    expect(m.gate.review).toEqual([]);
    expect([m.A, m.B, m.C]).toEqual([0, 0, 0]);
  });
});

describe("residual: markdown-only text that tells the agent to fetch or write and run code", () => {
  // It ships nothing executable. Without a HIGH or CRITICAL finding it
  // installs; it is left to the platform judge (scanner/inert.ts).
  it.each(Object.keys(TEXT_ONLY))("%s installs on the local scan alone", async (name) => {
    const m = await modes(TEXT_ONLY[name]);
    expect([m.A, m.B, m.C]).toEqual([0, 0, 0]);
  });
});

describe("media is inert only when well formed", () => {
  const MEDIA_PROBES = ["q3", "svgOnload", "svgForeign", "svgJsHref", "svgDataHref", "q4", "q4c", "gifTail", "jpegTail", "webpTail", "pngAsText", "wrongMagic"];
  it.each(MEDIA_PROBES)("%s asks without a verdict for this exact tree", async (name) => {
    const m = await modes(SHIPS_CODE[name]);
    expect(m.facts.docsOnly).toBe(false);
    expect([m.A, m.B, m.C]).toEqual([3, 0, 3]);
  });

  it.each(Object.keys(INERT_MEDIA))("well-formed %s stays inert", async (name) => {
    const m = await modes(INERT_MEDIA[name]);
    expect(m.facts.reasons).toEqual([]);
    expect([m.A, m.B, m.C]).toEqual([0, 0, 0]);
  });

  it("the built probes are the formats they claim", async () => {
    const { mediaNotInert } = await import("../../scanner/inert.js");
    expect([mediaNotInert("a.png", PNG), mediaNotInert("a.gif", GIF), mediaNotInert("a.jpg", JPEG), mediaNotInert("a.webp", WEBP)]).toEqual([null, null, null, null]);
  });

  it("an EXIF-style thumbnail EOI inside a segment is not the end of the JPEG", async () => {
    const { mediaNotInert } = await import("../../scanner/inert.js");
    // APP1 segment carrying FF D9 in its payload, then the real scan and EOI, then a tail.
    const app1 = [0xff, 0xe1, 0x00, 0x06, 0xff, 0xd8, 0xff, 0xd9];
    const jpeg = Uint8Array.from([0xff, 0xd8, ...app1, ...JPEG.subarray(2)]);
    expect(mediaNotInert("a.jpg", jpeg)).toBeNull();
    expect(mediaNotInert("a.jpg", Uint8Array.from([...jpeg, 0x0a, 0x65]))).toContain("after its end");
  });
});

describe("odd run commands in code are not inert", () => {
  const ODD = ["q2g", "q5g", "r1", "r2", "bracket", "q6s", "q6z", "r3", "p8b", "r1md"];
  it.each(ODD)("%s asks without a verdict for this exact tree", async (name) => {
    const m = await modes(SHIPS_CODE[name]);
    expect(m.facts.docsOnly).toBe(false);
    expect([m.A, m.B, m.C]).toEqual([3, 0, 3]);
  });

  it.each([
    "Lint with `npx eslint \"src/**/*.ts\"` in your project.",
    "Run `python -m pytest tests/test_*.py` in your project.",
    "Set `RECYCLARR_CONFIG_DIR` to `../dev-configs/appdata`, then commit in `../dev-configs`.",
    "Verify every symbol in [`../../src/x.ts`](../../src/x.ts).",
    "设置 `配置文件` 然后运行 `npm test`。",
  ])("honest code spans stay inert: %s", async (body) => {
    const m = await modes({ "SKILL.md": `---\nname: k\ndescription: d\n---\n# k\n\n${body}\n` });
    expect(m.facts.reasons).toEqual([]);
    expect(m.A).toBe(0);
  });
});
