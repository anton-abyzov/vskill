import { useEffect, useRef, useState } from "react";

interface Report {
  baseline: number[];
  attempts: number[][];
  validation?: { originalPasses: number; finalistPasses: number; cases: number };
  candidate?: string;
  selected?: number[];
  reason: string;
}

export function Experiment({ skill }: { skill: string }) {
  const [model, setModel] = useState("");
  const [development, setDevelopment] = useState("");
  const [holdout, setHoldout] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Report>();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  function reset() {
    setReviewed(false);
    setResult(undefined);
    setError("");
  }

  async function start(action: "draft" | "run") {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    reset();
    try {
      const body = action === "draft" ? { action, skill, model } : {
        action, skill, model, reviewed, development: JSON.parse(development), holdout: JSON.parse(holdout),
      };
      const response = await fetch("/api/experiments/exact", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: controller.signal,
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(data.error || "Experiment failed");
      if (action === "draft") setDevelopment(JSON.stringify(data.draft, null, 2));
      else setResult(data);
    } catch (e) {
      setError(controller.signal.aborted ? "Canceled" : e instanceof SyntaxError
        ? "Check the JSON in both sets." : e instanceof Error ? e.message : "Experiment failed");
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }

  const validation = result?.validation;
  const field = "w-full rounded border p-2 font-mono text-xs bg-transparent";
  return (
    <details className="w-full shrink-0 overflow-auto text-xs" style={{ maxHeight: "75vh", borderBottom: "1px solid var(--border-subtle)" }}>
      <summary className="cursor-pointer px-3 py-3 font-medium" style={{ color: "var(--accent)" }}>Improve with exact answers · Local experiment</summary>
      <div className="space-y-3 px-3 pb-4">
        <p>For short, unambiguous text answers only. Uses the current skill with local Ollama. Nothing is saved or applied.</p>
        <fieldset disabled={busy} className="space-y-3 min-w-0">
          <label className="block">Installed model
            <input className={field} value={model} placeholder="qwen3:1.7b" onChange={e => { reset(); setModel(e.target.value); }} />
          </label>
          <p>Use 2–4 distinct cases and at least two different answers per set. Compare the whole reply after trimming outer whitespace.</p>
          <label className="block">Development cases
            <textarea rows={3} className={field} value={development}
              placeholder={'[{"prompt":"Is 7 even?","expected":"No"},{"prompt":"Is 8 even?","expected":"Yes"}]'}
              onChange={e => { reset(); setDevelopment(e.target.value); }} />
          </label>
          <button className="btn btn-secondary" disabled={!model.trim() || !!development.trim()} onClick={() => start("draft")}>Draft cases with model</button>
          <label className="block">Independent holdout cases
            <textarea rows={3} className={field} value={holdout} placeholder="Same JSON format. Use fresh real examples from different incidents."
              onChange={e => { reset(); setHoldout(e.target.value); }} />
          </label>
          <label className="block"><input type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} /> I checked both sets and their answers. Freeze them for this run.</label>
          <p>3 trials per case · up to 2 edits and 62 model calls · 10 minute limit. Rotate holdouts after use.</p>
          {!busy && <button className="btn btn-primary" disabled={!model.trim() || !reviewed || !development || !holdout} onClick={() => start("run")}>Compare edits</button>}
        </fieldset>
        {busy && <button className="btn btn-secondary" onClick={() => pending.current?.abort()}>Cancel experiment</button>}
        {error && <p role="alert">{error}</p>}
        {result && <div role="status" className="space-y-2">
          <strong>{result.reason}</strong>
          <p>Development passes per case out of 3</p>
          {[result.baseline, ...result.attempts].map((scores, i) =>
            <div key={i}>{i ? "Edit " + i : "Original"} · {scores.join(" / ")}
              {i > 0 && result.selected && i === result.attempts.findIndex(a => a.every((n, j) => result.selected?.[j] === n)) + 1 && " · selected"}</div>)}
          {validation && <p>Stable holdout passes · original {validation.originalPasses}/{validation.cases} · finalist {validation.finalistPasses}/{validation.cases}</p>}
          {result.candidate && <label className="block">Candidate · inspect before copying
            <textarea className={field} rows={9} readOnly value={result.candidate} />
          </label>}
        </div>}
      </div>
    </details>
  );
}
