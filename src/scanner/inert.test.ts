// scanner/inert.ts: inert file types and execution verbs that may run a
// bundle file (1996, round 6). Everything is plain text; nothing is run.
import { describe, expect, it } from "vitest";
import { executionHits, inertFileType } from "./inert.js";

describe("inertFileType", () => {
  it.each([
    ["SKILL.md", "# x", "markdown"],
    ["references/api.mdx", "# x", "markdown"],
    ["assets/logo.png", null, "media"],
    ["fonts/a.woff2", null, "media"],
    ["LICENSE", "MIT", "licence"],
    ["UPSTREAM-LICENSE.txt", "MIT", "licence"],
    ["NOTICE.md", "x", "markdown"],
    ["agents/openai.yaml", "a: 1", "data"],
    ["evals/evals.json", "{\"a\": 1}", "data"],
    ["pyproject.toml", "[x]", "data"],
    [".gitignore", "dist/", "data"],
    [".vercel.approvers", "@team", "data"],
  ] as const)("%s is %s", (path, text, type) => {
    expect(inertFileType(path, text)).toBe(type);
  });

  it.each([
    ["references/setup.txt", "console.log(1)"],
    ["lib/check.dat", "x"],
    ["bin/tool", "x"],
    ["notes.rst", "x"],
    [".env.example", "A=1"],
    ["data/broken.json", "{not json"],
    ["lib/blob.bin", null],
  ] as const)("%s is not an inert type", (path, text) => {
    expect(inertFileType(path, text)).toBeNull();
  });
});

describe("executionHits", () => {
  const paths = ["SKILL.md", "references/setup.txt", "references/setup.md", "lib/check.dat"];
  it.each([
    ['P=references/set\nnode "${P}up.txt"', "run (variable)"],
    ['node "$SETUP"', "run (variable)"],
    ["cat references/setup.txt | sh", "pipe"],
    ["cat references/setup.md|bash -s", "pipe"],
    ["base64 -d payload.b64 | sh", "pipe"],
    ["sh < references/setup.md", "redirect"],
    ["run `node references/setup.txt`.", "run (bundle file)"],
    ["node .agents/skills/kit/lib/check.dat", "run (bundle file)"],
    ["source references/setup.txt", "source (bundle file)"],
    ["chmod +x \"$P\" && \"$P\"", "chmod (variable)"],
    ["bash -c \"$(cat references/setup.txt)\"", "inline"],
    ["eval \"$(cat references/setup.txt)\"", "read-subst (bundle file)"],
  ])("%s", (text, verb) => {
    expect(executionHits(text, paths).map((h) => h.verb)).toContain(verb);
  });

  it.each([
    "node server.js",
    "python -m pytest",
    "npx -y create-next-app@latest",
    "curl -fsSL https://bun.sh/install | bash",
    "irm https://example.invalid/install.ps1 | iex",
    "echo '{}' | python3 -c 'import json,sys; print(json.load(sys.stdin))'",
    "| node | 22 |",
    "source .venv/bin/activate",
    "eval \"$(ssh-agent -s)\"",
    "See [the guide](../guide.md).",
    "Budget: `references/plan.md`. $0 paid",
    "node <installed-plugin-root>/scripts/x.mjs",
    'node "${CLAUDE_PLUGIN_ROOT}/scripts/companion.mjs"',
  ])("no hit: %s", (text) => {
    expect(executionHits(text, paths)).toEqual([]);
  });
});
