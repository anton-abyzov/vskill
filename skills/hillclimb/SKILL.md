---
name: hillclimb
description: "Improve anything you can measure, one verified change at a time: CI and build time, test flakiness, bundle size, latency, cost, a prompt, a skill or an agent. Sets a goal metric, guardrails and a noise floor, takes a baseline, then loops: diagnose, predict, change one thing, measure, keep only what beats the noise without breaking a guardrail. Works in any host and model (Claude Code, Codex, Copilot, Gemini, Cursor, OpenCode) with plain shell and files, needs no API key, and ships a zero-dependency comparator. Pairs with whatever eval you have: a test suite, a benchmark, `vskill eval`, or an eval builder your host already ships. Use when asked to hill-climb, optimize, speed up, tune, make something cheaper or less flaky, run an improvement loop, or check whether a change really helped."
version: 1.0.0
license: MIT
repository: anton-abyzov/vskill
metadata:
  tags: hillclimb, eval, optimization, benchmark, ci, performance, prompt-tuning, measurement, cross-model, improvement-loop
---

# hillclimb: improve what you can measure

A change that was not measured is a guess. This skill turns "make it better" into a loop that keeps only changes that beat the noise, and stops when the gains do.

It has no host-specific steps. Every step is a shell command or a file edit, so it reads the same in Claude Code, Codex, Copilot, Gemini, Cursor and OpenCode.

## Before the first round

Write these five things down in `hillclimb.json` (next to your results, not in memory). If one is missing, you are not ready to change anything.

1. **Goal metric.** One number and its direction: seconds to green, failures per 100 runs, kB shipped, pass rate. Not two numbers.
2. **Guardrails.** Metrics that must not get worse while the goal improves: test count, pass rate, coverage of required checks, cost, quality score. A goal with no guardrail gets gamed.
3. **The eval.** One command that prints a scorecard as flat JSON (`{"p50Seconds": 832, "failureRate": 0.08}`). The same input must give the same scorecard.
4. **Noise floor.** Run the eval at least 3 times on the unchanged baseline. A gain smaller than the spread between those runs (highest minus lowest) is not a gain.
5. **Off limits.** What may not change: required checks, public behaviour, the eval itself, the held-out cases.

```json
{
  "goal": { "metric": "p50Seconds", "direction": "lower", "minGain": 0.05 },
  "guardrails": [
    { "metric": "failureRate", "direction": "lower", "absTolerance": 0.02 },
    { "metric": "testsRun", "direction": "higher", "tolerance": 0 }
  ]
}
```

`minGain` and `tolerance` are relative to the baseline (0.05 is 5%). `absTolerance` is in the metric's own unit; use it for rates and for anything whose baseline can be 0. They say how much worse a guardrail may get before the change is refused. A stated tolerance is exact: `"tolerance": 0` refuses any drop. A guardrail with neither falls back to the baseline's spread.

## Pick the eval, cheapest first

| The metric is | Use | Model needed |
|---|---|---|
| Time, size, count, rate, cost | A script over logs, an API or a benchmark | None |
| Right or wrong against known answers | Your test suite, or exact and rule-based checks | None |
| A skill's behaviour | `vskill eval run <plugin>/<skill>` with `evals/evals.json` | A judge, through a subscription CLI |
| A prompt or an app that calls a model | An eval set with graded cases; if your host ships an eval builder, start from it | A judge, see below |
| Open-ended quality | A rubric graded by a fixed judge, plus spot checks by a person | A judge |

Prefer a deterministic eval. It is free, repeatable and cannot be flattered. Use a model judge only for what code cannot grade.

## The loop

One round, in this order:

1. **Diagnose from data.** Read the scorecard and the raw records behind the worst part. Name where the metric is lost (the slowest step, the failing case) with numbers. Do not propose a fix before this.
2. **Predict.** Write the change and the expected size of the gain before you make it ("split job X in 3, expect 429 s to about 230 s"). A prediction you cannot write means you do not understand the cause yet.
3. **Change one thing.** One cause, one change. Bundle two and you cannot tell which helped.
4. **Measure** with the same eval, same inputs, same sample size as the baseline.
5. **Decide** with the comparator:

   ```bash
   node compare.mjs --spec hillclimb.json --baseline baseline.json --candidate candidate.json
   ```

   - `accept` (exit 0): the goal moved past `minGain` and the noise floor, and no guardrail is worse. Keep it. The candidate becomes the new baseline.
   - `same` (exit 1): inside the noise. Revert it. "No gain" is a valid result, and code kept "because it might help" is how systems rot.
   - `worse` (exit 2): the goal or a guardrail got worse. Revert it.
6. **Record** one line per round in `rounds.jsonl`: change, prediction, both scorecards, verdict. Rejected rounds stay in the log so nobody retries them.

Stop when two rounds in a row are `same`, when the goal is met, or when the next idea needs to weaken a guardrail. Then report the baseline, the final scorecard and the rounds table.

`compare.mjs` is in this skill's folder. Baseline and candidate may each be one scorecard or an array of scorecards from repeated runs; with arrays it uses the median and takes the noise floor from the baseline's spread. The goal must move by more than both `minGain` and that spread. It prints every row with its `delta`, `threshold` and `status`, and exits 3 on bad input.

## Rules that keep it honest

- **Never edit the eval and the system in the same round.** If the eval is wrong, fix it, take a new baseline, then continue.
- **Never drop, skip or loosen a check to move the number.** Removing a check is its own decision with its own reason, not an optimization.
- **No retries to hide a flake.** Passing on the second try turns an intermittent bug green. Fix the cause or record it.
- **Hold out cases.** For prompts, skills and agents, tune on one set and confirm on a set you never looked at. A gain that vanishes on the held-out set was overfitting.
- **Same conditions.** Same machine class, same inputs, same sample size. A baseline from last week on other hardware is not a baseline.
- **Read-only measurement.** Collecting data must not change the system: do not re-run or cancel someone else's job to get a sample.
- **A human-visible claim needs the scorecard.** Say "p50 832 s to 610 s over 30 runs", not "faster".

## Models and cost

A deterministic eval needs no model, so any agent can run the loop and nothing is billed. When a judge model is needed:

- **Keep the judge fixed** for the whole climb. A new judge means a new baseline.
- **Use a different model family for the judge than for the author** when you can, so one model's taste does not grade itself.
- **Run it on a subscription, not a metered key, unless the owner approved spend.** `vskill eval` picks the provider from `VSKILL_EVAL_PROVIDER`: `claude-cli` (the default), `codex-cli` and `gemini-cli` run the signed-in CLI and need no API key; `ollama` and `lm-studio` run local models; `anthropic`, `openai` and `openrouter` bill per token. Check how each CLI bills on your account before a long run, and state the provider in the report.
- **Choosing models.** The strongest model you have proposes and diagnoses; a cheaper fixed model can judge in bulk. On Claude that is Opus by default (Fable for the hardest causes) with Sonnet or Haiku as the judge; other families split the same way. Measure cost per accepted round, not per call.
- **Budget first.** Estimate calls per round times rounds before starting, and stop at the budget.

## Worked example: CI time

Goal: median seconds from push to all required checks green, lower. Guardrails: failure rate, number of required checks that ran, release time.

1. Eval: a script that downloads two weeks of run records from the CI API and prints the scorecard. Baseline: 832 s median, spread of 36 s.
2. Diagnose: the slowest job spends 176 of 440 s deleting unused toolchains while 85 GB is free.
3. Predict: guard the cleanup behind a free-space check, expect about 176 s less on that job and no change to the checks that run.
4. Change, open the pull request, read its own runs, merge.
5. Collect at least 30 runs, failed ones included, so the failure rate is measured and not filtered out. Compare. `accept` only if the median time to green moved by more than the spread, the failure rate did not rise and every required check still ran.

The same shape fits a prompt (goal: pass rate on the tuning set; guardrails: held-out pass rate, tokens per answer), a bundle (goal: kB; guardrails: tests, Lighthouse score) or a flaky suite (goal: failures per 100 runs; guardrails: test count, runtime).

## Report

Lead with the numbers: baseline, final, rounds accepted and rejected. Then one line per round with its prediction and verdict, what was left on the table, and the exact command that reproduces the scorecard.
