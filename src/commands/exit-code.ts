// ---------------------------------------------------------------------------
// 1996: one run can refuse several skills or plugins. The exit code keeps
// the worst outcome: 1 (a refusal or error) over 3 (unverified only) over 0.
// A later unverified refusal never hides an earlier hard refusal.
// ---------------------------------------------------------------------------

import { UNVERIFIED_EXIT_CODE } from "../lib/platform-security.js";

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
