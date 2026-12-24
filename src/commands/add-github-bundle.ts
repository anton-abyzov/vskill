// ---------------------------------------------------------------------------
// 0894: fetch + scan the complete folder of a GitHub skill for `vskill install`.
//
// SKILL.md and every bundled file go through one whole-bundle Tier 1 scan
// (scanner/bundle-scan.ts) with per-file verdicts, through the shared install
// gate (./bundle-gate.ts). Text is scanned as-is; files that are not valid
// UTF-8 are scanned lossily, so a stray NUL or 0xFF byte cannot hide
// `curl … | bash` from the scan.
//
// Blocking (unless --force): a hard-fail finding (bundle-gate.ts), which
// includes a bundled node_modules folder, an undecodable script, an archive
// that cannot be opened, a native executable no static scan can vouch for,
// and the critical loader and indicator code rules. Other HIGH or CRITICAL
// findings are review findings, settled against the platform's verdict for
// the folder's Git tree (install-trust.ts settleBundle). Agent rules files
// are reported and never installed. Other binaries pass through.
// ---------------------------------------------------------------------------

import {
  assertListedSkillMd,
  bundleTreeHash,
  treeHashGap,
  fetchGitHubSkillBundle,
  SkillBundleError,
  type FetchSkillBundleArgs,
  type GitHubSkillBundle,
} from "../discovery/github-skill-bundle.js";
import { assertBundlePaths } from "../installer/bundle-files.js";
import { dim, yellow } from "../utils/output.js";
import { gateBundle, reportBundleGate, withoutAgentRulesFiles, type BundleGateResult } from "./bundle-gate.js";

export interface BundleScanReport {
  /** Files with hard-fail findings: they block the install without --force. */
  critical: Array<{ path: string; findings: string[] }>;
  /** Files with findings that need a platform verdict for the exact tree. */
  review: Array<{ path: string; findings: string[] }>;
  /** Files with findings that do not block. */
  flagged: string[];
}

const NATIVE_EXTENSIONS = /\.(node|so|dylib|dll|exe)$/i;

/** ELF, Mach-O (thin + fat) or PE/COFF header. */
export function isNativeExecutable(path: string, bytes: Uint8Array): boolean {
  if (NATIVE_EXTENSIONS.test(path)) return true;
  if (bytes.byteLength < 4) return false;
  const [a, b, c, d] = bytes;
  if (a === 0x7f && b === 0x45 && c === 0x4c && d === 0x46) return true; // \x7fELF
  const be = ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(be)) return true;
  if (a === 0x4d && b === 0x5a && bytes.byteLength >= 64) return true; // MZ
  return false;
}

/** Blocking and flagged files of a bundle, from the shared install gate. */
export function scanSkillBundle(
  files: GitHubSkillBundle["files"],
  executables: readonly string[] = [],
): BundleScanReport {
  const gate = gateBundle(files, { executables });
  const blocked = new Set(gate.blocking.map((b) => b.path));
  return {
    critical: gate.blocking,
    review: gate.review,
    flagged: gate.scan.files
      .filter((f) => !blocked.has(f.path) && f.findings.some((x) => x.severity !== "info"))
      .map((f) => f.path),
  };
}

export type PreparedBundle =
  | {
      ok: true;
      /** The bundle to install: agent rules files already removed. */
      bundle: GitHubSkillBundle;
      /** Whole-bundle hash of what was fetched and scanned (SKILL.md included when given). */
      bundleSha: string;
      /**
       * `git-tree:<sha>` of the folder, comparable with the registry's bundle
       * hash; null when the install cannot be tied to one tree (see bundleTreeHash).
       */
      treeHash: string | null;
      /** Why treeHash is null (github-skill-bundle.ts treeHashGap); null when it is set. */
      treeHashGap: string | null;
      gate: BundleGateResult;
    }
  | { ok: false; verdict: "BUNDLE_ERROR" | "FAIL"; message: string };

/**
 * Download the skill folder and scan it together with its SKILL.md. A failed
 * download or listing, a SKILL.md that is empty or not the listed one, an
 * unsafe path, a case collision or a blocking finding comes back as
 * `ok: false`; an over-limit folder comes back degraded with a warning
 * printed, no tree hash and never inert, so it needs --allow-unverified. Agent rules files are dropped from the returned bundle.
 */
export async function prepareGitHubSkillBundle(
  args: FetchSkillBundleArgs & {
    force?: boolean;
    /** The SKILL.md that will be installed; scanned and hashed with the bundle. */
    skillMd?: string;
    /** Name used in messages. */
    label?: string;
  },
): Promise<PreparedBundle> {
  let bundle: GitHubSkillBundle;
  try {
    bundle = await fetchGitHubSkillBundle(args);
    if (args.skillMd !== undefined) assertListedSkillMd(bundle, args.skillMd);
    // 1996: a path the installer would refuse fails here, before any write.
    assertBundlePaths(bundle.files, { anyPath: true });
  } catch (err) {
    const message = err instanceof SkillBundleError
      ? err.message
      : `Could not fetch the skill folder: ${err instanceof Error ? err.message : String(err)}`;
    return { ok: false, verdict: "BUNDLE_ERROR", message };
  }

  if (bundle.degraded) {
    console.log(
      yellow(
        `  WARNING: could not install the complete skill folder (${bundle.degraded}).\n` +
          `  Installed SKILL.md and up to 100 files from its standard folders; the skill may be incomplete.`,
      ),
    );
  }
  const binaries = Object.values(bundle.files).filter((v) => typeof v !== "string").length;
  console.log(
    dim(
      `  Skill folder: ${bundle.fileList.length} file${bundle.fileList.length === 1 ? "" : "s"}` +
        (binaries > 0 ? ` (${binaries} binary)` : "") +
        (bundle.executables.length > 0 ? `, ${bundle.executables.length} executable` : ""),
    ),
  );
  for (const s of bundle.skipped) {
    console.log(yellow(`  Not installed: ${s.path} (${s.reason})`));
  }

  const scanned = args.skillMd !== undefined ? { "SKILL.md": args.skillMd, ...bundle.files } : bundle.files;
  const gate = gateBundle(scanned, { force: args.force, executables: bundle.executables });
  if (bundle.degraded) gate.notInert = [...(gate.notInert ?? []), `files that were not read (${bundle.degraded})`];
  const refusal = reportBundleGate(gate, args.label ?? (args.skillMdPath.replace(/\/?SKILL\.md$/, "") || args.repo));
  if (refusal) return { ok: false, verdict: "FAIL", message: refusal };

  if (gate.agentRulesFiles.length > 0) {
    const dropped = new Set(gate.agentRulesFiles);
    bundle = {
      ...bundle,
      files: withoutAgentRulesFiles(bundle.files),
      executables: bundle.executables.filter((p) => !dropped.has(p)),
      fileList: bundle.fileList.filter((p) => !dropped.has(p)),
    };
  }
  return {
    ok: true, bundle, bundleSha: gate.bundleSha,
    treeHash: bundleTreeHash(bundle, args.skillMd), treeHashGap: treeHashGap(bundle, args.skillMd), gate,
  };
}
