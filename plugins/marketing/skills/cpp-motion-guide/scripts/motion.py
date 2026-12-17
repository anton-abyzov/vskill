#!/usr/bin/env python3
"""One command per iteration for cpp-motion-guide: build, render, verify, contact sheet.

  motion.py setup [--kit DIR]              fetch the pinned starter kit and check the tools
  motion.py new FILM [--kit DIR]           create films/FILM/film.cpp
  motion.py check FILM [--kit DIR]         render the film and report every shot
  motion.py check FILM --shot N            same, for one shot only

`check` renders the `guide` pass (what the video model gets) and the `ids` pass (flat colour per
object group, used to measure every frame). It writes renders/FILM/FILM-guide.mp4,
renders/FILM/FILM-frames.csv and renders/FILM/FILM-sheet.png: one row per shot with the first,
middle and last frame, so the end of one row and the start of the next are the two sides of a cut.
"""
import argparse, json, os, shutil, subprocess as sp, sys
from pathlib import Path

REPO = "https://github.com/cth9191/cpp-motion-guide"
COMMIT = "59217c675c8528a8ebcd5c2c71b4d9f5f5cad00d"
HERE = Path(__file__).resolve().parent
W, H = 640, 360  # every third pixel of the 1920 x 1080 render


def environment():
    env = dict(os.environ)
    if not shutil.which("ffmpeg"):
        sys.exit("ffmpeg with libx264 is required. Ask before installing it.")
    if not shutil.which("ffprobe"):
        env["PATH"] = str(HERE / "shim") + os.pathsep + env["PATH"]
    return env


def launcher(kit, env, *args):
    script = "mac_guide.py" if sys.platform == "darwin" else "guide.py"
    done = sp.run([sys.executable, script, *map(str, args)], cwd=kit, env=env, text=True,
                  stdout=sp.PIPE, stderr=sp.STDOUT)
    if done.returncode:
        sys.exit(done.stdout)
    return done.stdout


def setup(kit, env):
    if not (kit / "guide.py").is_file():
        kit.mkdir(parents=True, exist_ok=True)
        for args in (["init", "-q"], ["fetch", "-q", "--depth", "1", REPO, COMMIT],
                     ["checkout", "-q", "FETCH_HEAD"]):
            sp.run(["git", "-C", str(kit), *args], check=True)
    print(launcher(kit, env, "--check") if sys.platform == "darwin"
          else sp.run([sys.executable, "doctor.py"], cwd=kit, env=env, text=True, capture_output=True).stdout)
    print("Kit:", kit)


# Exact label colours of the kit's ids pass: group -> (channel, value that only this group has).
LABELS = {"LEAD": (0, 255), "SECOND": (1, 217), "PROP": (0, 219), "CROWD": (2, 189)}
PICK = {name: bytes(abs(i - value) <= 1 for i in range(256)) for name, (_, value) in LABELS.items()}


def box(mask):
    """Edges in percent of the frame: left, top, right, bottom. None if the group is not visible."""
    rows = [mask[y*W:(y+1)*W] for y in range(H)]
    ys = [y for y, row in enumerate(rows) if 1 in row]
    if not ys:
        return None
    left = min(rows[y].find(1) for y in ys)
    right = max(rows[y].rfind(1) for y in ys) + 1
    return 100*left/W, 100*ys[0]/H, 100*right/W, 100*(ys[-1]+1)/H


def measure(kit, env, film, info):
    """Box of every subject group in every frame, read from the renderer's raw ids pass.

    Scaling or encoding the frames first would blend the label colours, so sample them directly.
    """
    find = ("import sys, guide\n"
            "if sys.platform == 'darwin':\n import mac_guide; path = mac_guide.build(sys.argv[1], sys.argv[2])[0]\n"
            "else:\n path = guide.build(sys.argv[1])[0]\n"
            "print(path)")
    exe = Path(sp.run([sys.executable, "-c", find, film, info.get("renderer", "")], cwd=kit, env=env,
                      text=True, capture_output=True, check=True).stdout.splitlines()[-1])
    line, out = 1920 * 3, []
    with sp.Popen([str(exe), str(info["first"]), str(info["frames"]), "3", "0"], cwd=exe.parent,
                  stdout=sp.PIPE, stderr=sp.DEVNULL) as frames:
        while True:
            raw = frames.stdout.read(line * 1080)
            if len(raw) < line * 1080:
                break
            planes = [b"".join(raw[y*line+c:(y+1)*line:9] for y in range(0, 1080, 3)) for c in range(3)]
            out.append({name: box(planes[c].translate(PICK[name])) for name, (c, _) in LABELS.items()})
    return out


def describe(name, boxes):
    seen = [(i, b) for i, b in enumerate(boxes) if b]
    if not seen:
        return None
    heights = [b[3]-b[1] for _, b in seen]
    (i0, first), (i1, last) = seen[0], seen[-1]
    edges = [label for k, label in enumerate(("left", "top", "right", "bottom"))
             if any((b[k] <= .3 if k < 2 else b[k] >= 99.7) for _, b in seen)]
    middle = lambda b: f"({(b[0]+b[2])/2:.0f}, {(b[1]+b[3])/2:.0f})"
    text = (f"    {name:6s} height {heights[0]:.1f} -> {heights[-1]:.1f} (range {min(heights):.1f}-{max(heights):.1f})"
            f"  width {first[2]-first[0]:.1f} -> {last[2]-last[0]:.1f}"
            f"  centre {middle(first)} -> {middle(last)}  x span {min(b[0] for _, b in seen):.0f}-{max(b[2] for _, b in seen):.0f}")
    if len(seen) < len(boxes):
        text += f"  VISIBLE ONLY {len(seen)}/{len(boxes)} frames, {i0}-{i1} of the shot"
    if edges:
        text += "  touches " + ", ".join(edges) + " edge"
    return text


def check(kit, env, film, shot):
    pick = ["--shot", shot] if shot else []
    tail = f"-shot{shot:02d}" if shot else ""
    launcher(kit, env, film, *pick)
    folder = kit / "renders" / film
    guide = folder / f"{film}-guide{tail}.mp4"
    info = json.loads(guide.with_suffix(".json").read_text())
    shots = [s for s in info["shots"] if not shot or s["shot"] == shot]
    base = shots[0]["first"]
    fps, frames, boxes = info["fps"], [], measure(kit, env, film, info)
    if len(boxes) != info["frames"]:
        sys.exit("Could not measure every frame")
    print(f"{film}: {info['frames']} frames, {info['frames']/fps:g} s at {fps} fps, "
          f"exported in {info['export_seconds']} s on {info['adapter']}")
    print("  Percent of the frame, x from the left, y from the top, measured on every frame")
    for s in shots:
        first = s["first"] - base
        picks = [first, first + s["frames"] // 2, first + s["frames"] - 1]
        frames += picks
        part = boxes[first:first + s["frames"]]
        print(f"  shot {s['shot']}  frames {s['first']}-{s['first']+s['frames']-1} ({s['frames']})  {s['name']}")
        lines = [t for t in (describe(g, [b[g] for b in part]) for g in LABELS) if t]
        print("\n".join(lines) or "    no subject in any frame")
        pairs = [(b["LEAD"], b["SECOND"]) for b in part if b["LEAD"] and b["SECOND"]]
        if pairs:
            gap = min(max(q[0]-p[2], p[0]-q[2]) for p, q in pairs)
            print(f"    LEAD to SECOND, smallest side gap {gap:.1f}" + (" (TOUCH OR OVERLAP)" if gap <= 0 else ""))
    expression = "+".join(f"eq(n\\,{f})" for f in sorted(set(frames)))
    # Repeat cells for shots shorter than three frames so rows stay aligned.
    inputs = folder / f".cells{tail}"
    shutil.rmtree(inputs, ignore_errors=True); inputs.mkdir()
    sp.run(["ffmpeg", "-v", "error", "-i", str(guide), "-vf", f"select={expression},scale=640:-1",
            "-fps_mode", "passthrough", str(inputs / "u%05d.png")], check=True)
    unique = sorted(set(frames))
    for n, f in enumerate(frames):
        shutil.copyfile(inputs / f"u{unique.index(f)+1:05d}.png", inputs / f"c{n:05d}.png")
    # At most five shots per sheet keeps each frame readable for a model.
    sheets = []
    for page, start in enumerate(range(0, len(shots), 5)):
        rows = min(5, len(shots) - start)
        sheet = folder / f"{film}{tail}-sheet{page+1 if len(shots) > 5 else ''}.png"
        sp.run(["ffmpeg", "-v", "error", "-y", "-start_number", str(start*3), "-i", str(inputs / "c%05d.png"),
                "-vf", f"tile=3x{rows}:padding=6:color=white", "-frames:v", "1", str(sheet)], check=True)
        sheets.append(sheet)
    shutil.rmtree(inputs)
    with open(folder / f"{film}{tail}-frames.csv", "w") as out:
        out.write("frame,group,left,top,right,bottom\n")
        for i, row in enumerate(boxes):
            for g, b in row.items():
                if b:
                    out.write(f"{base+i},{g}," + ",".join(f"{x:.2f}" for x in b) + "\n")
    print("Guide for the video model:", guide)
    for sheet in sheets:
        print("Look at:", sheet)


def main():
    cli = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    cli.add_argument("command", choices=("setup", "new", "check"))
    cli.add_argument("film", nargs="?")
    cli.add_argument("--shot", type=int)
    cli.add_argument("--kit", type=Path, help="kit folder, default ./cpp-motion-guide or the kit you are in")
    a = cli.parse_args()
    a.kit = a.kit or (Path(".") if Path("guide.py").is_file() and Path("engine").is_dir() else Path("cpp-motion-guide"))
    kit, env = a.kit.resolve(), environment()
    if a.command == "setup":
        return setup(kit, env)
    if not a.film:
        cli.error("name the film")
    if not (kit / "guide.py").is_file():
        sys.exit(f"No starter kit at {kit}. Run `motion.py setup` from the project folder first, or pass --kit.")
    if a.command == "new":
        return print(launcher(kit, env, "--new", a.film).strip())
    check(kit, env, a.film, a.shot)


if __name__ == "__main__":
    main()
