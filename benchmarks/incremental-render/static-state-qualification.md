# Phase 3 static PNG-state qualification

Incremental PNG cache filling can capture one representative frame for each certified static text state and expand those verified bytes across the project's absolute frame positions. The output path, span cache, frame order, PNG verification, and continuous fallback remain in use. The MP4 path stays continuous.

## Qualified profile

The formal profile is the existing 320×180, 360-frame, 30 fps fixture. Five fresh paired samples each ran one continuous warmup and these conditions: cold baseline, unchanged warm preview, then three successive local edits. Pair execution order was counterbalanced. The four-stage score includes cold baseline plus the three edits; warm is reported separately. Each pair compared all 360 frame PNG hashes.

| Sample | Continuous four-stage | Incremental four-stage | Paired savings | Cold / warm / edit 1 / edit 2 / edit 3 savings |
| ---: | ---: | ---: | ---: | --- |
| 1 | 192.8 s | 129.6 s | 63.2 s | 13.3 / 42.7 / 19.7 / 15.8 / 14.5 s |
| 2 | 198.7 s | 139.9 s | 58.8 s | 28.2 / 56.4 / 1.6 / 9.8 / 19.2 s |
| 3 | 194.9 s | 128.4 s | 66.5 s | 23.3 / 40.1 / 16.9 / 14.3 / 12.1 s |
| 4 | 192.3 s | 143.7 s | 48.5 s | 10.7 / 39.6 / 14.3 / 14.5 / 9.0 s |
| 5 | 209.2 s | 167.1 s | 42.0 s | 11.8 / 42.2 / 12.8 / **−5.3** / 22.8 s |

Savings are continuous time minus incremental time; the negative edit 2 value in sample 5 means that pair lost 5.3 seconds. The median paired four-stage saving is 58.8 seconds. All 25 corresponding frame comparisons matched. Warm reuse won 5/5, edit 1 won 5/5, edit 2 won 4/5, and edit 3 won 5/5. The sampled process-tree peak RSS by trial was 871, 872, 878, 878, and 900 MB. These are sampled process-tree peaks, not the runner parent's lifetime RSS.

The measured incremental physical exposures were four for cold fill, zero for a warm hit, and two for each local edit. Logical frame counters and repeat expansion are kept separate in the raw rows.

Raw per-render rows, pair order, frame hashes, counters, stage times, and memory samples: [`static-state-small-formal-raw.json`](static-state-small-formal-raw.json).

## Provisional portrait sample

One 1080×1920, 450-frame, 30 fps sample completed with exact frame hashes in all five conditions. The paired four-stage lane saved 288.0 seconds (474.0 s continuous, 186.1 s incremental); cold, warm, and all three edit pairs won. Its maximum sampled process-tree RSS was 947 MB. This is one feasibility sample, not qualification. It does not establish the five-trial portrait gate.

Raw provisional rows: [`static-state-portrait-450-provisional-raw.json`](static-state-portrait-450-provisional-raw.json).

## Remaining scope and gates

- The 30 fps small PNG profile passed its five-trial paired performance and parity gates.
- Portrait, long, and 30000/1001 profile qualification is not complete. One 1080×1920, 1,800-frame continuous warmup hit the benchmark’s existing 240-second render limit at frame 1,227, before any pair could be measured; the failure is preserved in [`static-state-portrait-1800-provisional-raw.json`](static-state-portrait-1800-provisional-raw.json). One 30000/1001 portrait 450-frame feasibility sample also completed with exact parity across all five conditions and won all five pairs. Its four-stage lane saved 258.6 s once (434.6 s continuous, 176.0 s incremental); sampled process-tree peak RSS was 909 MB. This remains one feasibility sample, not a five-trial qualification. Raw data: [`static-state-portrait-ntsc-450-provisional-raw.json`](static-state-portrait-ntsc-450-provisional-raw.json).
- Static-state representative capture does not establish MP4 picture-pipeline parity, PTS, audio synchronization, track mapping, or mix equivalence. MP4 and audio still use continuous rendering; a separate adapter is not ready for implementation based on this evidence.
- The independent ten-render parity test still exceeds its 180-second aggregate timeout in this environment. The instrumented run canceled the final NTSC range capture at the aggregate deadline; completed comparisons matched, but the suite gate remains unresolved.
- Studio 0.8.0's test-only synthetic draft preview and track-order evidence are in [`studio-v08-synthetic-draft-evidence.json`](studio-v08-synthetic-draft-evidence.json). Its tone is not narration. The normal approval command was not run, and approved final export remains blocked pending actual creator authorization.
