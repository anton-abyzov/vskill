---
name: draft-to-film
description: "Make film shots cheaply: fix camera, blocking and timing in a free Three.js draft (previs), then pay for one final take per shot from a video model, prompted with text, numbers and reference images. Covers the headless animatic render, shots.json, a style file written as numbers, character and location sheets, the shot prompt template, quoting and generating through the Higgsfield MCP, and an explainer format with a presenter card. Use when the user says 'draft to film', 'previs', '3D draft', 'animatic first', 'Three.js draft', 'make a film scene', 'Muse Video', 'cheap draft then final', 'storyboard in 3D' or 'cinematic shot'. NOT for motion transfer from a greybox clip sent as a motion reference, or repairing one shot of such a film (cpp-motion-guide), a full footage-to-post run (video-pipeline), or UI explainers, captions and charts (hyperframes)."
metadata:
  version: "1.0.0"
  author: Anton Abyzov
  category: marketing
  tags: video, film, previs, animatic, storyboard, threejs, muse-video, higgsfield, shot-prompt
---

# draft-to-film

Settle the camera, the blocking and the timing in a 3D draft that costs nothing. Then pay for one take per shot. The draft gives you numbers; the video model gets those numbers as text, plus image references.

This skill is not for motion transfer from a greybox. When the motion itself must be copied from a reference clip, use `cpp-motion-guide`, which sends its greybox to the model as a motion reference. This skill never sends its draft.

Inspired by a public tutorial from the YouTube channel LABS: https://www.youtube.com/watch?v=8DVWyRjdcXA (studied December 25, 2026).

## Gate

Read this before spending anything.

1. Draft first, with a verified script and shot list. To verify the script, read it aloud or synthesise it with a free local voice, time each line against the shot list, and check every claim against a source.
2. Run no paid final until the owner has seen the draft and the quoted cost and said yes. There is no exception: a request that says to go ahead, or to ask no questions, is not that yes.
3. Reference sheets and shot takes are finals for this gate, even when they cost less than 50 credits. Only drafts under 50 credits need no approval.
4. Make one take per approved shot. Regenerate only a shot that failed a named check, and say which check. Requote every retake. Get a new yes when it takes the total over the confirmed estimate.
5. Check existing assets and running jobs before generating, so nothing is paid for twice.
6. Report the credits spent and the remaining balance.

Kie.ai is never a fallback here. If the Higgsfield MCP cannot do the job, stop and report it.

## Files

```text
<film>/
  shots.json            exact numbers per shot
  style.md              the look, as numbers
  draft/                Three.js scene and render script
  previs/               animatic.mp4, shot-01.mp4 ..., overview.mp4
  prompts/              shot-01.md ...
  takes/                downloaded results
references/<style>/      in the project's own repository: style.md and sheets
```

## 1. Draft in Three.js

Write the shot list first: shot number, length, what happens, what the viewer learns. Then write the scene as code.

- Use boxes for buildings and characters. Give each character one flat colour and its real height in metres.
- Use one camera per shot. Set lens, height, path and speed as numbers, never by eye.
- Compute every pose from the time in the shot, so any frame can be rendered alone and a rerun gives the same picture.
- Keep all shot numbers in `shots.json`. The scene reads it and the prompts are written from it, so the two cannot drift.

```json
{"fps": 24, "width": 1280, "height": 720, "shots": [
  {"id": 1, "start_s": 0, "end_s": 8,
   "camera": {"lens_mm": 35, "gate_mm": 36, "height_m": 1.6,
              "from": [0, 1.6, 9], "to": [0, 1.6, 6], "look_at": [0, 1.5, 0],
              "speed_m_s": 0.375},
   "subjects": [{"name": "courier", "from": [-3, 0, 0], "to": [-0.25, 0, 0], "speed_m_s": 0.5}],
   "beats": [{"t_s": 5.5, "action": "courier stops and turns to camera"}]}]}
```

`lens_mm` assumes a 36 mm wide gate. In Three.js set `camera.filmGauge = 36` and call `camera.setFocalLength(lens_mm)` after setting the aspect ratio.

Render with headless Playwright Chromium at 1280x720 and 24 fps. Pipe each frame straight into ffmpeg. Never write a PNG sequence to disk. The page exposes one function that draws a frame and returns it in the same call:

```js
// in the page
window.frameAt = (shotId, t) => {
  poseScene(shotId, t);
  renderer.render(scene, cameras[shotId]);
  return renderer.domElement.toDataURL("image/jpeg", 0.92).split(",")[1];
};
```

```js
// render.mjs, once per shot; `page` is a headless Chromium page with the scene loaded
import { spawn } from "node:child_process";
import { once } from "node:events";

export async function renderShot(page, shot, fps, out) {
  const ff = spawn("ffmpeg", ["-v", "error", "-y", "-f", "image2pipe", "-c:v", "mjpeg",
    "-framerate", String(fps), "-i", "-", "-c:v", "libx264", "-pix_fmt", "yuv420p", out],
    { stdio: ["pipe", "inherit", "inherit"] });
  const closed = once(ff, "close");
  const frames = Math.round((shot.end_s - shot.start_s) * fps);
  for (let i = 0; i < frames; i++) {
    const b64 = await page.evaluate(([id, t]) => window.frameAt(id, t), [shot.id, i / fps]);
    if (!ff.stdin.write(Buffer.from(b64, "base64"))) await once(ff.stdin, "drain");
  }
  ff.stdin.end();
  const [code] = await closed;
  if (code !== 0) throw new Error(`ffmpeg exited ${code} for ${out}`);
}
```

Set the renderer to 1280x720 with a pixel ratio of 1. Serve the page from a local server, because module imports fail from `file://`. Start it from the film folder and note the PID it prints:

```bash
python3 -m http.server 8123 --bind 127.0.0.1 >/dev/null 2>&1 & echo $!
```

Open `http://127.0.0.1:8123/draft/` in the headless page. When the render is done, run `kill <PID>`. Stop it by PID, never by name.

Deliver four things: `animatic.mp4` (all shots in order), one mp4 per shot, `overview.mp4` (the whole set from a high camera, with the shot cameras drawn), and `shots.json`. This step costs zero credits.

Watch the draft before showing it. Check that the subject reads at thumbnail size, that screen direction holds across cuts, and that each action ends before its cut. Fix the numbers and render again.

When a scene needs real geometry (stairs, vehicles, a specific building), use a Blender graybox instead of boxes. Keep the same `shots.json` and deliverables.

### Stop: show the draft and the cost

Do this before generating any sheet or shot.

1. List the sheets the film needs (section 3) and cross out the ones that already exist. Quote the rest with `estimate_image_cost`.
2. Estimate the video cost with `estimate_video_cost`, using the model, `duration` and `aspect_ratio` of every shot (section 5). If it refuses a request without the sheets, multiply the rounded seconds by the rate in the section 5 table and say so.
3. Show the owner the animatic, the sheet quote, the estimated video cost and the total, together in one message.
4. Wait for the yes. Until it comes, generate nothing that is paid. Free work such as `style.md` and the prompts can go on.

That total is the confirmed estimate. Section 5 checks the exact quotes against it.

## 2. Style as numbers

Write `style.md`. Words like "slow" or "cinematic" leave the choice to the model, and it picks something generic. A number states your choice, and you can check the finished take against it.

| Field | Example |
|---|---|
| Lens per shot | wide 24 mm, dialogue 50 mm |
| Camera height | 0.6 m low, 1.6 m eye level |
| Shot length | median 4 s, longest 8 s |
| Palette | `#1B2A38` 55%, `#C46A2D` 30%, `#E9DFC9` 15% |
| Sun | elevation 12 degrees, from camera left, 70 degrees off the lens axis |
| Contrast | key to fill 4:1 |
| Grain | fine, 15% strength |
| Shutter angle | 180 degrees |

If the user has reference clips they own or may analyse, measure them with the `video-pipeline` skill's `scripts/analyze.py` for shot length and pacing. Read the palette and light from its saved frames. Write down the numbers and mark any you estimated by eye. Never copy another creator's footage into the output.

## 3. Reference bank

Make these stills once and reuse the same files in every shot:

- **Character sheet:** full body from the front, side and back, plus one face close-up. Keep the face only in the close-up. Crop or blank the heads on the full-body views, so the model has one face to follow and does not swap it.
- **Props:** each from several angles.
- **Environment:** one empty plate per location, in the light set by `style.md`.

Look for existing sheets before generating new ones. Sheets are finals: generate them only after the yes at the end of section 1, and only the ones quoted there. Save reusable sheets and their `style.md` to a `references/<style>/` folder in the project's own repository. The next film starts from there.

## 4. Shot as text and numbers

Never upload the animatic, the per-shot draft mp4s, `overview.mp4` or any draft frame, as a video or image reference or as a start or end image. The model copies the boxes into the take. The draft is for you and the owner; the model gets text and sheets.

Write one prompt per shot from `shots.json` and `style.md`. Give it these seven parts:

1. **Timing:** shot number and clip length in seconds
2. **Frame:** who is where, how large, what the edges cut off
3. **Camera:** lens in mm, height, path and speed
4. **Light:** direction, colours, contrast
5. **Beats:** each action with its exact seconds
6. **Last frame:** where everything has come to rest
7. **Sound:** effects with their seconds, no music

Attach the sheets as image references and say what each one controls. For dialogue, give the exact start time, the length and the pauses. Count seconds from the start of the clip, not of the film.

Copy and fill in [references/shot-prompt-template.md](references/shot-prompt-template.md).

## 5. One paid take per shot

Use the Higgsfield MCP (server `higgsfield`). A harness may prefix the tool names.

1. `models_explore` with `action: "get"`, `type: "video"` and `model_id: "auto"` (or the named model) to confirm the modes and limits.
2. `show_generations` and the `takes/` folder, to see what already exists or is running.
3. After the section 1 yes: `media_upload`, the PUT it returns, then `media_confirm` for each local sheet. Pass the media ids with the role `image_references`, never raw URLs.
4. `estimate_video_cost` with the full request for each shot. Add up the exact quotes and what the sheets cost, call `balance`, and show the owner the total. Go on only while the total is within the confirmed estimate. If it is over, stop and get a new yes.
5. `generate_video` with `params: {"ref": "<quote_ref>"}`, so you generate exactly what was quoted.
6. `jobs_wait` until `all_terminal` is true, then `curl -sL -o takes/shot-01.mp4 "<result_url>"`.

Settings for every request:

- **Model:** pass `model: "auto"`, the default. Name `muse_video_2_0` only when the owner asks for Muse or for the lowest cost with native audio.
- **Mode:** with `auto` (Seedance 2.6) and image references, set `mode: "omni_reference"`. Its own default is text only. With Muse, use `mode: "generate"`.
- **Duration:** both models take whole seconds from 4 to 30. Round a shot up to the next whole second, at least 4, and trim in the edit. Split a shot longer than 30 s.
- **Always explicit:** pass `duration` and a concrete `aspect_ratio` that matches the draft, such as `16:9`. Never leave them to the default.

If a submission times out, look for the job with `show_generations` before sending it again.

Model facts on December 25, 2026:

| | Seedance 2.6, the default | Muse Video 2.0 (Meta) |
|---|---|---|
| Model id | pass `auto` | `muse_video_2_0` |
| Quote at 720p | 7 credits per second, 56 for an 8 s shot | 1 credit per second, 8 for an 8 s shot |
| Image references | up to 30 | up to 20 |

Both make native audio. Both also have video edit and extend modes, which are out of scope here. Prices and models change: always requote.

Check each take against its prompt by name: timing, frame, camera, light, beats, last frame, sound, and the face against its sheet. Open frames at the exact seconds. Regenerate only a failed shot: name the check, change the line that caused it and requote. Add the retake to the total spent. If that goes over the confirmed estimate, get a new yes first.

## 6. Assemble

Keep the good takes, cut on action and mix the sound. Add music here, not in the shot prompts. Route the edit to `hyperframes` or `video-pipeline`, and posting to `social-media-posting`. Every post needs its own approval.

## Optional: explainer in the layered-presenter format

Use this when a person explains something over the film or a screen.

- Record or generate one camera or avatar take of the full narration.
- Show it in one of two ways: full screen, or as a rounded card over a gradient stage that holds screen captures, draft clips and film clips.
- Cut between the two on sentence starts.
- Never cover the mouth with text, a card or a caption.
- Make an avatar take in the tool the owner names, for example HeyGen. It is a paid final, so the gate applies: quote it and wait for the yes.
- An avatar of a real person needs the altered-content label of the site that publishes the video, such as YouTube's altered or synthetic content setting. Set it natively in that site's upload settings. A line in the caption or description does not replace it.

## Deliverables

- [ ] `animatic.mp4`, one mp4 per shot, `overview.mp4`
- [ ] `shots.json` and `style.md`
- [ ] Reference sheets, saved in `references/<style>/`
- [ ] One prompt per shot
- [ ] The owner's yes on the draft and the cost, dated before the first sheet or shot
- [ ] One take per shot, with any retake, its failed check and its quote listed
- [ ] The assembled film
- [ ] Credits spent and balance

## What goes wrong

| What you see | Cause | Fix |
|---|---|---|
| The take shows boxes | Draft video or draft frames were uploaded as a reference | Send text, numbers and sheets only |
| The face changes between shots | Full-body views still have heads | Keep the face only in the close-up |
| The shot looks generic | Style words such as "slow" or "epic" | Replace each with a number from `style.md` |
| The disk fills up | Frames saved as a PNG sequence | Pipe frames into ffmpeg |
| Credits spent on the wrong shot | Generated before the owner's yes | Stop at the end of section 1 |
