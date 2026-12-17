#!/usr/bin/env node
// Decide one hill-climb round: accept (exit 0), same (exit 1) or worse (exit 2).
// Usage: node compare.mjs --spec hillclimb.json --baseline baseline.json --candidate candidate.json
// A baseline or candidate file holds one flat scorecard object, or an array of them from repeated runs.

import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function samples(cards, metric, label) {
  const list = Array.isArray(cards) ? cards : [cards];
  if (list.length === 0) throw new Error(`${label}: no scorecards`);
  return list.map((card, i) => {
    const v = card?.[metric];
    if (typeof v !== "number" || !Number.isFinite(v))
      throw new Error(`${label}: metric "${metric}" is missing or not a number in scorecard ${i + 1}`);
    return v;
  });
}

const DIRECTIONS = new Set(["lower", "higher"]);

function fraction(value, name) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    throw new Error(`${name} must be a number of 0 or more`);
  return value;
}

function checkMetric(m, name) {
  if (!m || typeof m !== "object") throw new Error(`${name} must be an object`);
  if (typeof m.metric !== "string" || m.metric === "") throw new Error(`${name}.metric must be a non-empty string`);
  if (!DIRECTIONS.has(m.direction)) throw new Error(`${name}.direction must be "lower" or "higher"`);
}

export function compare(spec, baseline, candidate) {
  checkMetric(spec?.goal, "goal");
  const guardrails = spec.guardrails ?? [];
  if (!Array.isArray(guardrails)) throw new Error("guardrails must be an array");
  guardrails.forEach((g, i) => checkMetric(g, `guardrails[${i}]`));

  // Everything is decided on absolute values, so a baseline of 0 needs no special case.
  const measure = (m, kind) => {
    const b = samples(baseline, m.metric, "baseline");
    const c = samples(candidate, m.metric, "candidate");
    const base = median(b);
    const cand = median(c);
    const delta = m.direction === "lower" ? base - cand : cand - base; // positive is better
    return {
      kind,
      metric: m.metric,
      direction: m.direction,
      baseline: base,
      candidate: cand,
      delta,
      gain: base === 0 ? null : delta / Math.abs(base),
      noise: Math.max(...b) - Math.min(...b), // the baseline's full spread; 0 with a single run
      // Float slack, so 0.08 to 0.10 counts as exactly 0.02 and not 0.020000000000000004.
      eps: 1e-9 * Math.max(1, Math.abs(base), Math.abs(cand)),
    };
  };

  // True when a move is past the row's threshold by more than float slack.
  const over = (row, move) => move > row.threshold + row.eps;
  const rows = [];
  const goal = measure(spec.goal, "goal");
  const minGain = fraction(spec.goal.minGain ?? 0, "goal.minGain");
  goal.threshold = Math.max(minGain * Math.abs(goal.baseline), goal.noise);
  goal.status = over(goal, goal.delta) ? "better" : over(goal, -goal.delta) ? "worse" : "same";
  rows.push(goal);

  for (const [i, g] of guardrails.entries()) {
    const row = measure(g, "guardrail");
    // A stated tolerance is exact, also when it is 0. Only a guardrail with none falls back to the noise.
    const stated = g.tolerance != null || g.absTolerance != null;
    row.threshold = stated
      ? fraction(g.tolerance ?? 0, `guardrails[${i}].tolerance`) * Math.abs(row.baseline) +
        fraction(g.absTolerance ?? 0, `guardrails[${i}].absTolerance`)
      : row.noise;
    row.status = over(row, -row.delta) ? "worse" : "ok";
    rows.push(row);
  }

  for (const row of rows) delete row.eps;
  const broken = rows.filter((r) => r.status === "worse").map((r) => r.metric);
  const verdict = broken.length ? "worse" : goal.status === "better" ? "accept" : "same";
  return { verdict, broken, rows };
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    if (i < 0 || !argv[i + 1]) throw new Error(`--${name} <file> is required`);
    return JSON.parse(readFileSync(argv[i + 1], "utf8"));
  };
  const result = compare(arg("spec"), arg("baseline"), arg("candidate"));
  console.log(JSON.stringify(result, null, 2));
  return result.verdict === "accept" ? 0 : result.verdict === "same" ? 1 : 2;
}

// An installed skill is often a symlink: compare real paths, or a linked run would do nothing and exit 0.
const isMain = (() => {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (isMain) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`compare: ${error.message}`);
    process.exit(3);
  }
}
