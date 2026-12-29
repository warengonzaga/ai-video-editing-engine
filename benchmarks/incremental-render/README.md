# Incremental render benchmark

Run one sample at a time from the repository root. Each sample uses a fresh project/cache and serializes all browser renders. The JSON checkpoint is atomically replaced after every completed condition; rerunning an incomplete sample number replays that sample from the beginning and replaces its partial row.

```sh
NPM_CONFIG_CACHE=/workspace/.npm npx --yes bun@1.4.4 scripts/incremental-benchmark.mjs 1 benchmarks/incremental-render/raw-samples.json
NPM_CONFIG_CACHE=/workspace/.npm npx --yes bun@1.4.4 scripts/incremental-benchmark.mjs 2 benchmarks/incremental-render/raw-samples.json
```

The seven conditions are continuous baseline, cold cache, warm full hit, paired continuous and incremental one local edit, and paired continuous and incremental three cumulative local edits. The three edit sequence changes one title, then changes two more, so the final render captures the two newly changed spans and reuses the span already rendered for the first edit. Each output must contain 360 frames and match its corresponding continuous PNG bytes. The raw rows include wall time, peak process RSS, PNG count/bytes/hash, cache counters, and capture, validation, commit, assembly, and total stage times. The runner fails if cache counters do not show 360 cold captures, 360 warm reuses, 120 captured/240 reused frames for one local edit, or 240 captured/120 reused frames for the cumulative three-edit case.

Use at least five completed samples before treating the matrix as performance qualification. Compute paired medians and break-even from all recorded wall times; keep cache population cost in the amortized cost. The first sample currently checked in is exploratory and is not enough for a speed claim.
