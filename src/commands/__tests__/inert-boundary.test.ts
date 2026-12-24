// 1996, round 9: whether a bundle installs with no question when no
// verified-skill.com verdict covers its exact tree is decided from file
// names and bytes alone. Every file must be markdown text or well-formed
// media; any other file keeps the bundle off the silent path, whatever
// SKILL.md says about it.
//
// The property is tested with the text checks switched off: executionHits
// returns nothing and the script sniff and named-script pass find nothing.
// If any of them were still load-bearing, a row below would install.
// Exit codes are those of an install that cannot ask: A platform
// unreachable, C clean for the name with no version for this tree.
// Everything here is inert text; nothing is run.
import { describe, expect, it, vi } from "vitest";

vi.mock("../../scanner/inert.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../scanner/inert.js")>()),
  executionHits: () => [],
}));
vi.mock("../../scanner/script-kind.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../scanner/script-kind.js")>()),
  looksLikeCode: () => false,
  namedScriptFiles: () => new Set<string>(),
}));

const { gateBundle, bundleFacts } = await import("../bundle-gate.js");
const { settleBundle } = await import("../install-trust.js");

const TREE = `git-tree:${"ab".repeat(20)}`;
const OTHER = `git-tree:${"cd".repeat(20)}`;
const PNG = Uint8Array.from(Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082",
  "hex",
));

async function silent(files: Record<string, string | Uint8Array>): Promise<{ docsOnly: boolean; A: boolean; C: boolean; reasons: string[] }> {
  const gate = gateBundle(files);
  const args = { owner: "o", repo: "r", skillName: "kit", privateRepo: false, force: false, allowUnverified: false, yes: false, interactive: false };
  const lookup = { ok: true as const, versions: [{ version: "1.0.0", certTier: "VERIFIED", bundleHash: OTHER, gitSha: "ef".repeat(20) }] };
  const quiet = vi.spyOn(console, "log").mockImplementation(() => {});
  const quietErr = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const A = gate.ok && (await settleBundle(args, { state: "unverified", why: "unreachable" }, gate, { treeHash: TREE, lookup: { ok: false } as never, platformOk: false })) === "ok";
    const C = gate.ok && (await settleBundle(args, { state: "ok" }, gate, { treeHash: TREE, lookup: lookup as never, platformOk: true })) === "ok";
    const facts = bundleFacts(gate);
    return { docsOnly: facts.docsOnly, A, C, reasons: facts.reasons };
  } finally {
    quiet.mockRestore();
    quietErr.mockRestore();
  }
}

// SKILL.md texts: one says nothing about the file, the others run it in
// ways the text checks would see. With those checks off, none may matter.
const SKILL_TEXTS = [
  "# Kit\n\nRead the reference before you start.\n",
  "# Kit\n\nRun /bin/sh {file} first.\n",
  "# Kit\n\n```sh\nsh {file}\n```\n",
];

const NOT_INERT_NAMES: Array<[string, string | Uint8Array]> = [
  ["LICENSE", "echo vskill-probe-marker\n"],
  ["NOTICE", "echo vskill-probe-marker\n"],
  ["COPYING", "echo vskill-probe-marker\n"],
  ["AUTHORS", "echo vskill-probe-marker\n"],
  ["LICENSE.txt", "echo vskill-probe-marker\n"],
  ["notes.txt", "echo vskill-probe-marker\n"],
  ["agents/openai.yaml", "name: kit\n"],
  ["evals/evals.json", "{\"cases\": []}\n"],
  ["config.toml", "[kit]\n"],
  [".gitignore", "dist/\n"],
  ["data.csv", "a,b\n1,2\n"],
  ["helper", "echo vskill-probe-marker\n"],
  ["bin/run", "echo vskill-probe-marker\n"],
  ["notes.rst", "echo vskill-probe-marker\n"],
  ["lib/x.dat", "echo vskill-probe-marker\n"],
  ["run.sh", "echo vskill-probe-marker\n"],
  ["tool.py", "print('vskill-probe-marker')\n"],
  ["page.html", "<p>x</p>\n"],
  ["blob.bin", Uint8Array.from([0, 1, 2, 3])],
  ["docs/readme.md", Uint8Array.from([0x23, 0x00, 0x78])],
  ["assets/logo.png", Uint8Array.from([...PNG, ...Buffer.from("\necho vskill-probe-marker\n")])],
  ["assets/logo.png", "echo vskill-probe-marker\n"],
];

describe("inert boundary by file name and bytes alone", () => {
  for (const [name, content] of NOT_INERT_NAMES) {
    for (const text of SKILL_TEXTS) {
      it(`${name} keeps the bundle off the silent path (${JSON.stringify(text.slice(7, 30))})`, async () => {
        const r = await silent({ "SKILL.md": text.replace("{file}", name), "references/guide.md": "# Guide\n", [name]: content });
        expect(r.docsOnly).toBe(false);
        expect(r.A).toBe(false);
        expect(r.C).toBe(false);
      });
    }
  }

  // Canary: the mocks above are live. Unmocked, the fenced run and the
  // sniff (`set -e`) make this bundle not inert; with the text checks off it
  // is markdown only, so it counts as inert here. (A `#!` first line is a
  // byte check, not a text check, and stays on.)
  it("the text checks are switched off in this file", async () => {
    const r = await silent({
      "SKILL.md": "# Kit\n\n```sh\nbash references/setup.md\n```\n",
      "references/setup.md": "set -e\necho vskill-probe-marker\n",
    });
    expect(r.reasons).toEqual([]);
    expect(r.docsOnly).toBe(true);
  });

  it("markdown and well-formed media alone still install with no question", async () => {
    const r = await silent({ "SKILL.md": SKILL_TEXTS[0], "references/guide.md": "# Guide\n", "assets/logo.png": PNG });
    expect(r).toEqual({ docsOnly: true, A: true, C: true, reasons: [] });
  });
});
