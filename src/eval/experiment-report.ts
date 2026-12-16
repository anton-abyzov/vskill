// Shared with the browser. Only numeric observations and fixed labels belong
// in a downloadable report. The reviewable skill travels separately.
export interface Measurement {
  split: "development" | "holdout";
  round: number;
  cases: number;
  trials: number[];
  completedCalls: number;
  spreadPoints: number | null;
  unstableCases: number;
  comparedWith?: number;
  deltaPoints?: number[];
}

export interface RunReport {
  repeats: number;
  rounds: number;
  callLimit: number;
  calls: number;
  proposed: number;
  usage: { inputTokens: number; outputTokens: number; reportedCalls: number };
  measurements: Measurement[];
  verdict: "original" | "inconclusive" | "review";
  reason: string;
  selectedRound?: number;
}

export function callLimit(dev: number, held: number, trials: number, rounds: number) {
  return ((rounds + 1) * dev + 2 * held) * trials + rounds;
}
