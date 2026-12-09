---
name: scrollcraft-layout
description: Build or rework a landing page as a layered, scroll-driven story - one pinned stage where image planes move at different depths, the headline passes between them and every scroll gesture changes something. Covers the interview, the scroll story, splitting or generating scene layers with Nano Banana 3 through the higgsfield CLI, GSAP ScrollTrigger pinning, performance budgets, reduced-motion, no-JS and mobile fallbacks, and headless verification. Use when asked for a layered or multi-layer layout, layers when you scroll, interactive scrolling, parallax or depth on scroll, a pinned scroll sequence, scroll animations, a gorgeous, premium or "not AI slop" landing page, the ScrollCraft approach, or layers made with Nano Banana. Not for app UI, dashboards or docs pages. Pairs with frontend-design for type and colour.
metadata:
  version: "2.0.1"
  author: Anton Abyzov
  tags: scroll, gsap, scrolltrigger, landing-page, parallax, layers, nano-banana, higgsfield, web-design
---

# scrollcraft-layout

**The scroll is the story.** The visitor's scroll is one number from 0 to 1. Every plane, every line of text and every colour change on the stage is a function of that number, so each gesture visibly does something and the visitor keeps going. Depth is what makes it read as made by hand: planes at different distances, and a headline that a cutout passes in front of.

The method follows Nate Herk's two ScrollCraft videos (August and December 2026). The text, numbers and scripts here are our own, from a measured build.

Work in this order. Each step has a gate; do not start the next one before it passes.

## 1. Interview (five answers, two minutes)

Take them from the brief when they are there; ask only for what is missing.

1. **The one thing** the visitor must remember, in one sentence.
2. **The feel**, on two axes: calm and editorial or energetic; real photography and screenshots or a designed scene.
3. **The assets that exist**: logo files, product UI captures, product photos, brand tokens. Get paths, not descriptions.
4. **The subject of the stage**: the one object or scene that carries the depth (a product, a place, a diagram of how the thing works).
5. **Where it ships**: static file, framework route, single self-contained HTML. This decides vendoring and budgets.

Gate: you can state the one thing and name the stage subject.

## 2. Scroll story before any pixels

Write a beat table and get it approved. Three to six beats per pinned stage, one idea per beat.

| Beat | Scroll | What the visitor sees | What changes | Copy |
|---|---|---|---|---|
| 1 | 0 to 0.2 | the subject, whole | slow push-in | headline |
| 2 | 0.2 to 0.5 | planes separate | far slow, near fast | one line |
| ... | | | | |

Rules: a beat needs 80 to 120 vh of scroll, since faster than that is invisible. The first beat is complete at scroll 0 with no animation. The last beat ends on the call to action, unpinned. Cut a section that has nothing to show instead of animating it.

Gate: every beat names a visible change, and the copy is the brand's existing copy.

## 3. Assets: real things stay real

- **Logos, provider marks, product UI, screenshots, numbers and people are real files.** Use the official vector or a real capture, untouched. Never generate, redraw, recolour or "enhance" them.
- **Generated art is scenery only**: backdrops, atmosphere, terrain, depth planes. A generated product shot must start from real photos of the product and must match it (shape, label text, colours that are sold). A flattering fake costs trust.
- **Read the design system's imagery rule first; it outranks this skill.** Weave's README (`design/weave/README.md`, principle 1, "Show the real thing") rules out generated scenes on the pages it governs. There, build the planes from real captures and token-drawn diagrams, and skip the generation half of step 4.

Gate: a list of every image on the page, each marked real (with its source file) or generated (with its job id).

## 4. Layers

Read [references/layers-nano-banana-3.md](references/layers-nano-banana-3.md) before generating anything. It has the commands, the prompts, the naming scheme, the depth table and the credit log. In short:

- Approve one **master** image at 1k first. Everything else is made against it with `--image-references`, so the light and palette match.
- **Plane 0 is a clean plate**: the scene with the subjects removed and the ground rebuilt behind them. Without it, moving a cutout shows a hole.
- Solid objects are requested with a transparent background. Light (glows, flares, thin lines, star fields) is rendered on flat black and turned into alpha. Check every file for a real alpha channel and fall back to `image_background_remover`.
- Four planes are enough: plate, mid, subject, foreground. Text is a DOM plane between two of them, never baked into an image.
- Deliver WebP sized for the largest size the plane is shown at. Keep the multi-megabyte sources out of the repository.

Gate: the planes restacked at scroll 0 look like the master, and a contact sheet of the layers on a checkerboard shows no halos.

## 5. Tokens first

Before writing CSS, find the project's design tokens and use them for every colour, space, radius, font and easing. For Anton's sites that is Weave (`design/weave/tokens.json` and `weave.css` in the specweave repository: `--wv-*` variables, `--wv-ease`, `--wv-dur-*`). Add a token to the system when one is missing; do not hard-code a hex in the page. Generated art is prompted with the palette written out, and anything off-palette is regenerated, not colour-corrected in CSS.

## 6. Build

Read [references/build.md](references/build.md) for the markup, the pinning rules, vendoring, budgets and mobile. The rules that decide whether it works:

- **The CSS resting state is the finished page.** With no JavaScript, reduced motion or a failed script, every word and image is visible and in order. Motion starts only after a script confirms the library loaded and the visitor allows motion.
- **One timeline, one ScrollTrigger per pinned stage**, scrubbed. One scroll value drives every plane.
- **Animate `transform` and `opacity` only.**
- **No cut edge may enter the frame.** The plate stays fixed to the stage. A plane that touches a viewport edge and travels gets bleed past that edge, at least as long as its travel.
- **GSAP and ScrollTrigger are vendored** into the site (or inlined for a single-file delivery), same version, licence header kept. No CDN at runtime.
- **Budgets are measured, not assumed**: see the table in `build.md`. If the JavaScript budget is exceeded, follow its decision list and report the number; never raise a budget silently.
- **Mobile is its own composition**, not the desktop one shrunk: fewer planes, shorter pin, no sideways scroll, nothing that needs hover.

## 7. Verify headless

Read [references/verify.md](references/verify.md). Run the bundled check and read every screenshot yourself:

```bash
# from the project root (Playwright is looked up there); the script is in this skill's folder
node <skill-folder>/scripts/scroll-check.mjs <url-or-html-file> <out-dir>
```

It captures eight scroll stops at 1440 and 390 wide, with motion, with reduced motion and with JavaScript off, and reports console errors, failed requests, sideways scroll, dead stops, text that is missing or hidden without JavaScript, and frame rate. Exit code 1 means a failure to fix. Clips for a review are made frame by frame, not by screen recording (recipe in `verify.md`).

Gate: exit code 0, and for every stop you can say what changed since the stop before.

## 8. What to watch out for

From both videos:

- Taste is not delegated. State the direction, approve the master and the beat table, and reject what looks generic.
- A product image that misstates the product loses the sale. Compare every generated product shot with the real photo.
- Premium comes from depth, large type and restraint, not from a dark background or more effects.
- Have the agent read its own screenshots, on mobile too. Typical finds: letter tops left showing above a horizon, labels cut off at the viewport edge.
- Image generation costs credits. Estimate first, log every job, reuse layers.

From our own run:

- GSAP core plus ScrollTrigger is about 115 KB raw (46 KB gzip) before any page code. A 90 KB raw budget cannot hold them. Decide the route before building.
- Detail under 1 px does not exist. A rim or bevel on a 46 px glyph disappeared; the object had to grow to 13% of its layer. Check the smallest rendered size at 390 wide.
- Text, SVG and other DOM content inside a layer that has `will-change: transform` goes soft when the layer is scaled above 1. Lay that layer out at its largest size and scale down, or drop `will-change`. A bitmap plane only needs enough pixels.
- "Transparent" requests can come back without alpha, and soft light never cuts out cleanly. Check the file, do not trust the prompt.
- Separately generated planes do not line up by themselves. Measure positions from the files.
- An 8k PNG is 50 to 60 MB. Never commit sources; the delivered plane was 13 to 182 KB.
- Headless frame rate measures the main thread on software rendering. It finds regressions; it is not a phone.
- Chromium only is not verified. Say which engines were not run.

## Delivery

Report: the beat table, the asset list (real or generated, with job ids and credits used), measured budgets, the check's `report.json`, the stop screenshots, and what was not tested.
