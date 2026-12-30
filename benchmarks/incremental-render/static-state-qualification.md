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

## Portrait and fractional-rate qualification

The 1080×1920, 450-frame, 30 fps portrait profile completed five independent, counterbalanced paired trials under the unchanged 240-second per-render deadline. All 25 corresponding PNG output comparisons were exact. Median four-stage incremental-minus-continuous time was −195.7 seconds; end-to-end savings were positive in 5/5 trials. Cold won 4/5, warm 5/5, and each of edits 1–3 won 5/5. The measured medians were −2.8 seconds cold, −89.7 seconds warm, and −66.5 / −61.1 / −47.5 seconds for edits 1–3. This qualifies the static PNG portrait profile at 30 fps.

The same 1080×1920, 450-frame profile at 30000/1001 completed five independent, counterbalanced paired trials. All 25 output comparisons were exact. Median four-stage incremental-minus-continuous time was −102.7 seconds; end-to-end savings were positive 5/5. Cold won 4/5, warm 5/5, edit 1 4/5, edit 2 5/5, and edit 3 4/5. Median per-stage deltas were −35.6 / −83.2 / −43.4 / −54.7 / −39.3 seconds. This qualifies the static PNG portrait profile at 30000/1001.

Raw paired samples and summaries: [`static-state-portrait-450-qualification-summary.json`](static-state-portrait-450-qualification-summary.json) and [`static-state-portrait-ntsc-450-qualification-summary.json`](static-state-portrait-ntsc-450-qualification-summary.json). Individual raw rows are listed inside each summary. Earlier provisional files are retained as historical evidence and are not included in these aggregates.

## 1,800-frame portrait and rational-rate qualification

The bounded static PNG cold-fill candidate completed the required paired matrix on the standard GitHub Actions `ubuntu-latest` runner. The exact code head was `7cf59e347dfbe1772bfee577af9e6cbd076dcaad`; benchmark run [52680505357](https://github.com/warengonzaga/ai-video-editing-engine/actions/runs/52680505357) passed both jobs. Each profile used five fresh counterbalanced paired samples, one continuous warmup per sample, one worker, and the unchanged 240-second per-render timeout. No lanes were pooled.

All 25 stage pairs per profile produced 1,800 frames and passed the runner's per-frame PNG SHA-256 comparison. Each stage also had identical whole-sequence hashes. Cold fill rebuilt 1,800 logical frames from four physical exposures and expanded 1,796 repeats. The warm full hit used zero physical exposures. Each of the three sequential local edits rebuilt 120 logical frames from two physical exposures and expanded 118 repeats. Cold, warm, and each edit won 5/5 trials in both profiles.

| Profile | Cold delta | Warm delta | Edit 1 delta | Edit 2 delta | Edit 3 delta | Median four-stage savings | Per-trial four-stage savings |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1080×1920, 1800 frames, 30 fps | −0.463 s | −2.718 s | −0.970 s | −1.044 s | −1.029 s | 3.467 s | 4.359, 4.813, 3.457, 3.402, 3.467 s |
| 1080×1920, 1800 frames, 30000/1001 fps | −0.627 s | −3.119 s | −1.299 s | −1.363 s | −1.365 s | 4.639 s | 4.570, 4.441, 4.639, 4.951, 4.645 s |

Stage deltas are incremental minus continuous; four-stage savings are the positive continuous-minus-incremental total for cold plus edits 1–3, excluding warm. Median lane times and incremental validation/capture/commit/assembly medians are in [the 30 fps summary](static-state-portrait-1800-qualification-summary.json) and [the rational-rate summary](static-state-portrait-ntsc-1800-qualification-summary.json). Full raw artifacts (`phase3-coldfill-portrait-1800` and `phase3-coldfill-portrait-ntsc-1800`) remain attached to run 52680505357 through 2027-01-06.

The earlier formal long-profile attempt is retained as historical evidence: it timed out in warmup at 240 seconds after frame 1,343. A separate 229.5-second continuous warmup and two process-tree sampling attempts were also historical or excluded observations. None was pooled with the final candidate's 10 completed paired trials. The earlier raw failure and logs remain available under the paths listed in both summaries.

## Remaining scope and gates

- Static-state representative capture does not establish MP4 picture-pipeline parity, PTS, audio synchronization, track mapping, or mix equivalence. The producer/public capture diagnostic found differing JPEG bytes at both rates and nondeterministic repeated A-state public captures at 30000/1001. This rejects public-capture-derived MP4 reuse. MP4 and audio remain continuous; no audio parity run followed the failed picture gate. Evidence: [`mp4-producer-capture-parity-rejection.json`](mp4-producer-capture-parity-rejection.json) and [`evidence/mp4-producer-public-capture-parity/`](evidence/mp4-producer-public-capture-parity/).
- A local ten-render parity attempt exceeded its unchanged 180-second aggregate deadline at NTSC. The exact implementation head passed the same test in the final [Build Flow run 52681293311](https://github.com/warengonzaga/ai-video-editing-engine/actions/runs/52681293311), including Validate (22), full tests, coverage, build, and Package flow. The earlier run 52597037154 on `e8ea39d` remains historical evidence only.
- Studio 0.8.0's test-only spoken draft, offline narration, generated SFX, sidechain ducking, preview, contact sheet, and stream probe are documented in [`evidence/studio-spoken-draft/manifest.json`](evidence/studio-spoken-draft/manifest.json). The preview has H.264 video and stereo AAC; the generated timeline contains one voice-to-SFX sidechain and mastering configuration. Studio still marks the storyboard unapproved, and its status command did not register the externally located preview as a completed preview stage. No approval command or final export was run. Approved-final compatibility still requires actual creator authorization for the fixture.
- Cache hardening rejects unexpected files in an entry and linked cache-parent paths before creating anything through them. Store regressions passed 3/3; exact-head Build Flow passed on `7cf59e3`.
- Phase 3 remains scoped to qualified static PNG profiles with continuous MP4/audio fallback. The 1,800-frame profile is now qualified; Studio approved-final compatibility remains unverified pending creator approval.
