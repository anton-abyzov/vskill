// ---------------------------------------------------------------------------
// vskill scan -- run the tier-1 security scan on a skill.
//
// A folder is scanned as a whole bundle, exactly as `vskill install` scans it:
// SKILL.md and every other file (scripts, node_modules, archives, agent rules
// files), each with its own verdict. A single file is scanned on its own,
// read as code or markdown by its name.
//
// Exit codes: 0 PASS, 1 CONCERNS, 2 FAIL or nothing to scan.
// ---------------------------------------------------------------------------

import { readFileSync, existsSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { runTier1Scan } from "../scanner/index.js";
import type { ScanFinding } from "../scanner/index.js";
import { gateBundle, readLocalBundle } from "./bundle-gate.js";
import { bold, green, red, yellow, dim, cyan, table } from "../utils/output.js";

type Finding = ScanFinding & { path?: string };

export async function scanCommand(path: string): Promise<void> {
  const resolved = resolve(path);
  if (!existsSync(resolved)) {
    console.error(red(`File not found: ${resolved}`));
    process.exit(2);
    return;
  }

  if (statSync(resolved).isDirectory()) {
    scanFolder(resolved);
    return;
  }

  const content = readFileSync(resolved, "utf-8");
  console.log(bold(`Scanning ${dim(resolved)}\n`));
  const result = runTier1Scan(content, { path: basename(resolved) });
  printSummary(result.verdict, result.score, `${bold("Patterns:")} ${result.patternsChecked}  ${bold("Time:")} ${result.durationMs}ms`);
  printFindingsBlock(result.findings, false);
  exitFor(result.verdict);
}

function scanFolder(dir: string): void {
  const bundle = readLocalBundle(dir);
  const fileCount = Object.keys(bundle.files).length;
  if (fileCount === 0) {
    console.error(red(`No files to scan in ${dir}`));
    process.exit(2);
    return;
  }
  if (!("SKILL.md" in bundle.files)) console.log(yellow(`No SKILL.md in ${dir}; scanning every file anyway.`));
  console.log(bold(`Scanning ${dim(dir)} ${dim(`(${fileCount} file${fileCount === 1 ? "" : "s"})`)}\n`));
  for (const link of bundle.symlinks) console.log(yellow(`  Skipped: ${link} (symbolic link, never installed)`));
  for (const name of bundle.skipped) console.log(yellow(`  Skipped: ${name} (backslash in name, never installed)`));

  const gate = gateBundle(bundle.files, { executables: bundle.executables });
  printSummary(gate.verdict, gate.score, `${bold("Files:")} ${gate.scan.files.length}`);
  for (const p of gate.agentRulesFiles) console.log(yellow(`Agent rules file: ${p} (never installed)`));
  printFindingsBlock(gate.scan.findings, true);
  if (gate.blocking.length > 0) {
    console.log(red(`\n${gate.blocking.length} file(s) have hard-fail findings; \`vskill install\` refuses them without --force:`));
    for (const b of gate.blocking) console.log(`  ${b.path}`);
  }
  if ((gate.review?.length ?? 0) > 0) {
    console.log(
      yellow(
        `\n${(gate.review?.length ?? 0)} file(s) have findings that need a verified-skill.com verdict for this exact folder; ` +
          "without one, `vskill install` treats the skill as unverified:",
      ),
    );
    for (const b of gate.review ?? []) console.log(`  ${b.path}`);
  }
  // A file that blocks install is never reported as PASS.
  exitFor(gate.blocking.length > 0 && gate.verdict === "PASS" ? "CONCERNS" : gate.verdict);
}

function printSummary(verdict: string, score: number, extra: string): void {
  const color = verdict === "PASS" ? green : verdict === "CONCERNS" ? yellow : red;
  console.log(`${bold("Score:")} ${color(String(score))}/100  ${bold("Verdict:")} ${color(verdict)}  ${extra}\n`);
}

function printFindingsBlock(findings: Finding[], withPath: boolean): void {
  if (findings.length === 0) {
    console.log(green("No security issues found.\n"));
    return;
  }
  const count = (sev: string) => findings.filter((f) => f.severity === sev).length;
  const summary = [
    count("critical") > 0 ? red(`${count("critical")} critical`) : null,
    count("high") > 0 ? yellow(`${count("high")} high`) : null,
    count("medium") > 0 ? cyan(`${count("medium")} medium`) : null,
    count("low") > 0 ? dim(`${count("low")} low`) : null,
    count("info") > 0 ? dim(`${count("info")} info`) : null,
  ]
    .filter(Boolean)
    .join("  ");
  console.log(`${bold("Findings:")} ${summary}\n`);
  printFindings(findings, withPath);
}

function exitFor(verdict: string): void {
  if (verdict === "FAIL") process.exit(2);
  if (verdict === "CONCERNS") process.exit(1);
  process.exit(0);
}

function printFindings(findings: Finding[], withPath: boolean): void {
  const severityOrder = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
  const sorted = [...findings].sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);

  const headers = withPath
    ? ["Severity", "Pattern", "Category", "File", "Line", "Match"]
    : ["Severity", "Pattern", "Category", "Line", "Match"];
  const rows = sorted.map((f) => {
    const sevColor = f.severity === "critical" ? red : f.severity === "high" ? yellow : f.severity === "medium" ? cyan : dim;
    const cells = [
      sevColor(f.severity.toUpperCase()),
      `${f.patternId} ${f.patternName}`,
      dim(f.category),
      f.occurrences ? `${f.lineNumber} (x${f.occurrences})` : String(f.lineNumber),
      dim(f.match.substring(0, 40)),
    ];
    if (withPath) cells.splice(3, 0, f.path ?? "");
    return cells;
  });

  console.log(table(headers, rows));
}
