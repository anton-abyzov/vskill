# Build: stage, pinning, vendoring, budgets, fallbacks, mobile

## 1. Pick the route first

| The page needs | Route | Library cost |
|---|---|---|
| Parallax, reveals, counters, a sticky section whose content changes with scroll | CSS only: `position: sticky`, `animation-timeline: view()` or `scroll()`, inside `@supports (animation-timeline: view())` | 0 KB |
| A pinned stage with one scrubbed timeline, a camera move, planes tied to one value, a horizontal rail | GSAP core + ScrollTrigger, vendored | about 115 KB raw, 46 KB gzip |

Use CSS when it can carry the story. Take GSAP when beats must be sequenced on one timeline or the stage needs values computed at run time. Do not mix both on the same element.

## 2. Markup and resting state

```html
<section class="stage" data-stage="hero">
  <div class="stage__pin">
    <img class="plane" data-plane="00-plate"   src="art/00-plate.webp"   width="2400" height="1350" alt="" fetchpriority="high">
    <img class="plane plane--travel" data-plane="20-ridge"   src="art/20-ridge.webp"   width="2400" height="1540" alt="">
    <h1  class="plane plane--text" data-plane="30-text">The headline</h1>
    <img class="plane plane--travel" data-plane="40-subject" src="art/40-subject.webp" width="2400" height="1540" alt="What the subject is">
    <img class="plane" data-plane="50-fg"      src="art/50-fg.webp"      width="2400" height="1350" alt="">
    <ol class="beats"> <li>Beat one copy</li> <li>Beat two copy</li> </ol>
  </div>
</section>
```

```css
.stage__pin { position: relative; height: 100svh; overflow: clip; }
.plane { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: bottom; margin: 0; }
.plane--travel { height: calc(100% + 14vh); }   /* bleed below the stage: more than the plane's travel */
.plane--text { inset: auto 0 45% 0; height: auto; text-align: center; }
.beats { position: absolute; left: 5%; bottom: 8%; max-width: 30ch; margin: 0; padding: 0; list-style: none; }
```

Put `plane--travel` on every image plane that touches the bottom edge and moves up (`20-ridge` and `40-subject` here), and export those files with the extra height.

- DOM order is depth order. No `z-index` arithmetic. The beats come last, so they sit above every plane.
- Decorative planes have `alt=""`. The subject has real alt text. One `h1` on the page.
- **The CSS without any script is the finished page.** In the resting state the stage is one viewport tall, the planes are stacked as in the master, and the beats are an ordinary readable list below or beside the art. Nothing starts at `opacity: 0` in CSS.
- The script adds a class to the root only after it has checked two things: the library is there, and the visitor allows motion. Every "start hidden" style is written under that class.

```js
document.addEventListener("DOMContentLoaded", () => {
  if (!window.gsap || !window.ScrollTrigger) return;                      // library failed: resting page stays
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;     // visitor said no
  gsap.registerPlugin(ScrollTrigger);
  document.documentElement.classList.add("js-motion");
  // build timelines here
});
```

```css
.js-motion .beats li + li { opacity: 0; }                 /* only now may something start hidden */
@media (prefers-reduced-motion: reduce) { *, ::before, ::after { animation: none !important; transition: none !important; } }
```

Looping CSS animations (a pulse, a glint) follow the same gate: they run under `.js-motion` or under `@media (prefers-reduced-motion: no-preference)`, and their first frame is the designed still.

## 3. Pinning rules

1. **One timeline and one ScrollTrigger per stage.** Every plane is a tween on that timeline, so one scroll value drives all of them and nothing drifts.
2. **Pin length follows the beats**: 80 to 120 vh of scroll per beat. Compute it from the viewport in a function and set `invalidateOnRefresh: true`, so a resize recalculates it.
3. **Scrub with a little smoothing**: `scrub: 0.6` to `1.2`. `scrub: true` feels mechanical; above 1.5 the page feels late.
4. **Pin the inner wrapper, not the section**, and leave `pinSpacing` on, so the document keeps its height and anchors, focus order and the scrollbar stay honest.
5. **No cut edge may enter the frame.** The plate does not translate; it may scale up from 1, which never uncovers an edge. A plane that touches a viewport edge and travels needs bleed past that edge at least as long as its travel (a ridge that rises 6 vh needs more than 6 vh of image below the stage). A plane that scales down, or a foreground plane, is fixed to the edge it touches or oversized by the same reasoning. Check the last stop: a strip of the plane behind showing at an edge is this bug.
6. **Text is its own plane** between two image planes. It moves by transform; it is never split into letters that a screen reader would read one by one unless the whole word is also in an `aria-label`.
7. **The first frame equals the resting state.** Use `tl.to()` from the CSS layout or `tl.fromTo()` with the CSS values as the from. A jump when the script takes over is a bug.
8. **A readout helps**: a small step counter or clock driven by the same progress tells the visitor their scroll is the control.
9. **Never trap the scroll.** No scroll-jacking, no wheel listeners, no snapping stronger than `snap: { snapTo: "labels", duration: 0.3 }`. Keyboard paging and the scrollbar must walk the whole stage.
10. **After the stage, release** into normal sections. At most one more special section (a horizontal rail) per page.

```js
const mm = gsap.matchMedia();
mm.add({ wide: "(min-width: 761px)", narrow: "(max-width: 760px)" }, (c) => {
  const stage = document.querySelector('[data-stage="hero"]'), beats = c.conditions.narrow ? 3 : 4;
  const tl = gsap.timeline({ defaults: { ease: "none" }, scrollTrigger: {
    trigger: stage, pin: stage.querySelector(".stage__pin"), start: "top top",
    end: () => "+=" + innerHeight * beats, scrub: 0.8, anticipatePin: 1, invalidateOnRefresh: true } });
  const travel = () => innerHeight * (c.conditions.narrow ? 0.06 : 0.1);   // the subject's travel
  [["20-ridge", 0.55, 1.04], ["30-text", 0.8, 1], ["40-subject", 1, 1.06]].forEach(([name, rate, scale]) =>
    tl.to(`[data-plane="${name}"]`, { y: () => -travel() * rate, scale, duration: 1 }, 0));
  tl.to('[data-plane="00-plate"]', { scale: 1.03, duration: 1 }, 0);       // no translate on an edge plane
  tl.to(".beats li + li", { opacity: 1, duration: 0.15 }, 0.45);            // the second beat arrives mid-stage
});
```

`gsap.matchMedia()` reverts its timelines when the query stops matching, so the two compositions never run together. Call `ScrollTrigger.refresh()` after fonts and late images load.

## 4. Vendoring

- Install the `gsap` package once at a pinned version and copy `dist/gsap.min.js` and `dist/ScrollTrigger.min.js` into the site (`vendor/gsap/`). Both files from the same version. Keep the licence comment at the top of each file, and read the licence it links to before a commercial use.
- Load them with `defer`, after the content, from the site's own origin. No CDN at runtime: a blocked or slow third party must not be able to break or delay the page.
- A single-file delivery (a gallery, an offline review copy) inlines both files and the images as data URIs.
- Only core and ScrollTrigger. A smooth-scroll library, a text splitter or another plugin needs its own line in the budget and a reason.
- Record the version in the delivery notes and update on purpose, not by a floating URL.

## 5. Budgets

Measure the files that ship, with both commands, and put the numbers in the report:

```bash
wc -c vendor/gsap/*.js js/page.js
for f in vendor/gsap/*.js js/page.js; do printf "%s gzip " "$f"; gzip -9c "$f" | wc -c; done
```

| Item | Budget | Measured in our run |
|---|---|---|
| JavaScript, CSS-only route | 15 KB raw of page script | not used |
| JavaScript, GSAP route: library | fixed cost, core + ScrollTrigger only | 115.6 KB raw, 45.8 KB gzip (3.12.5) |
| JavaScript, GSAP route: page script | 15 KB raw, 6 KB gzip | 8.9 KB raw, 3.1 KB gzip |
| Largest paint image | 250 KB | 141 KB plate |
| All planes of the first stage | 1.2 MB, with later stages lazy | about 1 MB for eleven planes |
| Page CSS | 25 KB raw | 17.5 KB |
| Animated properties | `transform`, `opacity` only | held |
| Layouts while idle | 0 | 0 in 5 s |
| Frame rate while scrolling | 50 fps or more in the headless check on an idle machine, no frame over 100 ms | 54 to 60 over the first 30% of the page; 44 to 46 over the whole page on a busy machine; longest frame 33 ms |

**When the JavaScript budget is exceeded**, go down this list and stop at the first step that brings it under:

1. Say which number is meant. Compare gzip with gzip and raw with raw. Most "over budget" results are a raw size held against a transfer budget.
2. Ask whether the page needs a pinned, sequenced stage at all. If parallax and reveals carry the story, switch to the CSS route and drop the library.
3. Remove everything that is not core and ScrollTrigger.
4. Cut the page script: data that can live in `data-` attributes or CSS custom properties, duplicated per-breakpoint code, helpers the library already has.
5. Make sure the scripts are deferred and the first beat does not wait for them. A script that never blocks the first paint costs less than its size suggests.
6. Still over: do not edit the budget. Report the measured numbers, what each step saved and the trade (what the page loses on the CSS route), and let the owner decide.

## 6. Reduced motion and no JavaScript

| Case | What the visitor gets | How |
|---|---|---|
| JavaScript off or blocked | The full page, planes stacked as the master, all copy in order | Resting CSS; nothing hidden outside `.js-motion` |
| Library fails to load | Same | The script returns before adding `.js-motion` |
| `prefers-reduced-motion: reduce` | Same, plus no looping animation and no smooth scrolling | The script returns; the media rule cancels CSS animation |
| Old browser without `animation-timeline` (CSS route) | Same | The `@supports` block is skipped |
| Print or a full-page capture | Same | No pin exists without the script |

Also: focus order equals reading order, focused controls inside the stage are reachable without fighting the pin, text contrast holds at every stop (check where text crosses a busy plane), and no essential information exists only in an animation state.

## 7. Mobile

Design it as a second composition:

- Portrait framing: crop or re-place the subject, do not scale the wide layout down. If the model made a 16:9 master, consider a 9:16 master for mobile planes of the same scene.
- Fewer planes. Dropping the foreground plane and the far plane is usually right. Serve smaller files (`srcset`, or `<picture>` with a `media` query).
- Shorter pin: three beats, and less travel (6% of the viewport height against 10%).
- Size the stage with `100svh`, not `100vh`, and set `ScrollTrigger.config({ ignoreMobileResize: true })`, or the browser's collapsing toolbar makes the stage jump.
- No sideways scroll: nothing wider than the viewport outside an `overflow: clip` wrapper. The check fails the page on it.
- Nothing needs hover. Pointer-following effects are added only under `@media (hover: hover) and (pointer: fine)`.
- Minimum sizes: body text 16 px, tap targets 44 px, and any detail that carries meaning at least 2 px after scaling. Look at the smallest size the timeline ever gives an object.
- Layers that scale: a bitmap plane may scale up when its file has twice the pixels of its largest shown size. Text, SVG and other DOM content inside a layer with `will-change: transform` is drawn once at its laid-out size and goes soft above scale 1, so lay such a layer out at its largest size and animate down toward 1, or leave `will-change` off it.
- `will-change: transform` on the moving planes only, and only while the stage is near the viewport.
