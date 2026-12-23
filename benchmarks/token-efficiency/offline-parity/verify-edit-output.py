#!/usr/bin/env python3
"""Compare a rendered trim to the source prefix using FFprobe/FFmpeg only."""

import json
import math
import re
import subprocess
import sys
from array import array
from pathlib import Path


if len(sys.argv) != 4:
    raise SystemExit("usage: verify-edit-output.py SOURCE.mp4 RENDER.mp4 TARGET_SECONDS")
SOURCE, RENDER = Path(sys.argv[1]), Path(sys.argv[2])
TARGET = float(sys.argv[3])


def run(args):
    return subprocess.run([str(x) for x in args], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def probe(path):
    raw = run([
        "/usr/bin/ffprobe", "-v", "error", "-count_frames",
        "-show_entries", "format=duration:stream=codec_type,width,height,avg_frame_rate,nb_read_frames,sample_rate,start_time,duration",
        "-of", "json", path,
    ]).stdout
    return json.loads(raw)


def decode_audio(path, duration):
    return run([
        "/usr/bin/ffmpeg", "-v", "error", "-i", path, "-t", str(duration), "-map", "0:a:0?",
        "-ac", "1", "-ar", "48000", "-f", "s16le", "-",
    ]).stdout


def corr(a_bytes, b_bytes, offset):
    a = array("h"); a.frombytes(a_bytes)
    b = array("h"); b.frombytes(b_bytes)
    i = max(0, offset); j = max(0, -offset)
    n = min(len(a) - i, len(b) - j)
    a = a[i:i+n:16]; b = b[j:j+n:16]
    n = min(len(a), len(b)); a = a[:n]; b = b[:n]
    ma = sum(a) / n; mb = sum(b) / n
    num = sum((x-ma)*(y-mb) for x,y in zip(a,b))
    den = math.sqrt(sum((x-ma)**2 for x in a) * sum((y-mb)**2 for y in b))
    return num / den if den else 0.0


def main():
    errors = []
    source = probe(SOURCE)
    output = probe(RENDER)
    source_video = next((x for x in source["streams"] if x["codec_type"] == "video"), None)
    video = next((x for x in output["streams"] if x["codec_type"] == "video"), None)
    audio = next((x for x in output["streams"] if x["codec_type"] == "audio"), None)
    expected = round(TARGET * 30)
    if not video: errors.append("missing-video")
    else:
        if int(video.get("nb_read_frames", 0)) != expected: errors.append("frame-count")
        if video.get("width") != 1080 or video.get("height") != 1920 or video.get("avg_frame_rate") != "30/1": errors.append("video-format")
        if abs(float(video.get("start_time", 1)) ) > 0.001: errors.append("video-start")
    if not audio: errors.append("missing-audio")
    elif int(audio.get("sample_rate", 0)) != 48000: errors.append("audio-sample-rate")
    if abs(float(output["format"]["duration"]) - TARGET) > 1 / 30 + 0.001: errors.append("container-duration")

    ssim_result = run([
        "/usr/bin/ffmpeg", "-hide_banner", "-nostats", "-i", SOURCE, "-i", RENDER,
        "-filter_complex", f"[0:v]trim=duration={TARGET},setpts=PTS-STARTPTS,format=yuv420p[v0];[1:v]trim=duration={TARGET},setpts=PTS-STARTPTS,format=yuv420p[v1];[v0][v1]ssim",
        "-f", "null", "-",
    ])
    m = re.search(rb"SSIM Y:([0-9.]+).*?U:([0-9.]+).*?V:([0-9.]+).*?All:([0-9.]+)", ssim_result.stderr)
    ssim = {k: float(v) for k, v in zip(("Y", "U", "V", "All"), m.groups())} if m else None
    if not ssim: errors.append("ssim-unavailable")
    elif ssim["All"] < 0.98: errors.append("video-content-similarity")

    audio_match = None
    if audio:
        src = decode_audio(SOURCE, TARGET)
        out = decode_audio(RENDER, TARGET)
        # ±50 ms in 10 ms increments; a synthetic/source trim should peak at 0 ms.
        corr_value, offset = max((corr(src, out, step), step) for step in range(-2400, 2401, 480))
        audio_match = {"correlation": round(corr_value, 6), "offsetSeconds": offset / 48000}
        if corr_value < 0.98 or abs(offset) > 960: errors.append("audio-content-or-sync")

    print(json.dumps({
        "passed": not errors, "errors": errors, "targetSeconds": TARGET, "expectedFrames": expected,
        "actualDurationSeconds": float(output["format"]["duration"]),
        "actualVideoFrames": int(video.get("nb_read_frames", 0)) if video else None,
        "ssimAgainstSourcePrefix": ssim, "audioAgainstSourcePrefix": audio_match,
        "scope": "decoded media technical QA; it cannot assess whether the edit is artistically appropriate",
    }, indent=2))


if __name__ == "__main__":
    main()
