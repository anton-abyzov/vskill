# vskill

Source of the `vskill` npm CLI and the Skill Studio desktop app (Tauri, `src-tauri/`). Both ship from `main`.

- `.npmrc` disables install scripts: run `npm ci`, then `npm run setup` (rebuilds esbuild).
- Build with `npm run build`; it regenerates `agents.json` first, so never edit that file by hand.
- Tests: `npx vitest run <files>` for what you touched. `npm test` runs the whole suite.
- Before pushing: `npm run security:scan` (see `SECURITY.md`) and, after changing a skill, `npm run lint:skills-spec`.
- Never run a bare `npm publish`: with install scripts off it skips the build and uploads a package with no `dist/`. Publishing goes through the release scripts.
- Releases: `bash scripts/release/release-npm.sh` for the CLI (tag `v<X.Y.Z>`, after the version bump PR merges) and `bash scripts/release/release-desktop.sh` for the desktop app (tag `desktop-v<X.Y.Z>`, no bump PR). Both tag the head of `main` on GitHub, never the local checkout. Steps and flags: `RELEASING.md`.
- Browser tests (`npm run test:e2e`) run headless; save evidence to files outside the repository.
