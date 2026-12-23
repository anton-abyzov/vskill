---
name: changelog-frontmatter-validator
description: Checks that changelog entries have the required front matter fields (version, date, type) before a release.
---

# changelog-frontmatter-validator

Use this skill when the user is preparing release notes and asks whether the changelog entries are complete.

## What to check

Each entry in `changelog/*.json` needs `version` (semver), `date` (YYYY-MM-DD) and `type` (one of added, changed, fixed, removed).

## Optional script

If the user wants an automated check, they may run:

```bash
node scripts/validate.mjs changelog/1.4.0.json
```

Ask the user before running it. The script only reads the files named on the command line, prints the problems it finds and exits with code 1 if there are any. It uses no network and changes no files.
