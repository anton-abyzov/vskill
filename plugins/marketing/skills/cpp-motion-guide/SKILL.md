---
name: cpp-motion-guide
description: Block a multi-shot AI video as a fast local C++ greybox (Metal on macOS, Direct3D 11 on Windows) so cuts, lenses, camera moves and scale are locked before any video credits are spent, then write the prompt that hands it to the video model, or repair one bad shot. Use for cinematic trailers, previs, animatics, motion guides, camera blocking, or "fix just this shot" in an AI video. Not for UI explainers, captions or charts (hyperframes), or for finished 3D that needs sculpted models and real materials (Blender).
metadata:
  version: "2.0.0"
  author: Anton Abyzov
  tags: video, motion-guide, previs, greybox, animatic, storyboard, cpp, metal, higgsfield
---

# C++ motion guide

Change things where changing is cheap: first text, then a local greybox, then a 480p draft, then one repaired shot. Full resolution comes last and once.

`SKILL` below is the folder that holds this file. Run every command from the user's project folder.

## 1. Shot list

Skip this if the user already gave one. Otherwise write a table and agree on it before coding: shot, start frame, frame count, lens in mm (36 mm gate), camera position and move, action, what the viewer learns. Frame counts must add up to seconds × fps. Give large subjects a familiar object for scale. List what a greybox cannot show (snow, smoke, light, expressions); that goes in the video prompt, not in the geometry.

## 2. Greybox

```bash
python3 SKILL/scripts/motion.py setup            # fetches the pinned MIT starter kit into ./cpp-motion-guide
python3 SKILL/scripts/motion.py new my-film      # creates cpp-motion-guide/films/my-film/film.cpp
python3 SKILL/scripts/motion.py check my-film    # builds, renders, measures, makes a contact sheet (~5 s)
python3 SKILL/scripts/motion.py check my-film --shot 3
```

Only `ffmpeg` and a C++ compiler are needed; the script stands in for a missing `ffprobe`. Ask before installing anything. Edit only `films/my-film/film.cpp`.

Read `engine/scene.hpp` (97 lines) once, then write the whole film in one go. What it does not tell you:

- `const Film film{24,{{"Name",frames,function},...}};` at the end defines the cut list. Each `void shot(Scene& s, Beat& t)` runs once per frame, in parallel, so compute every pose from `t.u` (0 to 1 in the shot), `t.time` (seconds in the shot) or `t.frame`. Keep no state between frames.
- `s.camera(position, target, lens_mm, roll_radians)`. Metres, Y up. Never look straight up or down.
- Set `s.group` before each object: `LEAD` for the main subject, `SECOND` for the other one, `PROP`, `CROWD`, and `SET` or `BACKDROP` for the place. The measurements read these groups, so one group per subject.
- Give each subject its own strong colour so the prompt can name it. Shading darkens colours (orange turns brown); `0x1000000|0xFF6A00` paints it flat and exact. `t.shadows=false` turns shadows off.
- Draw the set first, then `if(s.empty)return;`, then the subjects.
- `s.farFog` is the distance where everything fades to the sky colour (default 90 m). Raise it for large scenes or distant subjects vanish.
- Put shared sets and characters in functions and call them from each shot, so a place and a person stay identical across cuts.

`check` measures every frame: for each subject its height, width, centre and horizontal span in percent of the frame, whether it disappears or touches an edge, and the smallest gap between the two subjects. Compare those numbers with the brief instead of writing your own measuring script; per-frame boxes are in `my-film-frames.csv` if you need more. Then open the contact sheet. Each row is one shot (first, middle, last frame); the end of a row and the start of the next are the two sides of a cut. Look for a subject readable at thumbnail size, screen direction kept across cuts, and props that pass in front. Fix everything you saw in one edit, then check again. Two or three rounds are normal.

Then watch for what stills hide: an action that finishes too early, or a cut that lands before the beat.

**Send the `guide` pass** (`renders/my-film/my-film-guide.mp4`). The kit's `clean` pass is the empty set with the subjects removed; never send that one.

Deliver the MP4 path, the cut list, the replay command and what the greybox leaves out. Stop here unless the user wants the generated video.

## 3. Look

Make stills for appearance only: one sheet per character (front, side or back, large close-up of the material), one empty plate per location. Do not give greybox frames to the image model, or its facets end up in skin and cloth.

## 4. Video prompt and draft

Follow `references/video-prompt.md`. The two lines that matter most: say what each input controls, and tell the model to treat the greybox as position and timing while creating natural new movement. Audio appears in neither the guide nor the stills, so write it out.

Paid step: quote the credits, get approval within the user's budget, and draft at 480p first. Compare the draft's cuts with the guide before paying for more.

## 5. Repair one shot

Never regenerate the whole film for one bad shot.

- Wrong look or early reveal: generate a short clip between a good first frame and a good last frame, audio off.
- Wrong timing or camera: edit that shot in `film.cpp`, run `check --shot N`, and use that clip as the new motion reference.

To revise the greybox itself, keep the old MP4, edit only that shot's function, and run `check` on the whole film. Prove the other shots did not move: run `ffmpeg -v error -i FILE.mp4 -f framemd5 -` on both files and compare. Frames right after a cut may differ by invisible encoder noise.

In the generated film, splice at exact frame numbers with `ffmpeg`, keep the original audio, then compare the frames on both sides of each splice. Upscale only the locked cut.

## When another tool fits better

| Need | Use |
| --- | --- |
| Product UI, text, charts, captions | `hyperframes` |
| Finished 3D with sculpted or rigged models, real materials | Blender |
| Something the viewer controls in a browser | Three.js |
