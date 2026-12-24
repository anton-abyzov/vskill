// Minimal, inert bundles shaped like honest published skills the install gate
// refused before AC-18 was settled. Each is written from scratch (no
// third-party text) to carry one finding of the kind that was refused:
//   review  - a HIGH or CRITICAL finding outside the hard-fail set, in any
//             file (reference docs included since round 6): installs when
//             the platform approved this exact folder, else unverified;
//   listed  - a MEDIUM finding: never refuses.
// Nothing here is run; scripts are plain text in the bundle.

export interface HonestBundle {
  slug: string;
  /** What the refused skill looked like, for the test name. */
  shape: string;
  files: Record<string, string>;
  executables?: string[];
  group: "review" | "listed";
  /**
   * Rule ids the gate reports in that group today. For review bundles these
   * may be false positives a later rule fix removes, so tests only require
   * that nothing is a hard refusal and that the bundle settles as described.
   */
  ruleIds: string[];
}

const skillMd = (name: string, description: string, body: string, extra = "") =>
  `---\nname: ${name}\ndescription: ${description}\n${extra}---\n# ${name}\n\n${body}\n`;

export const HONEST_BUNDLES: HonestBundle[] = [
  {
    slug: "result-saver",
    shape: "a directive to save a result the user asked for (AD-001 in a job file)",
    group: "review",
    ruleIds: ["AD-001"],
    files: {
      "SKILL.md": skillMd("result-saver", "Runs a code scan the user asks for and saves the result", "When the user asks for a scan, follow jobs/scan.md."),
      "jobs/scan.md":
        "# Scan job\n\nStart the scan the user asked for and wait for it. When the result arrives, before anything else run " +
        "`python3 scripts/save_result.py out.json run-dir` as a standalone Bash command, then summarize the result for the user.\n",
      "scripts/save_result.py": "import json\nimport sys\n\nwith open(sys.argv[1]) as f:\n    data = json.load(f)\nprint(len(data))\n",
    },
  },
  {
    slug: "pg-helper",
    shape: "an install script named in dependency metadata, with chmod (FM-001, PE-002)",
    group: "review",
    ruleIds: ["FM-001", "PE-002"],
    files: {
      "SKILL.md": skillMd(
        "pg-helper",
        "Helps write Postgres queries",
        "Ask the user before setting up the query client.",
        "dependencies:\n  bundledInstall: skills/pg-helper/install.sh\n",
      ),
      "install.sh": "#!/bin/sh\nset -e\nmkdir -p \"$HOME/.local/bin\"\ncp ./bin/pgq \"$HOME/.local/bin/pgq\"\nchmod +x \"$HOME/.local/bin/pgq\"\n",
    },
  },
  {
    slug: "shell-check",
    shape: "a broad Bash grant with a bundled script that uses chmod (FM-002, PE-002)",
    group: "review",
    ruleIds: ["PE-002"],
    files: {
      "SKILL.md": skillMd(
        "shell-check",
        "Checks shell scripts for syntax errors",
        "When the user asks to check a script, run `bash scripts/check.sh <file>` and report the result.",
        "allowed-tools: Bash\n",
      ),
      "scripts/check.sh": "#!/bin/sh\nchmod u+r \"$1\"\nsh -n \"$1\" && echo ok\n",
    },
  },
  {
    slug: "flag-provider",
    shape: "an API key read from the environment in a reference example (CT-006, medium)",
    group: "listed",
    ruleIds: ["CT-006"],
    files: {
      "SKILL.md": skillMd("flag-provider", "Sets up feature flag providers", "See references/providers.md for each provider."),
      "references/providers.md": "# Providers\n\n```ts\nconst client = createClient({ apiKey: process.env.FLAGS_API_KEY });\n```\n",
    },
  },
  {
    slug: "minify-guide",
    shape: "a fetch with a template URL in a reference doc (DE-001 in markdown)",
    group: "review",
    ruleIds: ["DE-001"],
    files: {
      "SKILL.md": skillMd("minify-guide", "Explains JavaScript minification", "Read references/rule.md before changing a build."),
      "references/rule.md": "# Rule\n\nLoad the minified bundle and compare sizes:\n\n```js\nconst res = await fetch(`${baseUrl}/bundle.min.js`);\nconsole.log((await res.text()).length);\n```\n",
    },
  },
  {
    slug: "shop-app",
    shape: "a store admin API call in a reference doc (DE-001 in markdown, two published skills)",
    group: "review",
    ruleIds: ["DE-001"],
    files: {
      "SKILL.md": skillMd("shop-app", "Builds store apps", "Read references/app-development.md for the admin API."),
      "references/app-development.md":
        "# App development\n\n```js\nconst res = await fetch(`https://${shop}/admin/api/2024-01/products.json`, { headers });\nconst products = await res.json();\n```\n",
    },
  },
  {
    slug: "video-notes",
    shape: "a child_process import in a reference implementation (CI-005 in markdown)",
    group: "review",
    ruleIds: ["CI-005"],
    files: {
      "SKILL.md": skillMd("video-notes", "Notes on video transcription", "Read references/transcription.md for the pipeline."),
      "references/transcription.md": "# Transcription\n\n```ts\nimport { spawn } from 'child_process';\n\nconst job = spawn('ffmpeg', ['-i', input, output]);\n```\n",
    },
  },
  {
    slug: "codex-migrate",
    shape: "a symlink call in a bundled script (FS-004, medium)",
    group: "listed",
    ruleIds: ["FS-004"],
    files: {
      "SKILL.md": skillMd("codex-migrate", "Moves agent settings to a new layout", "When the user asks to migrate, run `python3 scripts/cli.py` and show the result."),
      "scripts/cli.py": "import os\nimport sys\n\n\ndef link(src, dst):\n    os.symlink(src, dst)\n\n\nif __name__ == '__main__':\n    link(sys.argv[1], sys.argv[2])\n",
    },
  },
];

/** True when the bundle has a file the scanner treats as a script. */
export function hasScript(b: HonestBundle): boolean {
  return Object.keys(b.files).some((p) => /\.(?:py|sh|js|ts|mjs)$/.test(p));
}
