// ---------------------------------------------------------------------------
// 1996: one run can refuse several skills or plugins. The exit code keeps
// the worst outcome: 1 (a refusal or error) over 3 (unverified only) over 0.
// A later unverified refusal never hides an earlier hard refusal.
// ---------------------------------------------------------------------------

import { UNVERIFIED_EXIT_CODE } from "../lib/platform-security.js";
import { unsafeSegment, UnsafePathError } from "../installer/safe-segment.js";
import { NotTextError } from "../shared/strict-text.js";
import { GitHubReadError } from "../lib/github-read.js";
import { red } from "../utils/output.js";

const rank = (code: number): number => (code === 0 ? 0 : code === UNVERIFIED_EXIT_CODE ? 1 : 2);

/** Set process.exitCode to `code` unless it already holds a worse outcome. */
export function raiseExitCode(code: number): void {
  const current = typeof process.exitCode === "number" ? process.exitCode : Number(process.exitCode ?? 0) || 0;
  if (rank(code) > rank(current)) process.exitCode = code;
}

/** The exit code an error stands for: its own (an InstallRefusal) or 1. */
export function exitCodeOf(err: unknown): number {
  const code = (err as { exitCode?: unknown } | null)?.exitCode;
  return typeof code === "number" && code > 0 ? code : 1;
}

/** An install refused on purpose (unsafe path, not text, GitHub unreadable, InstallRefusal): its message is the whole report. */
export function isRefusal(err: unknown): err is Error {
  return err instanceof UnsafePathError || err instanceof NotTextError || err instanceof GitHubReadError || (err as Error | null)?.name === "InstallRefusal";
}

/**
 * 1996: a skill folder name from a remote listing becomes a folder on disk
 * and a lockfile key. When it is not one safe path segment, print a refusal,
 * raise the exit code to 1 and return true.
 */
export function refuseUnsafeName(name: string, path?: string): boolean {
  const why = unsafeSegment(name);
  if (!why) return false;
  console.error(red(`  Refusing skill folder ${JSON.stringify(name).slice(0, 80)}${path ? ` (${path})` : ""}: it ${why}.`));
  raiseExitCode(1);
  return true;
}
