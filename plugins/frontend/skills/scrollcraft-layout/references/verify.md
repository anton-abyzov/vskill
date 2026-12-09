# Verify headless

Every check runs in a headless browser and saves its evidence to files. Never open a visible browser or the owner's own browser for this.

## 1. The bundled check

```bash
node scripts/scroll-check.mjs <url-or-html-file> <out-dir>
node scripts/scroll-check.mjs ./index.html ./qa --viewports 1440x900,390x844,820x1180 --stops 0,10,25,40,55,70,85,100
```

Run it from the project root, with the path to the script inside this skill's folder. It needs Playwright in the project (`npm i -D playwright-core`, plus a Chromium from `npx playwright install chromium`) and looks it up in the working directory first. `PLAYWRIGHT_MODULE` points at an entry file installed elsewhere, `CHROME_PATH` at a specific browser build. Other flags: `--no-fps`, `--settle <ms>`.

For each viewport it loads the page three times: with motion, with `prefers-reduced-motion: reduce`, and with JavaScript off. At every stop it scrolls, completes ScrollTrigger's scrub smoothing, holds endlessly looping CSS and Web Animations at their first frame so the image does not depend on timing (one-shot animations and transitions run normally, and the loops run again for the frame rate measurement), and saves `stop-<width>-<mode>-<percent>.png`. `report.json` holds every number.

| Check | Result |
|---|---|
| Console error or uncaught exception | fail |
| Failed request, HTTP 400 or above, broken image | fail |
| Sideways scroll at any stop (`scrollWidth > clientWidth`) | fail |
| Dead stop: with motion, a stop identical to the one before it | fail |
| Not exactly one `h1` | fail |
| Reduced-motion or no-JS render shows under 90% of the page's text. The baseline is the most text the motion or reduced-motion render has (a `<noscript>` notice adds to the no-JS render and is not owed elsewhere). Text counts as shown when it is visible at one stop or more; text that stays at `opacity: 0`, `visibility: hidden` or `display: none` at every stop is missing | fail |
| A ScrollTrigger is active under reduced motion | fail |
| Under 30 fps while scrolling, or a frame over 100 ms | fail |
| 30 to 50 fps while scrolling | warning |
| The motion render shows under 90% of the page's text across all stops (a beat between two stops, or a missing tween) | warning |
| An image without `width` and `height` | warning |

Exit code 0 is a pass, 1 a failed check, 2 a setup problem.

Limits of the script: a dead stop is found by comparing two screenshots byte for byte, so a `<video>`, a canvas or a script-driven loop that changes between stops hides it. Text hidden by `clip-path`, a transform off screen or a covering plane is not detected, and neither is text in a section that falls between two stops and reveals only while in view (add stops for a long page). Both are what reading the screenshots is for.

## 2. Read the screenshots

The script cannot judge the story. Open every stop image and answer, per stop:

1. What changed since the stop before? If the answer is "it moved a little", the beat is too slow or has nothing to say.
2. Is any text unreadable: over a busy plane, half faded, cut by the viewport edge, covered by a plane it should be behind?
3. Is a cut edge of a layer visible anywhere, or a hole where a cutout moved off its plate?
4. Does a sequence read too fast? A beat should be visible in progress at two stops or more. Add stops (`--stops 40,45,50,55,60`) around a doubtful beat.
5. At 390 wide: is the subject still the subject, is anything under about 2 px that carries meaning, does anything need hover?
6. In the reduced-motion and no-JS sets: is the page complete, in order, and good enough to ship as it is?

Fix, rerun, read again. Keep the last set in the delivery.

## 3. Frame rate

The script measures `requestAnimationFrame` intervals for 3 s at rest and 5 s while scrolling the whole page. Read it with these limits:

- It is the main thread in a headless browser, usually on software rendering. It finds regressions and long frames. It is not a phone and not a GPU.
- It moves with machine load. One page measured 54 to 60 fps over its first 30% in one session and 44 to 46 over its whole length on a machine with a load average above 30. Rerun before believing a warning.
- Compare with a baseline: the same page before the change, in the same session. A gap smaller than the spread between repeated runs is not a result.
- A long frame at one scroll position usually means a large image decoding or a layer being re-rasterised. Look at what enters the viewport there.

For a claim about real devices, say that it was not measured, or measure on the device.

## 4. Frame-exact clips

A screen recording of a headless page drops and doubles frames, and its timing depends on the machine. For a review clip, render each frame from the real page instead: set the scroll position and the animation clock for that frame, take a screenshot, encode the frames.

```js
// 30 fps clip of a scroll from 0 to 100% over `seconds`, plus CSS animations at the matching time.
const N = seconds * 30, max = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
for (let i = 0; i < N; i++) {
  await page.evaluate(([y, t]) => {
    scrollTo(0, y);
    if (window.ScrollTrigger) { ScrollTrigger.update(); ScrollTrigger.getAll().forEach((s) => { const tw = s.getTween && s.getTween(); if (tw) tw.progress(1); }); }
    document.getAnimations().forEach((a) => { if (a.timeline === document.timeline) { a.pause(); a.currentTime = t; } });
  }, [max * i / (N - 1), i * 1000 / 30]);
  await page.screenshot({ path: `frames/${String(i).padStart(4, "0")}.png`, clip });   // clip: a region, or omit for the viewport
}
```

```bash
ffmpeg -y -framerate 30 -i frames/%04d.png -an -c:v libx264 -pix_fmt yuv420p -crf 18 -movflags +faststart clip.mp4
```

- Ease the scroll position (a sine in and out) so the clip reads like a hand on a trackpad, and hold the first and last frame for half a second.
- For a close-up of a small object, raise `deviceScaleFactor` (5 for a 180 px crop gives a 900 px clip) instead of scaling the video up.
- A loop closes only if every animation in view has a period that divides the clip length. Hold the others still and say so.
- State in the delivery that the clip is rendered frame by frame and what differs from a live view (smoothing completed on every frame, any animation held).

## 5. What a headless run does not cover

Say these plainly in the report when they were not done: Safari and Firefox, a real phone, a slow network, a screen reader, and scrolling by touch with momentum.
