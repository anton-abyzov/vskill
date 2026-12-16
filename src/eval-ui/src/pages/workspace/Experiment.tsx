import { useEffect, useRef, useState } from "react";

import { callLimit, type RunReport } from "../../../../eval/experiment-report";

function countCases(raw: string) {
  try {
    const rows = JSON.parse(raw);
    if (Array.isArray(rows) && rows.length >= 2 && rows.length <= 4) return rows.length;
  } catch { /* The form may still be incomplete. */ }
  return 4;
}

function download(report: RunReport) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "experiment-scores.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Scores({ report }: { report: RunReport }) {
  const { usage, calls, callLimit, proposed, rounds, measurements } = report;
  const name = (round: number) => round ? "Edit " + round : "Original";
  return <section className="space-y-2 rounded border p-3" style={{ borderColor: "var(--border-subtle)" }}>
    <div role="status" className="space-y-1">
      <strong>{report.verdict === "review" ? "Ready for manual review" :
        report.verdict === "original" ? "Keep the original" : "Inconclusive"}</strong>
      {report.verdict !== "review" && <p>{report.reason}</p>}
      <p>{proposed} of {rounds} edits attempted · {calls} of {callLimit} local calls</p>
      <p>{usage.reportedCalls === 0 ? "Token counts unavailable" :
        <>{usage.inputTokens} input and {usage.outputTokens} output tokens
          {usage.reportedCalls < calls && <> · partial counts from {usage.reportedCalls} of {calls} calls</>}</>}</p>
    </div>
    <div className="overflow-x-auto">
      <table className="w-full text-left tabular-nums">
        <thead><tr>{["Version", "Passes by trial", "Spread", "Mixed cases"].map(label =>
          <th key={label} className="px-2 py-1 font-medium">{label}</th>)}</tr></thead>
        {measurements.map(m => <tbody key={m.split + m.round} className="border-t" style={{ borderColor: "var(--border-subtle)" }}>
          <tr><td className="p-2">{m.split === "holdout" ? "Holdout" : "Development"} · {name(m.round)}</td>
            <td className="p-2">{m.trials.map(n => n + "/" + m.cases).join(" · ") || "Incomplete"}</td>
            <td className="p-2">{m.spreadPoints === null ? "Incomplete" : m.spreadPoints.toFixed(1) + " pp"}</td>
            <td className="p-2">{m.unstableCases}</td></tr>
          {m.deltaPoints && m.comparedWith !== undefined && <tr><td colSpan={4} className="px-2 pb-2">
            Change from {name(m.comparedWith)} · {m.deltaPoints.map(n => (n > 0 ? "+" : "") + n.toFixed(1)).join(" / ")} pp
          </td></tr>}
        </tbody>)}
      </table>
    </div>
    <p>Spread is the highest minus the lowest trial score in percentage points (pp). Mixed cases changed between pass and fail, even if totals stayed flat.</p>
    <button className="btn btn-secondary" type="button" onClick={() => download(report)}>Download scores only</button>
  </section>;
}

export function Experiment({ skill }: { skill: string }) {
  const [model, setModel] = useState("");
  const [development, setDevelopment] = useState("");
  const [holdout, setHoldout] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ report: RunReport; candidate?: string }>();
  const [repeats, setRepeats] = useState(3);
  const [rounds, setRounds] = useState(2);
  const budget = callLimit(countCases(development), countCases(holdout), repeats, rounds);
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
        action, skill, model, reviewed, repeats, rounds, development: JSON.parse(development), holdout: JSON.parse(holdout),
      };
      const response = await fetch("/api/experiments/exact", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: controller.signal,
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(data.error || "Experiment failed");
      if (action === "draft") setDevelopment(JSON.stringify(data.draft, null, 2));
      else if (!data.report) throw new Error("Restart Skill Studio with the current version to view trial scores.");
      else setResult(data);
    } catch (e) {
      setError(controller.signal.aborted ? "Canceled" : e instanceof SyntaxError
        ? "Check the JSON in both sets." : e instanceof Error ? e.message : "Experiment failed");
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }


  const field = "w-full rounded border p-2 font-mono text-xs bg-transparent";
  return (
    <details className="w-full shrink-0 overflow-auto text-xs" style={{ maxHeight: "75vh", borderBottom: "1px solid var(--border-subtle)" }}>
      <summary className="cursor-pointer px-3 py-3 font-medium" style={{ color: "var(--accent)" }}>Improve with exact answers · Local experiment</summary>
      <div className="space-y-3 px-3 pb-4">
        <p>For short, unambiguous text answers only. Uses the current skill with local Ollama. Nothing is applied. Scores stay here unless you download them.</p>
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
          <div className="flex flex-wrap gap-3">
            <label className="min-w-0 flex-1">Trials per version
              <select className={field} value={repeats} onChange={e => { reset(); setRepeats(Number(e.target.value)); }}>
                <option value={3}>3 trials</option><option value={5}>5 trials</option>
              </select>
            </label>
            <label className="min-w-0 flex-1">Maximum edit rounds
              <select className={field} value={rounds} onChange={e => { reset(); setRounds(Number(e.target.value)); }}>
                {[1, 2, 3].map(n => <option key={n} value={n}>{n} {n === 1 ? "edit" : "edits"}</option>)}
              </select>
            </label>
          </div>
          <p><strong>Up to {budget} local calls · 10 minutes</strong> · Drafting is separate. Slow models may time out.</p>
          <p>Trials repeat the same cases. Each round proposes one edit. A tie, lost case or inconsistent answer keeps the original. The finalist must improve on a stable holdout and pass every case. Rotate holdouts after use.</p>
          {!busy && <button className="btn btn-primary" disabled={!model.trim() || !reviewed || !development || !holdout} onClick={() => start("run")}>Compare edits</button>}
        </fieldset>
        {busy && <button className="btn btn-secondary" onClick={() => pending.current?.abort()}>Cancel experiment</button>}
        {error && <p role="alert">{error}</p>}
        {result && <div className="space-y-2">
          <Scores report={result.report} />
          {result.candidate && <label className="block">Candidate · inspect before copying
            <textarea className={field} rows={9} readOnly value={result.candidate} />
          </label>}
        </div>}
      </div>
    </details>
  );
}
