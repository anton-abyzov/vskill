#!/usr/bin/env node
// Validates changelog entry files named on the command line.
// Reads only those files. No network, no child processes, no writes.
import fs from 'node:fs';

const TYPES = new Set(['added', 'changed', 'fixed', 'removed']);
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function check(file) {
  const problems = [];
  let entry;
  try {
    entry = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return [`${file}: cannot read JSON (${err.message})`];
  }
  if (!SEMVER.test(String(entry.version ?? ''))) problems.push(`${file}: version is not semver`);
  if (!DATE.test(String(entry.date ?? ''))) problems.push(`${file}: date is not YYYY-MM-DD`);
  if (!TYPES.has(entry.type)) problems.push(`${file}: type must be one of ${[...TYPES].join(', ')}`);
  return problems;
}

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('usage: node scripts/validate.mjs <entry.json> [...]');
  process.exit(2);
}
const problems = files.flatMap(check);
for (const p of problems) console.log(p);
console.log(problems.length === 0 ? 'all entries valid' : `${problems.length} problem(s)`);
process.exit(problems.length === 0 ? 0 : 1);
