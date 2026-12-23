#!/usr/bin/env python3
"""Build a tiny synthetic 8 s AIVEE/Kdenlive starting-project pair."""

import hashlib
import json
import os
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path


ROOT = Path(__file__).resolve().parent
PARENT = ROOT.parent
CLI = PARENT / "published-aivee-0.5.0/package/src/cli.mjs"
STARTER = PARENT / "aivee-project/kdenlive-starter.kdenlive"
OUT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "parity-fixture-final2"
SOURCE = OUT / "assets/camera.mp4"


def run(args, cwd=None, env=None):
    subprocess.run([str(x) for x in args], cwd=cwd, check=True, env=env)


def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    if OUT.exists() and any(OUT.iterdir()):
        raise SystemExit(f"Output path already exists and is nonempty: {OUT}; choose a fresh path.")
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "assets").mkdir(exist_ok=True)
    (OUT / "aivee").mkdir(exist_ok=True)
    (OUT / "kdenlive").mkdir(exist_ok=True)

    # Fixed synthetic picture and two tones; no external media or network input.
    run([
        "/usr/bin/ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", "testsrc2=size=1080x1920:rate=30:duration=8",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=8",
        "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000:duration=8",
        "-filter_complex", "[1:a][2:a]amix=inputs=2:duration=shortest:normalize=0,volume=0.5[aout]",
        "-map", "0:v:0", "-map", "[aout]", "-frames:v", "240", "-t", "8",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
        "-x264-params", "threads=1:scenecut=0", "-c:a", "aac", "-b:a", "128k",
        "-ar", "48000", "-ac", "1", "-map_metadata", "-1", SOURCE,
    ])

    # Use the published AIVEE CLI to create/register the project and verify its timeline.
    aivee_project = OUT / "aivee/project"
    run(["node", CLI, "project", "create", "parity-fixture", "1080x1920", "30", "8", "--fit", "contain"], cwd=OUT / "aivee")
    aivee_project = OUT / "aivee/video-projects/parity-fixture"
    run(["node", CLI, "asset", "register", aivee_project, SOURCE, "camera"])
    timeline_path = aivee_project / "timeline.json"
    timeline = json.loads(timeline_path.read_text())
    video = next(track for track in timeline["tracks"] if track["id"] == "video-main")
    audio = next(track for track in timeline["tracks"] if track["id"] == "audio-main")
    video["clips"] = [{"id": "camera-main", "assetId": "camera", "timelineStart": 0, "sourceIn": 0, "sourceOut": 8, "durationSeconds": 8}]
    audio["clips"] = [{"id": "camera-audio", "assetId": "camera", "timelineStart": 0, "sourceIn": 0, "sourceOut": 8, "durationSeconds": 8, "audioStreamIndex": 0}]
    timeline_path.write_text(json.dumps(timeline, indent=2) + "\n")
    run(["node", CLI, "timeline", "validate", timeline_path])
    env = os.environ.copy()
    for key in ("XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR"):
        target = OUT / "xdg" / key.lower()
        target.mkdir(parents=True, exist_ok=True)
        env[key] = str(target)
    env["HYPERFRAMES_CACHE_DIR"] = str(OUT / "cache")
    env["HYPERFRAMES_BROWSER_PATH"] = "/usr/bin/chromium"
    run(["node", CLI, "timeline", "render", aivee_project, timeline_path, OUT / "aivee/baseline.mp4", "standard"], env=env)

    # Derive a native Kdenlive project from the already-openable starter; keep its
    # vertical-HD profile and linked camera video/audio tracks, but trim the timeline
    # to the same 240 frames and point both tracks at the generated source.
    tree = ET.parse(STARTER)
    root = tree.getroot()
    root.set("root", str(OUT / "kdenlive"))
    for element in root.iter():
        if element.get("out") == "00:00:11.967":
            element.set("out", "00:00:07.967")
        if element.get("out") == "00:00:12.000":
            element.set("out", "00:00:07.967")
        if element.tag == "property" and element.get("name") == "resource" and (element.text or "").endswith("assets/camera.mp4"):
            element.text = str(SOURCE)
        if element.tag == "property" and element.get("name") == "length" and (element.text or "").strip() == "360":
            element.text = "240"
        if element.tag == "property" and element.get("name") in {"kdenlive:duration", "kdenlive:maxduration"} and (element.text or "").strip() in {"00:00:12.000", "360"}:
            element.text = "00:00:08.000" if element.get("name") == "kdenlive:duration" else "240"
        if element.tag == "property" and element.get("name") == "kdenlive:file_size":
            element.text = str(SOURCE.stat().st_size)
    kdenlive_path = OUT / "kdenlive/baseline.kdenlive"
    tree.write(kdenlive_path, encoding="utf-8", xml_declaration=True)
    kdenlive_render = OUT / "kdenlive/baseline.mp4"
    run([
        "/usr/bin/melt", kdenlive_path, "-consumer", f"avformat:{kdenlive_render}",
        "vcodec=libx264", "acodec=aac", "crf=18", "preset=veryfast", "real_time=-1",
    ])

    report = {
        "fixture": "deterministic-synthetic-8s-v1",
        "generator": str(Path(__file__).resolve()),
        "source": str(SOURCE),
        "sourceSha256": sha(SOURCE),
        "aiveeTimeline": str(timeline_path),
        "aiveeTimelineSha256": sha(timeline_path),
        "kdenliveProject": str(kdenlive_path),
        "kdenliveProjectSha256": sha(kdenlive_path),
        "aiveeBaselineRender": str(OUT / "aivee/baseline.mp4"),
        "aiveeBaselineRenderSha256": sha(OUT / "aivee/baseline.mp4"),
        "kdenliveBaselineRender": str(kdenlive_render),
        "kdenliveBaselineRenderSha256": sha(kdenlive_render),
        "expectedFrames": 240,
        "expectedAudio": "mono, 48000 Hz, mixed 440 Hz + 660 Hz tones, 8 seconds",
        "seed": "fixed FFmpeg lavfi generators; no random source",
    }
    (OUT / "fixture.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
