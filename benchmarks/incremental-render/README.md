# Incremental render benchmark

`raw-samples.json` contains the first two exploratory, fixed-order runs. In that older matrix, the first title edit was previewed once, then edits 2 and 3 were applied together and previewed once. Those rows are labeled `legacy-batched-exploratory`; do not pool them with the sequential matrix below. Their memory field is the Node runner process's lifetime high-water RSS. It excludes Chromium child processes and is not a per-case measurement.

The corrected paired matrix uses the edit sequence baseline → edit 1 → edit 2 → edit 3. It pairs a continuous render with the corresponding incremental render at every stage, including cold baseline and warm full hit. Each pair alternates run order by sample number: even samples run continuous first; odd samples run incremental first. The edit lane updates one title per preview, and the next incremental preview reuses the prior cache.

Run samples 2 through 5 one at a time from the repository root. Each sample uses a fresh project/cache and serializes all browser renders. The checkpoint is atomically replaced after each render. Rerunning an incomplete sample number replays that sample from the beginning and replaces its partial row.

```sh
NPM_CONFIG_CACHE=/workspace/.npm npx --yes bun@1.4.4 scripts/incremental-benchmark.mjs 2 benchmarks/incremental-render/sequential-raw-samples.json
NPM_CONFIG_CACHE=/workspace/.npm npx --yes bun@1.4.4 scripts/incremental-benchmark.mjs 3 benchmarks/incremental-render/sequential-raw-samples.json
NPM_CONFIG_CACHE=/workspace/.npm npx --yes bun@1.4.4 scripts/incremental-benchmark.mjs 4 benchmarks/incremental-render/sequential-raw-samples.json
NPM_CONFIG_CACHE=/workspace/.npm npx --yes bun@1.4.4 scripts/incremental-benchmark.mjs 5 benchmarks/incremental-render/sequential-raw-samples.json
```

The paired matrix has ten renders per sample: continuous and incremental cold baseline, continuous and incremental warm baseline, then matched continuous/incremental renders after each of three successive local edits. Each output must contain 360 frames and match its paired continuous PNG bytes. Cache counters must show 360 cold captures, 360 warm reuses, and one 120-frame span captured per successive edit. Raw rows record wall time, output hashes/counts/bytes, cache counters, and cache validation, capture, commit, assembly, and total stage times. The RSS field is explicitly labeled as the benchmark runner's lifetime maximum; it does not claim process-tree or per-case memory.

The end-to-end comparison sums continuous baseline plus edits 1–3 against incremental cold baseline plus edits 1–3. The separate warm-full-hit pair is reported but excluded from that first-render-and-edit-lane sum. Compare each pair and the lane totals; do not claim an incremental MP4 result from these PNG measurements.

## Corrected paired results

Samples 2–5 completed with all five stage pairs matching continuous PNG bytes and the expected cache counters. Pair order alternated by sample: 2 and 4 were continuous-first; 3 and 5 were incremental-first. Values below are medians across the four samples; full per-render results, hashes, cache counters, stage timings, and RSS values are in `sequential-raw-samples.json`.

| Stage | Continuous (s) | Incremental (s) | Incremental minus continuous (s) |
| --- | ---: | ---: | ---: |
| Cold baseline | 37.9 | 87.6 | +50.2 |
| Warm full hit | 39.5 | 5.7 | -33.3 |
| Edit 1 | 38.8 | 29.9 | -8.9 |
| Edit 2 | 38.7 | 33.2 | -5.5 |
| Edit 3 | 34.7 | 35.5 | -1.0 |

The median end-to-end lane was 156.0 seconds continuous and 184.2 seconds incremental, a 34.4 second incremental penalty. Per-sample penalties ranged from 10.2 to 51.2 seconds. The cold incremental capture stage alone had a 79.1 second median (about 93% of its 84.4 second internal total); validation and assembly were about 2.9 and 0.6 seconds. Three successive edits did not recover the cold-start cost. This benchmark does not qualify incremental MP4; MP4 remains on continuous rendering.

## Cold cache fill candidate

To reduce repeated browser starts on a fully cold cache, the candidate renders the complete PNG sequence once with the continuous renderer, then commits those exact frames into the existing per-span cache. Partial misses still capture only their dirty spans. Warm hits, cache identity, cache validation, and interrupted span recovery use the existing paths. This strategy is recorded as `continuous-cache-fill`; it does not change incremental eligibility or qualify MP4.

The first candidate trial passed all five parity pairs and cache-counter gates. Its four-stage lane was 135.0 seconds continuous vs. 148.1 seconds incremental (+13.1 seconds); cold was 53.7 vs. 33.4 seconds (+20.2 seconds), compared with a four-trial median cold penalty of 50.2 seconds in the previous range-per-span implementation. This single candidate sample is exploratory; four more paired samples are needed before deciding whether to retain it.

Run the candidate matrix one sample at a time:

```sh
NPM_CONFIG_CACHE=/workspace/.npm npx --yes bun@1.4.4 scripts/incremental-benchmark.mjs 1 benchmarks/incremental-render/cache-fill-raw-samples.json
NPM_CONFIG_CACHE=/workspace/.npm npx --yes bun@1.4.4 scripts/incremental-benchmark.mjs 2 benchmarks/incremental-render/cache-fill-raw-samples.json
NPM_CONFIG_CACHE=/workspace/.npm npx --yes bun@1.4.4 scripts/incremental-benchmark.mjs 3 benchmarks/incremental-render/cache-fill-raw-samples.json
NPM_CONFIG_CACHE=/workspace/.npm npx --yes bun@1.4.4 scripts/incremental-benchmark.mjs 4 benchmarks/incremental-render/cache-fill-raw-samples.json
NPM_CONFIG_CACHE=/workspace/.npm npx --yes bun@1.4.4 scripts/incremental-benchmark.mjs 5 benchmarks/incremental-render/cache-fill-raw-samples.json
```
