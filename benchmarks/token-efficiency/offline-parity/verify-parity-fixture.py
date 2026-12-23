#!/usr/bin/env python3
"""Independent FFprobe/FFmpeg checks for a generated parity fixture."""

import json
import math
import re
import subprocess
import sys
import tempfile
from array import array
from pathlib import Path


FIXTURE = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parent / "parity-fixture-final"
REPORT = json.loads((FIXTURE / "fixture.json").read_text())
SOURCE = Path(REPORT["source"])
AIVEE = Path(REPORT["aiveeBaselineRender"])
KDENLIVE = Path(REPORT["kdenliveBaselineRender"])


def run(args):
    return subprocess.run([str(x) for x in args], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def probe(path):
    raw = run([
        "/usr/bin/ffprobe", "-v", "error", "-count_frames",
        "-show_entries", "format=duration:stream=codec_type,width,height,avg_frame_rate,nb_read_frames,sample_rate,channels,start_time,duration",
        "-of", "json", path,
    ]).stdout
    return json.loads(raw)


def mono_pcm(path):
    return run([
        "/usr/bin/ffmpeg", "-v", "error", "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "s16le", "-",
    ]).stdout


def correlation(a_bytes, b_bytes, offset_samples):
    a = array("h"); a.frombytes(a_bytes)
    b = array("h"); b.frombytes(b_bytes)
    i = max(0, offset_samples)
    j = max(0, -offset_samples)
    n = min(len(a) - i, len(b) - j)
    a = a[i:i + n:16]; b = b[j:j + n:16]
    n = min(len(a), len(b)); a = a[:n]; b = b[:n]
    ma = sum(a) / n; mb = sum(b) / n
    num = sum((x - ma) * (y - mb) for x, y in zip(a, b))
    den = math.sqrt(sum((x - ma) ** 2 for x in a) * sum((y - mb) ** 2 for y in b))
    return num / den if den else 0.0


def best_audio_match(a, b):
    # Search +/- 100 ms at 10 ms increments; this is coarse sync QA, not semantic listening.
    return max((correlation(a, b, offset), offset) for offset in range(-4800, 4801, 480))


def main():
    probes = {name: probe(path) for name, path in (("source", SOURCE), ("aivee", AIVEE), ("kdenlive", KDENLIVE))}
    for name, item in probes.items():
        video = next(s for s in item["streams"] if s["codec_type"] == "video")
        audio = next(s for s in item["streams"] if s["codec_type"] == "audio")
        assert video.get("nb_read_frames") == str(REPORT["expectedFrames"]), f"{name}: frame count mismatch"
        assert video.get("avg_frame_rate") == "30/1", f"{name}: frame rate mismatch"
        assert video.get("width") == 1080 and video.get("height") == 1920, f"{name}: dimensions mismatch"
        assert abs(float(item["format"]["duration"]) - 8.0) < 0.001, f"{name}: container duration mismatch"
        assert audio.get("sample_rate") == "48000", f"{name}: audio sample rate mismatch"

    ssim_result = run([
        "/usr/bin/ffmpeg", "-hide_banner", "-nostats", "-i", AIVEE, "-i", KDENLIVE,
        "-filter_complex", "[0:v]setpts=PTS-STARTPTS,format=yuv420p[v0];[1:v]setpts=PTS-STARTPTS,format=yuv420p[v1];[v0][v1]ssim",
        "-f", "null", "-",
    ])
    match = re.search(rb"SSIM Y:([0-9.]+).*?U:([0-9.]+).*?V:([0-9.]+).*?All:([0-9.]+)", ssim_result.stderr)
    assert match, "FFmpeg SSIM summary missing"
    ssim = {k: float(v) for k, v in zip(("Y", "U", "V", "All"), match.groups())}
    assert ssim["All"] >= 0.98, f"Video baseline similarity too low: {ssim['All']}"

    source_audio, aivee_audio, kdenlive_audio = (mono_pcm(p) for p in (SOURCE, AIVEE, KDENLIVE))
    audio_pairs = {}
    for left_name, left, right_name, right in (
        ("source", source_audio, "aivee", aivee_audio),
        ("source", source_audio, "kdenlive", kdenlive_audio),
        ("aivee", aivee_audio, "kdenlive", kdenlive_audio),
    ):
        corr, offset = best_audio_match(left, right)
        audio_pairs[f"{left_name}-vs-{right_name}"] = {"correlation": round(corr, 6), "offsetSeconds": offset / 48000}
        assert corr >= 0.98 and abs(offset) <= 480, f"Audio content/sync mismatch: {left_name} vs {right_name}: {corr}, {offset} samples"

    print(json.dumps({"fixture": REPORT["fixture"], "frameCount": REPORT["expectedFrames"], "durationsSeconds": {name: float(item["format"]["duration"]) for name, item in probes.items()}, "ssimAiveeVsKdenlive": ssim, "audioMatches": audio_pairs, "scope": "codec-decoded technical parity only; not editorial-semantic QA or visible GUI validation"}, indent=2))


if __name__ == "__main__":
    main()
