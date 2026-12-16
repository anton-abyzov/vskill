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
    expect(result).toMatchObject({ baseline: [3, 0, 0], attempts: [[0, 3, 3]], reason: "A passing case regressed." });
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
      if (prompt.startsWith("hidden")) return system === skill && prompt === "hidden gain" ? "?" : oracle(prompt);
      if (prompt === "strong" || system.includes("Second.") || system.includes("First.") && prompt === "medium") return oracle(prompt);
      return "?";
    });
    expect(result).toMatchObject({ baseline: [3, 0, 0], attempts: [[3, 3, 0], [3, 3, 3]],
      candidate: skill + "\n\nFirst.\n\nSecond.", validation: { originalPasses: 1, finalistPasses: 2, cases: 2 } });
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
    expect(await experiment(input, async () => { throw new Error("timeout"); })).toMatchObject({report:{verdict:"inconclusive",calls:1}});
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ details: { format: "gguf" }, model_info: { "general.architecture": "qwen" } }))
      .mockResolvedValueOnce(Response.json({ done: true, done_reason: "length", message: { content: "EFFECTIVE" } }));
    vi.stubGlobal("fetch", fetch);
    expect(await localExperiment({ ...input, model: "local" }, new AbortController().signal)).toMatchObject({report:{verdict:"inconclusive",calls:1}});
    expect(fetch.mock.calls[1][0]).toBe("http://127.0.0.1:11434/api/chat");
    expect(fetch.mock.calls[1][1].redirect).toBe("error");
  });

  it("blocks remote models and malformed proposals", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ remote_host: "elsewhere" })));
    await expect(localExperiment({ ...input, model: "alias" }, new AbortController().signal)).rejects.toThrow("local GGUF");
    expect(await experiment(input, async system => system.startsWith("Propose") ? "---\nname: changed" : "?")).toMatchObject({report:{verdict:"inconclusive"}});
  });

  it.each([{ repeats: 4 }, { rounds: 4 }, { repeats: "3" }, { rounds: 0 }, { repeats: null }])(
    "rejects invalid plans before calling the model %#", async patch => {
      const generate = vi.fn();
      await expect(experiment({ ...input, ...patch } as never, generate)).rejects.toThrow("trials");
      expect(generate).not.toHaveBeenCalled();
    });

  it("exposes zero-range flips and refuses a noisy baseline", async () => {
    const result = await experiment({ ...input, repeats: 5 }, async (_, p, _limit, seed) =>
      p === (Math.floor(seed! / 10) % 2 ? "medium" : "strong") ? oracle(p) : "?");
    expect(result).toMatchObject({report:{verdict:"inconclusive",calls:15, proposed:0,
      measurements:[{trials:[1,1,1,1,1],spreadPoints:0,unstableCases:2}]}});
    expect(result).not.toHaveProperty("candidate");
  });

  it("a five-trial gain with one missed repetition is inconclusive", async () => {
    const result = await experiment({ ...input, repeats: 5 }, async (system, p, _limit, seed) =>
      system.startsWith("Propose") ? "Respond exactly." : system === skill || seed === 1040 ? "?" : oracle(p));
    expect(result).toMatchObject({report:{verdict:"inconclusive",calls:31}});
    if (!("report" in result)) throw Error("missing report");
    expect(result.report?.measurements[1].trials).toEqual([3,3,3,3,2]);
    expect(result.report?.measurements[1].spreadPoints).toBeCloseTo(100/3);
    expect(result).not.toHaveProperty("candidate");
  });

  it.each(["tie","unstable","overfit"])("keeps the original on holdout %s", async mode=>{
    const result = await experiment(input, async (system,p,_limit,seed) => {
      if(system.startsWith("Propose")) return "Answer briefly.";
      if(!p.startsWith("hidden")) return system === skill ? "?" : oracle(p);
      if(mode === "unstable" && system === skill && seed === 2000) return "?";
      if(mode === "overfit" && system !== skill) return "?";
      return oracle(p);
    });
    expect(result).not.toHaveProperty("candidate");
    expect(result).toMatchObject({report:{verdict:mode==="unstable"?"inconclusive":"original"}});
    expect(JSON.stringify(result)).not.toContain("hidden");
  });

  it("pairs all three rounds by seed and enforces the 123-call ceiling", async ()=>{
    const dev=[...development,{prompt:"last",expected:"D"}];
    const held=[...holdout,{prompt:"unseen x",expected:"X"},{prompt:"unseen y",expected:"Y"}];
    const seen:number[]=[];
    let edits=0;
    const result=await experiment({...input,development:dev,holdout:held,repeats:5,rounds:3},
      async(system,p,_limit,seed,usage)=>{
        usage?.(10,2);
        if(system.startsWith("Propose")){
          expect(p).not.toMatch(/unseen|hidden/);
          return "Instruction "+ ++edits;
        }
        seen.push(seed!);
        const i=dev.findIndex(row=>row.prompt===p);
        if(i>=0) return i<=edits ? dev[i].expected : "?";
        return system===skill?"?":held.find(row=>row.prompt===p)!.expected;
      });
    expect(result).toMatchObject({report:{calls:123,callLimit:123,selectedRound:3,verdict:"review",
      usage:{reportedCalls:123,inputTokens:1230,outputTokens:246}}});
    for(const start of [20,40,60,100]) expect(seen.slice(start,start+20)).toEqual(seen.slice(start-20,start));
    if(!("report" in result)) throw Error("missing report");
    expect(result.report?.measurements[3]).toMatchObject({comparedWith:2,deltaPoints:[25,25,25,25,25]});
    expect(JSON.stringify(result.report)).not.toMatch(/unseen|hidden|Instruction|classify/);
  });

  it("never falls back to an earlier edit after a tie or an interrupted round", async ()=>{
    for(const stop of ["tie","error"]){
      let proposals=0;
      const result=await experiment(input,async(system,p,_limit,seed,usage)=>{
        if(proposals===2 && seed===1011 && stop==="error") throw Error("hidden gain");
        usage?.(7,1);
        if(system.startsWith("Propose")) return "Rule "+ ++proposals;
        return proposals && p==="strong" ? oracle(p) : "?";
      });
      expect(result).not.toHaveProperty("candidate");
      expect(JSON.stringify(result)).not.toContain("hidden gain");
      if(stop==="error") expect(result).toMatchObject({report:{calls:25,usage:{reportedCalls:24},verdict:"inconclusive"}});
      else expect(result).toMatchObject({report:{verdict:"original",proposed:2}});
    }
  });

  it("counts partial local usage including a truncated reply and never reflects it", async ()=>{
    let n=0;
    const fetch=vi.fn(async(_url:string,init:RequestInit)=>{
      const body=JSON.parse(String(init.body));
      if(!body.messages)return Response.json({details:{format:"gguf"},model_info:{"general.architecture":"local"}});
      n++;
      expect(body.options.seed).toBe(1000+n-1);
      return Response.json({done:true,done_reason:n===3?"length":"stop",message:{content:"private output"},
        prompt_eval_count:n===2?-1:10,eval_count:2});
    });
    vi.stubGlobal("fetch",fetch);
    const result=await localExperiment({...input,model:"local"},new AbortController().signal);
    expect(result).toMatchObject({report:{calls:3,verdict:"inconclusive",usage:{inputTokens:20,outputTokens:4,reportedCalls:2},
      measurements:[{completedCalls:2,spreadPoints:null,trials:[]}]}});
    expect(JSON.stringify(result)).not.toContain("private output");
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
