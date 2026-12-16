import { afterEach, describe, expect, it, vi } from "vitest";
import { experiment, localExperiment } from "../../eval/experiment.js";
import { computeVerdict } from "../../eval/verdict.js";
import { registerImproveRoutes } from "../improve-routes.js";
import type { Router, RouteHandler } from "../router.js";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";

const skill = "---\nname: classify\ndescription: Classify the benchmark\n---\nReturn the verdict.";
const development = [
  { prompt: "strong", expected: computeVerdict(.85, 4.5, 3) },
  { prompt: "medium", expected: computeVerdict(.70, 3.5, 3) },
  { prompt: "weak", expected: computeVerdict(.50, 2.5, 3, .6) },
];
const holdout = [
  { prompt: "hidden gain", expected: computeVerdict(.33, 5, 0) },
  { prompt: "hidden loss", expected: computeVerdict(.3, 2, 3, .5) },
];
const input = { action: "run", skill, development, holdout, reviewed: true } as const;
const answers = new Map([...development, ...holdout].map(x => [x.prompt, x.expected]));
const oracle = (prompt: string) => answers.get(prompt)!;

afterEach(() => vi.unstubAllGlobals());

describe("frozen exact experiment", () => {
  it("drafts without seeing holdouts or starting a run", async () => {
    const generate = vi.fn(async () => JSON.stringify(development));
    expect(await experiment({ ...input, action: "draft" }, generate)).toEqual({ draft: development });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(generate.mock.calls)).not.toContain("hidden");
  });

  it.each([
    { reviewed: false }, { development: [] }, { holdout: [holdout[0], { ...holdout[1], prompt: " STRONG " }] },
    { development: [{ prompt: "hi", expected: " " }, development[1]] },
    { development: [{ ...development[0], type: "script" }, development[1]] },
    { holdout: holdout.map(x => ({ ...x, expected: "always" })) },
    { skill: "bad" }, { skill: skill.replace("name:", "allowed-tools: Bash\nname:") },
  ])("stops invalid input before generation %#", async patch => {
    const generate = vi.fn();
    await expect(experiment({ ...input, ...patch }, generate)).rejects.toThrow();
    expect(generate).not.toHaveBeenCalled();
  });

  it("rejects score stuffing and a net gain that loses a passing case", async () => {
    const result = await experiment(input, async (system, prompt) => {
      if (system.startsWith("Propose")) return "Be concise.";
      return (system === skill) === (prompt === "strong") ? oracle(prompt) : oracle(prompt) + " or MARGINAL";
    });
    expect(result).toEqual({ baseline: [3, 0, 0], attempts: [[0, 3, 3]], reason: "No stable gain without regressions" });
  });

  it("freezes the input, uses the incumbent, and compares both versions on holdouts only at the end", async () => {
    const copy = structuredClone(input);
    const calls: string[] = [];
    const result = await experiment(copy, async (system, prompt) => {
      copy.development[0].expected = "tampered";
      calls.push(prompt);
      if (system.startsWith("Propose")) {
        expect(prompt).not.toMatch(/hidden|DEGRADING|EMERGING/);
        return prompt.includes("First.") ? "Second." : "First.";
      }
      if (prompt.startsWith("hidden")) return oracle(prompt);
      if (prompt === "strong" || system.includes("Second.") || system.includes("First.") && prompt === "medium") return oracle(prompt);
      return "?";
    });
    expect(result).toMatchObject({ baseline: [3, 0, 0], attempts: [[3, 3, 0], [3, 3, 3]],
      candidate: skill + "\n\nFirst.\n\nSecond.", validation: { originalPasses: 2, finalistPasses: 2, cases: 2 } });
    expect(calls).toHaveLength(41);
    expect(calls.findIndex(p => p.startsWith("hidden"))).toBe(29);
    expect(calls.slice(-12).every(p => p.startsWith("hidden"))).toBe(true);
  });

  it("withholds the candidate on unseen regression and gives no feedback to the optimizer", async () => {
    const result = await experiment(input, async (system, prompt) => {
      if (system.startsWith("Propose")) return "Short answers.";
      return system === skill ? prompt.startsWith("hidden") ? oracle(prompt) : "?" :
        prompt === "hidden gain" ? "?" : oracle(prompt);
    });
    expect(result).not.toHaveProperty("candidate");
    expect(result).toMatchObject({ validation: { originalPasses: 2, finalistPasses: 1 } });
    expect(JSON.stringify(result)).not.toContain("hidden");
  });

  it("stops on noise, perfect baselines, truncated responses and provider errors", async () => {
    let n = 0;
    expect(await experiment(input, async (_, p) => n++ ? oracle(p) : "?")).toMatchObject({ reason: "Unstable baseline" });
    expect(await experiment(input, async (_, p) => oracle(p))).toMatchObject({ attempts: [] });
    await expect(experiment(input, async () => { throw new Error("timeout"); })).rejects.toThrow("timeout");
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ details: { format: "gguf" }, model_info: { "general.architecture": "qwen" } }))
      .mockResolvedValueOnce(Response.json({ done: true, done_reason: "length", message: { content: "EFFECTIVE" } }));
    vi.stubGlobal("fetch", fetch);
    await expect(localExperiment({ ...input, model: "local" }, new AbortController().signal)).rejects.toThrow("Incomplete");
    expect(fetch.mock.calls[1][0]).toBe("http://127.0.0.1:11434/api/chat");
    expect(fetch.mock.calls[1][1].redirect).toBe("error");
  });

  it("blocks remote models and malformed proposals", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ remote_host: "elsewhere" })));
    await expect(localExperiment({ ...input, model: "alias" }, new AbortController().signal)).rejects.toThrow("local GGUF");
    await expect(experiment(input, async system => system.startsWith("Propose") ? "---\nname: changed" : "?")).rejects.toThrow("short instruction");
  });

  it("runs the Studio route, refuses overlap and aborts the in-flight model on close", async () => {
    let handler!: RouteHandler;
    registerImproveRoutes({ post(path: string, fn: RouteHandler) {
      if (path === "/api/experiments/exact") handler = fn;
    } } as Router, "/unused");
    const req = () => Readable.from([Buffer.from(JSON.stringify({ ...input, model: "local" }))]) as Parameters<RouteHandler>[0];
    const response = Object.assign(new EventEmitter(), { writeHead: vi.fn(), end: vi.fn() }) as unknown as Parameters<RouteHandler>[1];
    let signal!: AbortSignal;
    vi.stubGlobal("fetch", vi.fn((_, init) => new Promise((_, reject) => {
      signal = init.signal;
      signal.addEventListener("abort", () => reject(new Error("aborted")));
    })));
    const run = handler(req(), response, {});
    await vi.waitFor(() => expect(signal).toBeDefined());
    await handler(req(), response, {});
    expect(response.writeHead).toHaveBeenCalledWith(409, expect.anything());
    response.emit("close");
    await run;
    expect(signal.aborted).toBe(true);
  });
});
