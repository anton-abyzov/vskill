# Video prompt

Works with models that accept a motion reference video and still images together. Check the model's own limits for length, number of references and label names before you write; they differ and change.

```text
[GOAL]
A {length} film about {subject, action, outcome}.

[REFERENCES]
@video1 gives the cuts, framing, camera travel, distances and timing.
Treat its rough shapes as position markers. Create natural new movement;
do not copy the stiff motion or the flat surfaces.
In @video1, {orange} is {the runner} and {blue} is {the drone}.
@image1 defines {subject and materials}.
@image2 defines {location, weather and light}.

[CONTINUITY]
Keep {number of subjects, relative sizes, screen direction, fixed landmarks}.

[TIMED SHOTS]
Shot 1 (0.00-2.50 s), {lens}, {camera}: {action}. {What stays still.}

[VISUAL STYLE]
{Light, colour, surfaces, lens character, grain.}

[AUDIO]
{The few sounds that matter and when each one enters.}

[EXCLUSIONS]
{Only failures you expect or have seen: an extra cut, a duplicated subject.}

[MAINTAIN CONSISTENCY]
Check identity, screen position and cut timing against the references.
```

Take the shot times from `motion.py check`, not from memory. Put everything the greybox left out (weather, smoke, light, expressions) into the timed shots.

Adapted from the MIT-licensed `cth9191/cpp-motion-guide` by Chase AI.
<!-- The starter kit itself is downloaded from its own repository at a pinned commit; none of its code is copied here. -->
