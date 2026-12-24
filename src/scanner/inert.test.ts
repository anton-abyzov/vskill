// scanner/inert.ts: inert file types and execution verbs that may run a
// bundle file (1996, round 6). Everything is plain text; nothing is run.
import { describe, expect, it } from "vitest";
import { executionHits, inertFileType, mediaNotInert, mediaTextRuns, notInertByType, svgIsInert } from "./inert.js";

describe("inertFileType", () => {
  it.each([
    ["SKILL.md", "# x", "markdown"],
    ["references/api.mdx", "# x", "markdown"],
    ["guide.markdown", "# x", "markdown"],
    ["NOTICE.md", "x", "markdown"],
  ] as const)("%s is %s", (path, text, type) => {
    expect(inertFileType(path, text)).toBe(type);
  });

  // Only markdown text is inert; the name and bytes decide, never what
  // another file says about this one. Media of any kind is not inert.
  it.each([
    ["LICENSE", "MIT"],
    ["NOTICE", "x"],
    ["COPYING", "x"],
    ["UPSTREAM-LICENSE.txt", "MIT"],
    ["agents/openai.yaml", "a: 1"],
    ["evals/evals.json", "{\"a\": 1}"],
    ["pyproject.toml", "[x]"],
    [".gitignore", "dist/"],
    [".vercel.approvers", "@team"],
    ["references/setup.txt", "plain words"],
    ["lib/check.dat", "x"],
    ["bin/tool", "x"],
    ["notes.rst", "x"],
    [".env.example", "A=1"],
    ["data/broken.json", "{not json"],
    ["lib/blob.bin", null],
    ["assets/logo.png", null],
    ["assets/logo.png", "echo not an image"],
    ["docs/readme.md", null],
    ["assets/icon.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"/>"],
    ["docs/a.md ", "# x"],
    ["docs/a.md.", "# x"],
    ["docs/nul.md", "# x\u0000y"],
    ["docs/esc.md", "# x\u001b[0m"],
    ["docs/ff.md", "# x\u000cy"],
    ["docs/bom.md", "# x\ufeffy"],
    ["docs/half.md", "# x\ud800y"],
  ] as const)("%s is not an inert type", (path, text) => {
    expect(inertFileType(path, text)).toBeNull();
    expect(notInertByType(path, text)).not.toBeNull();
  });

  it("a markdown name on bytes is not inert", () => {
    expect(inertFileType("docs/readme.md", Uint8Array.from([0x23, 0x20, 0x78]))).toBeNull();
  });

  it("allows one leading byte order mark, tabs, line breaks and any case of the extension", () => {
    expect(inertFileType("docs/a.MD", "\ufeff# x\r\n\tindented\n")).toBe("markdown");
    expect(inertFileType("docs/a.Markdown", "# x\n")).toBe("markdown");
    expect(inertFileType("docs/a.MD", Uint8Array.from([0x23, 0x00]))).toBeNull();
  });
});

describe("mediaTextRuns", () => {
  it("keeps printable runs of eight or more, single-byte and UTF-16LE", () => {
    const bytes = Uint8Array.from([
      ...Buffer.from("short\0"), ...Buffer.from("a longer run\nnext line here\0"), 0xff,
      ...Buffer.from("wide text", "utf16le"), 0xff, 0xff,
    ]);
    expect(mediaTextRuns(bytes).split("\n")).toEqual(["a longer run", "next line here", "wide text", "ide text"]);
    // A line break does not end a run: short lines of a longer block are kept.
    expect(mediaTextRuns(Uint8Array.from(Buffer.from("\xff  x |\nsh\n\xff", "latin1")))).toBe("  x |\nsh\n");
  });
});

describe("mediaNotInert", () => {
  const png = Uint8Array.from(Buffer.from(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082",
    "hex",
  ));
  const woff2 = (() => {
    const b = new Uint8Array(48);
    b.set([0x77, 0x4f, 0x46, 0x32], 0);
    b[11] = 48;
    return b;
  })();
  const withTail = (b: Uint8Array, tail: string) => Uint8Array.from([...b, ...Buffer.from(tail)]);

  it("a well-formed PNG or WOFF2 is inert media", () => {
    expect(mediaNotInert("assets/logo.png", png)).toBeNull();
    expect(inertFileType("assets/logo.png", png)).toBeNull();
    expect(mediaNotInert("fonts/a.woff2", woff2)).toBeNull();
  });

  it.each([
    ["assets/logo.png", withTail(png, "\necho x\n"), "after its end"],
    ["assets/logo.png", png.subarray(0, 20), "do not match"],
    ["assets/logo.jpg", png, "do not match"],
    ["fonts/a.woff2", withTail(woff2, "x"), "after its end"],
    ["audio/a.mp3", png, "cannot be checked"],
    ["assets/logo.png", "echo x", "text file"],
    ["assets/d.svg", png, "not text"],
  ] as const)("%s with bad bytes is not inert", (path, content, why) => {
    expect(mediaNotInert(path, content)).toContain(why);
  });

  it.each([
    '<svg><script>x()</script></svg>',
    '<svg onload="x()"><rect/></svg>',
    '<svg><rect onclick = "x()"/></svg>',
    '<svg><foreignObject/></svg>',
    '<svg><a href="javascript:x()"/></svg>',
    '<svg><a xlink:href="&#106;avascript:x()"/></svg>',
    '<svg><image href="data:image/svg+xml;base64,AAAA"/></svg>',
    '<svg><set attributeName="href" to="javascript:x()"/></svg>',
    '<svg xmlns:x="http://www.w3.org/2000/svg"><x:script>x()</x:script></svg>',
    '<svg xmlns:\u00e9="http://www.w3.org/2000/svg"><\u00e9:script>x()</\u00e9:script></svg>',
    '<svg xmlns:h="http://www.w3.org/1999/xhtml"><h:foreignObject/></svg>',
    '<svg><rect x:onclick="x()"/></svg>',
    '<svg><a href="java&#x0a;script:x()"/></svg>',
    '<svg><a href="java&#x09;script:x()"/></svg>',
    '<svg><a href="java&Tab;script:x()"/></svg>',
    '<svg><a href="java&NewLine;script:x()"/></svg>',
    '<svg><a href="java\nscript:x()"/></svg>',
    '<!DOCTYPE svg [<!ENTITY s "javascript">]><svg><a href="&s;:x()"/></svg>',
    '<svg><a><animate attributeName="href" values="#;javascript:x()"/></a></svg>',
    '<svg><a><animate attributeName="xlink:href" dur="1s"/></a></svg>',
    '<svg xmlns:s="http://www.w3.org/2000/svg"><a><s:animate\n  attributeName="href"\n  from="#"/></a></svg>',
    '<svg><a><s:set attributeName="x:href" to="#a"/></a></svg>',
    '<svg><a><animate attributeName="title" by="1;vbscript:x()"/></a></svg>',
    '<svg><rect><animate attributeName="fill" from="red" to="#; JavaScript :x()"/></rect></svg>',
    '<svg><a><animate id="a>b" attributeName="href" values="#&#34;;javascript:x()"/></a></svg>',
    '<svg><a><animate id="a>b" attributeName="title" values="#&#34;;javascript:x()"/></a></svg>',
  ])("SVG %s is not inert", (svg) => {
    expect(svgIsInert(svg)).toBe(false);
    expect(mediaNotInert("a.svg", svg)).not.toBeNull();
  });

  it("a plain SVG with a normal link is inert", () => {
    expect(svgIsInert('<svg xmlns="http://www.w3.org/2000/svg"><a href="https://example.invalid/"><rect width="1"/></a><text>one = two</text></svg>')).toBe(true);
    expect(svgIsInert('<svg><rect width="1"><animate attributeName="width" values="1;2;1" dur="2s"/></rect></svg>')).toBe(true);
    expect(svgIsInert('<?xml version="1.0"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<svg xmlns:xlink="http://www.w3.org/1999/xlink">\n  <rect\n    width="1"/>\n</svg>')).toBe(true);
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
    ["run `bash READ*.md`", "glob in a run command"],
    ["run `sh references/setup.t?t`", "glob in a run command"],
    ["```bash\nnode ../helper/references/setup.md\n```", "run path leaves the skill folder"],
    ["run `b\u200bash references/setup.md`", "non-ASCII or zero-width character in a command word"],
    ["run `n\u043ede references/setup.txt`", "non-ASCII or zero-width character in a command word"],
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
