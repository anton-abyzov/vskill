#!/usr/bin/env node
// Decide one hill-climb round: accept (exit 0), same (exit 1) or worse (exit 2).
// Usage: node compare.mjs --spec hillclimb.json --baseline baseline.json --candidate candidate.json
// A baseline or candidate file holds one flat scorecard object, or an array of them from repeated runs.

import { readFileSync } from "node:fs";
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

// Relative change in the "better" direction: positive is better, negative is worse.
function gain(base, cand, direction) {
  if (direction !== "lower" && direction !== "higher")
    throw new Error(`direction must be "lower" or "higher", got "${direction}"`);
  const delta = direction === "lower" ? base - cand : cand - base;
  if (base === 0) return delta === 0 ? 0 : Math.sign(delta) * Infinity;
  return delta / Math.abs(base);
}

function fraction(value, name) {
  const v = value ?? 0;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new Error(`${name} must be a number of 0 or more`);
  return v;
}

export function compare(spec, baseline, candidate) {
  if (!spec?.goal?.metric) throw new Error("spec.goal.metric is required");
  const rows = [];
  const measure = (m, kind) => {
    const b = samples(baseline, m.metric, "baseline");
    const c = samples(candidate, m.metric, "candidate");
    const base = median(b);
    const cand = median(c);
    // Noise floor: half the baseline's spread, relative to its median. Zero with a single run.
    const noise = base === 0 ? 0 : (Math.max(...b) - Math.min(...b)) / 2 / Math.abs(base);
    return { kind, metric: m.metric, direction: m.direction, baseline: base, candidate: cand, gain: gain(base, cand, m.direction), noise };
  };

  const goal = measure(spec.goal, "goal");
  const need = Math.max(fraction(spec.goal.minGain, "goal.minGain"), goal.noise);
  goal.status = goal.gain > need ? "better" : goal.gain < -need ? "worse" : "same";
  goal.threshold = need;
  rows.push(goal);

  for (const g of spec.guardrails ?? []) {
    const row = measure(g, "guardrail");
    const allow = Math.max(fraction(g.tolerance, `guardrail ${g.metric} tolerance`), row.noise);
    row.status = row.gain < -allow ? "worse" : "ok";
    row.threshold = allow;
    rows.push(row);
  }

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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`compare: ${error.message}`);
    process.exit(3);
  }
}
