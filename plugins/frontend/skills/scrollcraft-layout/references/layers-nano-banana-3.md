# Layers with Nano Banana 3 on Higgsfield

Nano Banana 3 can isolate one element of an image, rebuild what was behind it, and keep a subject consistent across many outputs. That is what turns one picture into planes. This file is the working procedure with the `higgsfield` CLI.

Check the model before the first job. Parameters change, and this file is only as current as its last run (December 9, 2026):

```bash
higgsfield auth login                      # once; opens the browser
higgsfield model get nano_banana_3         # the accepted parameters
```

Parameters used here: `prompt`, `image_references` (flag `--image-references`, repeatable, takes a local path or a job id), `background` (`auto`, `opaque`, `transparent`), `output_format` (`png`, `webp`, `jpg`, `svg`), `resolution` (`1k`, `2k`, `4k`, `8k`), `aspect_ratio`, `thinking_level` (`minimal`, `medium`, `high`). A transparent background needs PNG or WebP output.

Other routes to the same model exist (the Gemini API with a Google AI Studio key, as in the December video). If you use a key, it lives in `.env`, is never printed and never committed.

## 1. Credits: estimate, log, compare

Never start a job without an estimate. `generate cost` takes the same parameters as `generate create` and creates nothing.

```bash
higgsfield generate cost nano_banana_3 --resolution 4k --background transparent --prompt "..."
higgsfield account status                  # balance before and after a batch
```

Keep `art/jobs.log` next to the sources, one line per job: time, layer name, model, estimate, job id, and what `file` says about the result (its pixel size shows the resolution). Log the credit number only, not the account line. A wrapper that does it:

```bash
#!/bin/bash
# usage: job.sh <layer-name> <params for nano_banana_3 ...>
name=$1; shift
est=$(higgsfield generate cost nano_banana_3 "$@" 2>&1 | tail -1)
higgsfield --json generate create nano_banana_3 "$@" > "job-$name.json" || exit 1
id=$(grep -o '[0-9a-f-]\{36\}' "job-$name.json" | head -1)
[ -n "$id" ] || { echo "$(date +%H:%M:%S) $name | nano_banana_3 | FAILED to create" >> jobs.log; exit 1; }
higgsfield --json generate wait "$id" --timeout 25m > "wait-$name.json"
url=$(grep -o '"result_url": *"https://[^"]*"' "wait-$name.json" | head -1 | sed 's/.*"\(https[^"]*\)"/\1/')
out="$name.${url##*.}"
[ -n "$url" ] && curl -s -o "$out" "$url"
echo "$(date +%H:%M:%S) $name | nano_banana_3 | est $est | job $id | $(file -b "$out" 2>&1 | cut -c1-70)" >> jobs.log
```

Independent layers can run in parallel (`job.sh ... &`, then `wait`). In our run, eleven layers took five minutes and estimates were 2 credits at 4k and 6.25 at 8k; treat those as a past reading, not a price list.

## 2. Resolution

| Resolution | Use it for |
|---|---|
| 1k | Direction. The master and every retry until the owner approves the look. |
| 2k | Final planes that are never shown wider than about 1,400 CSS px and never zoomed. |
| 4k | Cutouts and subjects, and any plane the scroll camera scales into. The default for finals. |
| 8k | A full-bleed plate that is zoomed, or a master that many layers are cut from. About three times the cost of 4k, and a 50 to 60 MB PNG. |

Use `--thinking_level high` for finals and layout-critical prompts, `medium` for drafts. Set `--aspect_ratio` explicitly on every job in a set; `auto` gives each layer a different canvas.

## 3. Two ways to get planes

### A. Split a finished image

Use this when the scene already exists: a photograph, a product shot, an approved master. The image is the reference for every job, and each job asks for one layer **on the same canvas**.

Ask for layers by name, back to front. Per-layer prompt pattern (write your own words; keep the three constraints):

> Use the reference image as the layout. Keep only **[the ridge]**, in exactly the same position, size and light as in the reference. Remove everything else. Fully transparent background. Do not move, resize or relight anything.

The plate prompt is different, because it must invent what was hidden:

> Use the reference image as the scene, same framing. Remove **[the woman and the ridge]** and rebuild the sky and ground that were behind them. Nothing else changes.

```bash
M=./master.png
./job.sh 00-plate   --image-references $M --aspect_ratio 16:9 --resolution 4k --background opaque      --output_format png --thinking_level high --prompt "..."
./job.sh 20-ridge   --image-references $M --aspect_ratio 16:9 --resolution 4k --background transparent --output_format png --thinking_level high --prompt "..."
./job.sh 40-subject --image-references $M --aspect_ratio 16:9 --resolution 4k --background transparent --output_format png --thinking_level high --prompt "..."
./job.sh 50-fg      --image-references $M --aspect_ratio 16:9 --resolution 4k --background transparent --output_format png --thinking_level high --prompt "..."
```

The December video shows the model returning all layers from a single request in Google AI Studio, aligned to the pixel. With the Higgsfield CLI we have only run one job per layer, so **verify registration instead of assuming it**: stack the returned layers in order at 100% and compare with the master (a blink comparison in two screenshots is enough; a per-pixel difference is better). If a layer has shifted or changed size, regenerate it, or measure its bounding box and place it by numbers.

### B. Build planes on a shared master

Use this for a designed scene that has no photograph: space, abstract terrain, a diagram world. Generate the master, approve it, then generate each plane as its own job with the master as reference for palette and light. Planes come back on different canvases, so placement is measured: trim each file to its alpha bounding box, record position and size in a `geo.json`, and position from that file in CSS or script. Shapes the layout depends on (an orbit, a horizon) are fitted from the pixels, not guessed.

## 4. Transparency: check the file

| Content | Request | Then |
|---|---|---|
| Solid object with a hard outline (product, rock, planet, building) | `--background transparent --output_format png` | Check for real alpha |
| Hair, fabric, foliage | same | Check edges on light and dark; expect one retry |
| Light: glow, flare, corona, thin lines, star field, smoke | `--background opaque` with "pure flat black (#000000) background" in the prompt | Luminance to alpha, below |
| Plate | `--background opaque` | Nothing |

Check every result:

```bash
file 40-subject.png        # must say RGBA; "RGB" means no alpha came back
```

An RGBA file can still be fully opaque. Put the layer on a magenta page in the contact sheet and look.

**Fallback when alpha is missing or dirty:** the background remover takes exactly one image.

```bash
higgsfield generate cost   image_background_remover --image-references ./40-subject.png
higgsfield generate create image_background_remover --image-references ./40-subject.png --wait
```

We have not needed it yet, so treat its output like any other layer: check the edges on the contact sheet. A background remover has no way to keep a glow that fades into the background; use the black-background route for light.

**Luminance to alpha** for light on black, in a canvas (headless Chromium is enough, no image library needed): alpha is the brightest channel, and the colour is divided back so it is not darkened twice.

```js
const d = ctx.getImageData(0, 0, w, h), a = d.data, floor = 6;
for (let i = 0; i < a.length; i += 4) {
  const m = Math.max(a[i], a[i + 1], a[i + 2]);
  if (m > 0) { const k = 255 / m; a[i] = Math.min(255, a[i] * k); a[i + 1] = Math.min(255, a[i + 1] * k); a[i + 2] = Math.min(255, a[i + 2] * k); }
  a[i + 3] = Math.round(Math.max(0, (m - floor) / (255 - floor)) * 255);
}
ctx.putImageData(d, 0, 0);
```

`mix-blend-mode: screen` on the untouched black image gives the same look with no conversion, at the price of a blend on every frame. Prefer real alpha for anything that moves.

## 5. Consistency

- **Scene:** every job in a set carries the master in `--image-references`, and the prompt repeats the palette in words, plus what must not appear ("no text, no letters, no logos, no people").
- **Product:** pass two or three real photos of the product from different angles (phone photos are enough) as repeated `--image-references`. Ask for one new angle or one lighting change per job. Then compare with the photos: shape, proportions, label text letter by letter, colour. Only colourways that are actually sold.
- **Variants for scroll** (shown in the December video; not yet run by us on Higgsfield): send one finished layer back as the reference with a single instruction ("same image, golden hour light", "recolour the dress to #0F9D6E, change nothing else"), then cross-fade the variant over the original on scroll. Only that plane is regenerated, so the others cannot drift. Check that the variant still registers with the original before using it.
- **Text and logos:** never in a generated layer. If the model writes letters into the scene, regenerate.

## 6. Names

Two digits for depth, back to front, in tens so a plane can be added later. Lower-case, hyphens.

```
art/
  master.png            approved direction (not shipped)
  jobs.log              every job, with credits
  00-plate.png          sources, not committed
  20-ridge.png
  40-subject.png
  50-fg.png
  out/00-plate.webp     shipped
  out/00-plate--dusk.webp   a variant of one layer: name--variant
  out/geo.json          measured positions and sizes
```

The DOM uses the same names (`data-plane="40-subject"`), so a screenshot, a file and a line of script all point at the same thing.

## 7. Depth and scroll rate

Starting values, ours, to be tuned by eye in the stop screenshots. "Travel" is how far the plane moves over the pinned length, as a share of the subject's travel. Scale is the change over the pinned length.

| Plane | Example | Travel | Scale | Notes |
|---|---|---|---|---|
| `00` plate | sky, backdrop | 0 | 1.00 to 1.03 | Fixed to the stage. Variants cross-fade here. |
| `10` far | stars, distant range | 0.15 to 0.3 | 1.00 to 1.04 | |
| `20` mid | ridge, skyline | 0.5 to 0.6 | 1.02 to 1.06 | |
| `30` text | the headline (DOM) | 0.7 to 0.9 | 1 | Sits between `20` and `40` so the subject passes in front of it. |
| `40` subject | person, product, building | 1.0 | 1.04 to 1.08 | The reference plane. |
| `50` foreground | rocks, leaves, dust | 1.3 to 1.6 | 1.08 to 1.15 | Needs bleed past the viewport edge it touches, longer than its travel, or it shows a cut. Blur it slightly in the art, not in CSS. |

Keep the subject's total travel under about 12% of the viewport height. Depth reads from the difference between planes, not from distance. If the planes look like they slide on glass, the differences are too large.

## 8. Web output

| Plane | Width to export | Format |
|---|---|---|
| Plate | 2,400 px (add a 1,200 px file for mobile) | WebP, quality 88 to 92, opaque |
| Cutouts | twice the largest CSS size they are shown at | WebP with alpha, quality 85 to 90 |
| Light layers | same rule | WebP with alpha |

Downscale in halving steps for clean edges. In our run 8k and 4k PNG sources of 8 to 62 MB became planes of 13 to 182 KB, about 1 MB for eleven layers. Set `width` and `height` on every `<img>`, `fetchpriority="high"` on the plane that is the largest paint, `loading="lazy"` and `decoding="async"` on planes of later stages.

Finish with a contact sheet: every shipped layer on a checkerboard and on magenta, labelled with name, pixel size and bytes. It goes in the delivery.
