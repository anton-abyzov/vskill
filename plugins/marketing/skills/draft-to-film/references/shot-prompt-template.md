# Shot prompt template

Copy the block once per shot into `prompts/shot-NN.md`. Fill every brace from `shots.json` and `style.md`. Delete a line that does not apply; do not leave a brace or a vague word in its place.

Write seconds from the start of the clip. A shot that runs from 12 s to 20 s in the film is 0.0 to 8.0 here. The clip length is a whole number from 4 to 30: round the shot up, hold the last frame for the extra time, and trim it in the edit.

Attach finished reference sheets only. Never upload the animatic, a per-shot draft mp4, `overview.mp4` or a draft frame, as a video or image reference or as a start or end image.

```text
Timing: shot {N}, {8} seconds, one unbroken take.

References:
Image 1: {name}, body and clothes, front, side and back.
Image 2: {name}, face. Use this face only.
Image 3: {prop}, from several angles.
Image 4: {location}, empty.

Frame: {Name} is {left of centre}, {60}% of the frame height. {Second subject} is {where}. The {lower} edge cuts off {the feet}.

Camera: {35} mm lens at {1.6} m. {Moves straight forward} {3.0} m from {0.0} to {8.0} s at {0.375} m/s. {No pan, no tilt, no shake.}

Light: {sun at 12 degrees elevation, from camera left}. Key {#C46A2D}, shadows {#1B2A38}. Key to fill {4:1}. Shutter angle {180} degrees. Grain {fine, 15%}.

Beats:
{0.0} to {2.5} s: {what moves, how far, how fast}.
{2.5} to {5.5} s: {next action}.
{5.5} s: {the exact beat}.

Last frame at {8.0} s: {position, pose, where the eyes look, what is in frame}.

Sound: {effect} at {1.2} s, {effect} from {3.0} to {8.0} s. No music.
```

## Dialogue

Add this block after Beats when someone speaks.

```text
Dialogue: {Name} says "{exact words}".
Starts at {2.0} s, lasts {3.2} s. Pause of {0.4} s after "{word}".
Mouth closed before {2.0} s and after {5.2} s.
```

Read the line aloud with a timer first. If it does not fit the length, shorten the line or lengthen the shot.

## Before you quote

- The camera distance divided by the move time equals the speed.
- Each time falls inside the clip. The clip length is a whole number from 4 to 30 and equals the `duration` you pass.
- `aspect_ratio` is passed too, and matches the draft.
- Each attached image has one line that says what it controls, in the order it is attached.
- The last frame matches the start of the next shot where the action continues.
- No draft video and no draft frame is attached, in any role.
