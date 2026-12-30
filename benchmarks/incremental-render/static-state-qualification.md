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

## Remaining scope and gates

- A single direct 1080×1920, 1,800-frame, 30 fps continuous warmup completed with 1,800 PNGs in 229.5 seconds under the existing 240-second timeout. This is only a feasibility observation. The formal paired benchmark runner did not complete its first warmup under that same deadline, so it produced no paired lanes and the long profile remains unqualified. Its final completed capture progress was frame 1,343; raw failure and log: [`static-state-portrait-1800-sample1-raw.json`](static-state-portrait-1800-sample1-raw.json) and [`static-state-portrait-1800-sample1.log`](static-state-portrait-1800-sample1.log). A process-tree sampling experiment using `/proc/<pid>/task/<tid>/children` was rejected after this environment returned `ENOENT` for that path; its timeout rows are preserved separately and excluded from qualification. See the [long-profile summary](static-state-portrait-1800-qualification-summary.json) and the valid direct warmup record [`static-state-portrait-1800-warmup-retry.json`](static-state-portrait-1800-warmup-retry.json).
- Static-state representative capture does not establish MP4 picture-pipeline parity, PTS, audio synchronization, track mapping, or mix equivalence. A final producer/public capture diagnostic matched the untouched continuous video within each clock, but every producer JPEG differed from the public capture API JPEG at both 30 and 30000/1001. At the rational clock, repeated A-state output was also nondeterministic in public capture (six distinct hashes for six occurrences). This rejects public-capture-derived MP4 representative reuse. MP4 and audio remain continuous; no audio parity run was attempted after this failed picture gate. Detailed hashes and first-stage evidence: [`mp4-producer-capture-parity-rejection.json`](mp4-producer-capture-parity-rejection.json) and [`evidence/mp4-producer-public-capture-parity/`](evidence/mp4-producer-public-capture-parity/).
- The independent ten-render parity test timed out locally at its unchanged 180-second aggregate deadline, with the final NTSC range capture canceled and the completed comparisons matching. Exact-head Build Flow run [52597037154](https://github.com/warengonzaga/ai-video-editing-engine/actions/runs/52597037154) on source head `e8ea39d` passed the test in 29.64 seconds and reported 291 tests passed. CI for the later cache-hardening head is pending; the local timeout is not represented as a pass.
- Studio 0.8.0's test-only spoken draft fixture, offline narration, generated SFX, requested sidechain ducking, preview, contact sheet, and stream probe are in [`evidence/studio-spoken-draft/manifest.json`](evidence/studio-spoken-draft/manifest.json). The preview has H.264 video plus stereo AAC audio; the generated timeline contains one voice-to-SFX sidechain and mastering configuration. Studio still marks the storyboard unapproved, and its status command did not register the externally located preview as a completed preview stage. No approval command or final export was run. Approved-final compatibility remains unverified and requires actual creator authorization for the fixture.
- Review hardening now rejects unexpected files in a cache entry and rejects linked cache-parent paths before creating anything through them. The store regression tests cover both cases; `node --test test/incremental-store.test.mjs` passed 3/3 after the fixes. The long-profile sampling experiment was reverted when the required process-tree child list was unavailable, so its 100 ms sampler and memory scope remain unchanged.
- The parent has authorized Phase 3 PNG-only scope with continuous MP4/audio fallback. Overall qualification remains incomplete because the 1,800-frame profile has no complete paired trials and the final post-hardening exact-head CI run is pending.
