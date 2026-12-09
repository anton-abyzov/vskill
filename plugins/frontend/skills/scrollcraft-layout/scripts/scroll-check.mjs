#!/usr/bin/env node
// Headless check of a scroll-driven page: scroll stops, console errors, sideways scroll,
// dead stops, reduced-motion and no-JS renders, and frame rate.
//
//   node scroll-check.mjs <url-or-html-file> <out-dir> [--stops 0,10,25,40,55,70,85,100]
//                         [--viewports 1440x900,390x844] [--no-fps] [--settle 250]
//
// Run it from the project root: Playwright (`playwright` or `playwright-core`) is looked up in the
// working directory's node_modules first, then next to this script. PLAYWRIGHT_MODULE points at an
// entry file installed elsewhere, CHROME_PATH at a specific Chromium build.
// Exit code: 0 pass, 1 a check failed, 2 usage or setup error.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const argv = process.argv.slice(2);
const flag = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i < 0 ? fallback : argv[i + 1]; };
const positional = argv.filter((a, i) => !a.startsWith("--") && !(argv[i - 1] || "").match(/^--(stops|viewports|settle)$/));
if (positional.length < 2) { console.error("usage: node scroll-check.mjs <url-or-html-file> <out-dir> [--stops ...] [--viewports ...] [--no-fps] [--settle ms]"); process.exit(2); }
const [target, outDir] = positional;
const isUrl = /^(https?|file):\/\//.test(target);
if (!isUrl && !fs.existsSync(target)) { console.error(`No such file: ${target}`); process.exit(2); }
const url = isUrl ? target : pathToFileURL(path.resolve(target)).href;
const stops = flag("stops", "0,10,25,40,55,70,85,100").split(",").map(Number);
const viewports = flag("viewports", "1440x900,390x844").split(",").map((v) => v.split("x").map(Number));
const settle = Number(flag("settle", "250"));
const wantFps = !argv.includes("--no-fps");

function loadPlaywright() {
  // Plain require lookups: the project's node_modules first, then next to this script.
  const tried = [], fromCwd = createRequire(path.join(process.cwd(), "package.json")), fromHere = createRequire(import.meta.url);
  const attempts = [];
  if (process.env.PLAYWRIGHT_MODULE) attempts.push([fromHere, path.resolve(process.env.PLAYWRIGHT_MODULE)]);
  for (const name of ["playwright", "playwright-core"]) attempts.push([fromCwd, name], [fromHere, name]);
  for (const [load, name] of attempts) {
    try { const m = load(name); const c = m.chromium || (m.default && m.default.chromium); if (c) return c; }
    catch (e) { tried.push(`${name}: ${e.code || e.message}`); }
  }
  console.error("Playwright not found. Run from the project root after `npm i -D playwright-core`, or set PLAYWRIGHT_MODULE.\n" + [...new Set(tried)].join("\n"));
  process.exit(2);
}

// Scroll to y and finish any ScrollTrigger scrub smoothing, so the frame does not depend on timing.
const scrollNow = (page, y) => page.evaluate((y) => {
  window.scrollTo(0, y);
  // Hold endless CSS and Web Animations at their first frame, so two stops differ only by scroll.
  // One-shot animations and transitions (a reveal that a class starts) keep running.
  document.getAnimations().forEach((a) => {
    if (a.timeline === document.timeline && a.effect && a.effect.getComputedTiming().iterations === Infinity) { a.pause(); a.currentTime = 0; }
  });
  const ST = window.ScrollTrigger;
  if (ST) { ST.update(); ST.getAll().forEach((s) => { const t = s.getTween && s.getTween(); if (t) t.progress(1); }); }
}, y);

const resumeAnimations = (page) => page.evaluate(() => document.getAnimations().forEach((a) => { if (a.playState === "paused") a.play(); }));

const frameTimes = (page, ms, scroll) => page.evaluate(([ms, scroll]) => new Promise((done) => {
  const deltas = [], max = document.documentElement.scrollHeight - innerHeight; let first, last;
  const step = (now) => {
    if (first === undefined) first = now; else deltas.push(now - last);
    last = now; const k = (now - first) / ms;
    if (scroll) window.scrollTo(0, max * Math.min(1, k));
    k < 1 ? requestAnimationFrame(step) : done(deltas);
  };
  requestAnimationFrame(step);
}), [ms, scroll]);

// Text nodes a visitor can see at the current scroll position: [index, length] pairs. A node counts when no
// ancestor is at opacity 0, visibility hidden or display none. Called at every stop, because CSS reveals
// (animation-timeline: view()) and content-visibility: auto only show text once it is near the viewport.
// Returns { total, seen }: total is the length of all text in the DOM, hidden or not.
const visibleTextNodes = (page, skip) => page.evaluate((skip) => {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), seen = []; let node, i = -1, total = 0;
  while ((node = walker.nextNode())) {
    const el = node.parentElement, len = node.nodeValue.replace(/\s+/g, " ").trim().length;
    if (!len || !el || el.closest(skip)) continue;
    i++; total += len;
    if (el.checkVisibility ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : el.getClientRects().length > 0) seen.push([i, len]);
  }
  return { total, seen };
}, skip);

const fpsStat = (d) => { if (!d.length) return { fps: 0, longest: 0, over100ms: 0, frames: 0 }; const sum = d.reduce((a, c) => a + c, 0); return { fps: +(1000 * d.length / sum).toFixed(1), longest: +Math.max(...d).toFixed(1), over100ms: d.filter((x) => x > 100).length, frames: d.length }; };

const chromium = loadPlaywright();
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
const report = { url, date: new Date().toISOString(), runs: [], failures: [], warnings: [] };
const fail = (run, what) => report.failures.push(`${run}: ${what}`);
const warn = (run, what) => report.warnings.push(`${run}: ${what}`);
const MODES = [["motion", {}], ["reduced-motion", { reducedMotion: "reduce" }], ["no-js", { javaScriptEnabled: false }]];

try {
for (const [w, h] of viewports) {
  const perMode = [];
  for (const [mode, opts] of MODES) {
    const id = `${w}-${mode}`, mobile = w < 600;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, ...opts });
    const page = await ctx.newPage(), errors = [], failed = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("requestfailed", (r) => failed.push(`${r.url().slice(0, 120)} ${r.failure()?.errorText || ""}`));
    page.on("response", (r) => { if (r.status() >= 400) failed.push(`${r.url().slice(0, 120)} HTTP ${r.status()}`); });
    await page.goto(url, { waitUntil: "load" });
    await page.waitForTimeout(1200);
    const info = await page.evaluate(() => ({
      total: document.documentElement.scrollHeight, viewport: innerHeight, h1: document.querySelectorAll("h1").length,
      text: document.body.innerText.replace(/\s+/g, " ").trim().length,
      gsap: !!window.gsap, triggers: window.ScrollTrigger ? window.ScrollTrigger.getAll().length : 0,
      imagesWithoutSize: [...document.images].filter((i) => !i.getAttribute("width") || !i.getAttribute("height")).length,
      brokenImages: [...document.images].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.currentSrc.slice(0, 120)),
    }));
    const max = Math.max(0, info.total - info.viewport), rows = [], shown = new Map(); let previous = null, domText = 0;
    for (const stop of stops) {
      const y = Math.round(max * stop / 100);
      await scrollNow(page, y); await page.waitForTimeout(settle); await scrollNow(page, y);
      const file = `stop-${id}-${String(stop).padStart(3, "0")}.png`;
      const shot = await page.screenshot({ path: path.join(outDir, file) });
      const hash = crypto.createHash("sha1").update(shot).digest("hex");
      // With JavaScript off the browser renders <noscript> content, so it counts as page text there.
      const textNow = await visibleTextNodes(page, mode === "no-js" ? "script,style,template" : "script,style,noscript,template");
      domText = Math.max(domText, textNow.total);
      for (const [index, len] of textNow.seen) shown.set(index, len);
      const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      rows.push({ stop, y, file, sidewaysScroll: m.sw > m.cw, sameAsPrevious: hash === previous });
      if (m.sw > m.cw) fail(id, `sideways scroll at ${stop}% (${m.sw} > ${m.cw})`);
      if (mode === "motion" && hash === previous) fail(id, `dead stop: ${stop}% looks identical to the stop before it`);
      previous = hash;
    }
    let fps = null;
    if (mode === "motion" && wantFps) {
      await scrollNow(page, 0); await resumeAnimations(page);
      fps = { rest: fpsStat(await frameTimes(page, 3000, false)), scroll: fpsStat(await frameTimes(page, 5000, true)) };
      // Headless frame rate moves with machine load: under 30 fps or a frame over 100 ms fails, under 50 fps warns.
      if (fps.scroll.fps < 30) fail(id, `frame rate while scrolling is ${fps.scroll.fps}`);
      else if (fps.scroll.fps < 50) warn(id, `frame rate while scrolling is ${fps.scroll.fps}; rerun on an idle machine and compare with a baseline page`);
      if (fps.scroll.over100ms) fail(id, `${fps.scroll.over100ms} frame(s) over 100 ms while scrolling, longest ${fps.scroll.longest} ms`);
    }
    if (errors.length) fail(id, `${errors.length} console error(s): ${errors[0].slice(0, 160)}`);
    if (failed.length) fail(id, `${failed.length} failed request(s): ${failed[0]}`);
    if (info.brokenImages.length) fail(id, `broken image: ${info.brokenImages[0]}`);
    if (info.imagesWithoutSize) warn(id, `${info.imagesWithoutSize} image(s) without width and height`);
    if (info.h1 !== 1) fail(id, `${info.h1} h1 elements`);
    info.visibleText = [...shown.values()].reduce((a, c) => a + c, 0);   // visible at one stop or more
    info.domText = domText;                                              // all text in the DOM, hidden or not
    perMode.push({ id, mode, text: info.text, visibleText: info.visibleText });
    if (mode !== "motion" && info.triggers) fail(id, `${info.triggers} ScrollTrigger(s) are active`);
    report.runs.push({ id, width: w, height: h, mode, info, stops: rows, fps, errors, failedRequests: failed });
    console.log(`${id}: ${info.total}px, ${info.triggers} trigger(s), ${errors.length} error(s)` + (fps ? `, ${fps.scroll.fps} fps scrolling` : ""));
    await ctx.close();
  }
  // Text owed to the visitor: the most any of the three renders has (rendered text at the top, or text
  // shown at one stop or more). Text hidden in every render (a closed <details>) is not owed.
  // <noscript> text exists only with JavaScript off, so the no-JS render does not set the baseline unless it is the only one with text.
  const scripted = perMode.filter((m) => m.mode !== "no-js").flatMap((m) => [m.text, m.visibleText]);
  const owed = Math.max(...scripted) || Math.max(...perMode.flatMap((m) => [m.text, m.visibleText]));
  if (!owed) fail(`${w}`, "the page shows no text");
  for (const m of perMode) {
    if (m.visibleText >= owed * 0.9) continue;
    const what = `${m.visibleText} of ${owed} characters are visible at some stop`;
    if (m.mode === "motion") warn(m.id, `text is never shown at a stop: ${what}; a beat may fall between stops (add --stops) or a tween is missing`);
    else fail(m.id, `text is missing or never shown: ${what}`);
  }
}
} catch (e) {
  console.error(`Could not finish the check: ${String(e.message || e).split("\n")[0]}`);
  await browser.close(); process.exit(2);
}
await browser.close();
report.pass = report.failures.length === 0;
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 1));
if (report.warnings.length) console.log(`WARN\n- ${report.warnings.join("\n- ")}`);
console.log(report.pass ? `PASS  ${path.join(outDir, "report.json")}` : `FAIL\n- ${report.failures.join("\n- ")}`);
process.exit(report.pass ? 0 : 1);
