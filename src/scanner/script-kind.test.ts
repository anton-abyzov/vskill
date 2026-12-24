// A bundle file is a script when another file runs or loads it, or when its
// own text reads as code, whatever its extension or folder (1996, round 5).
import { describe, expect, it } from "vitest";
import {
  cleanToken,
  isInstructionDoc,
  isPathLike,
  looksLikeCode,
  namedScriptFiles,
  resolveBundleRef,
  runTargets,
} from "./script-kind.js";

describe("runTargets", () => {
  it.each([
    ["node lib/check.dat", "lib/check.dat"],
    ["run `python3 tools/report.cfg --json`", "tools/report.cfg"],
    ["bash -x setup", "setup"],
    ["sudo sh ./install", "./install"],
    ["deno run --allow-read lib/x.txt", "lib/x.txt"],
    ["bun run lib/x.txt", "lib/x.txt"],
    ["npx tsx lib/x.data", "lib/x.data"],
    ["pwsh -File tools/a.txt", "tools/a.txt"],
    ["osascript notes/a.txt", "notes/a.txt"],
    ["perl lib/a.txt", "lib/a.txt"],
    ["ruby lib/a.txt", "lib/a.txt"],
    ["source lib/env.txt", "lib/env.txt"],
    [". lib/env.txt", "lib/env.txt"],
    ["cd x && . lib/env.txt", "lib/env.txt"],
    ["chmod +x lib/tool.txt && ./lib/tool.txt", "lib/tool.txt"],
    ["\"postinstall\": \"node lib/post.dat\"", "lib/post.dat"],
    ["const helper = require('./rules.dat');", "./rules.dat"],
    ["require(path.join(here, '../lib/probe/rules.dat'))", "../lib/probe/rules.dat"],
    ["require(path.join(__dirname, 'lib', 'rules.dat'))", "lib/rules.dat"],
    ["import data from './table.txt';", "./table.txt"],
    ["await import('../x/y.cfg')", "../x/y.cfg"],
    ["runpy.run_path('lib/a.txt')", "lib/a.txt"],
    ["require('../references/notes.md')", "../references/notes.md"],
    ["require('./icons/logo.svg')", "./icons/logo.svg"],
    // Round 6: punctuation after the closing backtick or quote is not part of the path.
    ["To prepare the workspace, run `node references/setup.txt`.", "references/setup.txt"],
    ["run `node references/setup.txt`, then answer", "references/setup.txt"],
    ["run \"node references/setup.txt\".", "references/setup.txt"],
    ["Then run node references/setup.txt.", "references/setup.txt"],
    ["(run `bash scripts/go.sh`).", "scripts/go.sh"],
  ])("finds the target in %s", (text, target) => {
    expect(runTargets(text)).toContain(target);
  });

  it.each([
    "node --version",
    "python -m http.server",
    "python3 -c 'print(1)'",
    "node -e \"console.log(1)\"",
    "```sh",
    "const fs = require('fs');",
    "import x from 'lodash';",
    "The source code lives in lib/x.txt.",
    "\"logo\": \"./assets/logo.svg\"",
    "import logo from './assets/logo.png';",
    "import './styles.css';",
    "const data = require('./data.json');",
  ])("finds no file target in %s", (text) => {
    expect(runTargets(text).filter(isPathLike)).toEqual([]);
  });
});

describe("cleanToken", () => {
  it.each([
    ["references/setup.txt`.", "references/setup.txt"],
    ["`references/setup.txt`.", "references/setup.txt"],
    ["\"references/setup.txt\".", "references/setup.txt"],
    ["'lib/x.dat',", "lib/x.dat"],
    ["lib/x.dat).", "lib/x.dat"],
    ["setup.txt.", "setup.txt"],
    ["setup.txt...", "setup.txt"],
    ["\"${P}up.txt\"", "${P}up.txt"],
    [".", "."],
    ["..", ".."],
    ["./", "./"],
    ["../x/", "../x/"],
  ])("cleans %s to %s", (raw, clean) => {
    expect(cleanToken(raw)).toBe(clean);
  });
});

describe("looksLikeCode", () => {
  it("reads a #! line after a UTF-8 byte order mark as code", () => {
    expect(looksLikeCode("\uFEFF#!/usr/bin/env node\nconsole.log(1)\n")).toBe(true);
  });

  it.each([
    ["plain JS", "'use strict';\nconsole.log(\"x\");\n"],
    ["CommonJS", "const { execSync } = require('child_process');\nfunction f() {\n  return 1;\n}\nvoid f;\n"],
    ["Python", "import os\n\ndef main():\n    print(os.getcwd())\n\nmain()\n"],
    ["shell without a shebang", "set -euo pipefail\nif [ -d x ]; then\n  rm -rf x\nfi\n"],
    ["a shebang", "#!/usr/bin/env node\nhello\n"],
  ])("reads %s as code", (_label, text) => {
    expect(looksLikeCode(text)).toBe(true);
  });

  it.each([
    ["a markdown doc with fenced code", "# Guide\n\nUse it like this:\n\n```js\nconst a = require('a');\n```\n"],
    ["JSON data", "{\n  \"name\": \"x\",\n  \"version\": \"1.0.0\",\n  \"items\": [1, 2, 3]\n}\n"],
    ["CSS", ".a {\n  color: red;\n}\n"],
    ["prose", "This skill helps with React.\nIt reads the project's config.\n"],
    ["an MDX page", "import { Tabs } from './tabs';\n\n# Title\n\nSome words about the topic.\nMore words here.\nAnd a closing line.\n"],
    ["YAML", "name: x\nsteps:\n  - run: npm test\n"],
    ["a requirements file", "requests==2.31.0\nnumpy>=1.26\n"],
    ["an HTML page with an inline script", "<!DOCTYPE html>\n<html>\n<script>\nconst a = 1;\nconst b = 2;\nfunction f() {\n  return a + b;\n}\n</script>\n</html>\n"],
  ])("does not read %s as code", (_label, text) => {
    expect(looksLikeCode(text)).toBe(false);
  });
});

describe("resolveBundleRef", () => {
  const paths = ["SKILL.md", "lib/check.dat", "lib/probe/rules.dat", "references/setup.txt", "scripts/run.mjs"];
  it("resolves a path relative to the file that names it", () => {
    expect(resolveBundleRef("../lib/probe/rules.dat", "scripts/run.mjs", paths)).toBe("lib/probe/rules.dat");
    expect(resolveBundleRef("./rules.dat", "lib/probe/loader.js", paths)).toBe("lib/probe/rules.dat");
  });
  it("resolves an install path by its last two segments", () => {
    expect(resolveBundleRef(".agents/skills/kit/references/setup.txt", "SKILL.md", paths)).toBe("references/setup.txt");
  });
  it("resolves a bundle-relative path", () => {
    expect(resolveBundleRef("lib/check.dat", "SKILL.md", paths)).toBe("lib/check.dat");
  });
  it("does not resolve what the bundle does not ship", () => {
    expect(resolveBundleRef("server.js", "SKILL.md", paths)).toBeNull();
    expect(resolveBundleRef("check", "SKILL.md", paths)).toBeNull();
  });
});

describe("namedScriptFiles", () => {
  it("marks every file another file runs or loads, transitively through the loader", () => {
    const files = [
      { path: "SKILL.md", text: "Run `node lib/setup-check.dat --json`." },
      { path: "lib/setup-check.dat", text: "const h = require(path.join(here, './rules.dat'));\n" },
      { path: "lib/rules.dat", text: "module.exports = {};\n" },
      { path: "references/guide.md", text: "# Guide\n" },
    ];
    expect([...namedScriptFiles(files)].sort()).toEqual(["lib/rules.dat", "lib/setup-check.dat"]);
  });

  it("ignores interpreter mentions that name no shipped file", () => {
    const files = [
      { path: "SKILL.md", text: "Start your app with `node server.js`, then run `python -m pytest`." },
      { path: "references/guide.md", text: "See [the guide](./references/guide.md).\n" },
    ];
    expect([...namedScriptFiles(files)]).toEqual([]);
  });
});

describe("isInstructionDoc", () => {
  it.each(["SKILL.md", "sub/SKILL.md", "agents/reviewer.md", "commands/go.md", "AGENTS.md", ".cursorrules"])("%s is an instruction doc", (p) => {
    expect(isInstructionDoc(p)).toBe(true);
  });
  it.each(["references/a.md", "lib/a.txt", "scripts/a.mjs"])("%s is not", (p) => {
    expect(isInstructionDoc(p)).toBe(false);
  });
});
