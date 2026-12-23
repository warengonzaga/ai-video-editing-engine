# Synthetic overlay context pilot

This is the text-only, sanitized reproduction record for the narrow synthetic context pilot described by the source handoff. It compares AIVEE timeline data with four rendered frames for reading a title overlay. It is not a GUI-agent benchmark and does not measure editing effort, render savings, or general video understanding. Issue #42's matched GUI editing and broader revision criteria remain unmet.

Published code package: `aivee@0.5.0`. The npm registry's reported tarball integrity matched the raw evidence: `sha512-q2QrOG4kuFw0HIYHBL2UcQ6XzRtl9LDz2IAKfQ/nC2caOT6hgHC83wDcOfn+EcRhGOzYflrPgmE3cjedSxAZcg==`.

## Files

- `study.json`: sample manifest and scoring key. The exact `timeline.json` and `meta.json` are at `../video-projects/paired-context-pilot/`, matching the original reproduction runner's project path.
- `results-confirmatory.json` and `results-calibration-truncated.json`: all twelve sanitized response records, token usage, output text, per-item scores, estimated cost, timing, and cap settings. The first calibration code output is incomplete at its 250-token cap and is retained as a failure.
- `raw-evidence-page.md` and `source-block-checks.json`: text export and all 39 exact Page blocks with native IDs/hashes. The offline verifier checks each block's UTF-8 SHA-256 against the source Page hash.
- `source-hashes.json`: reported asset/ZIP/report hashes with explicit local verification status. The absent media bytes mean asset, render and archive hashes are **not** locally verified.
- `run-original.mjs`: exact text reproduction runner source. It reads the original synthetic camera/audio assets, renders/extracts frames, and can call the Responses API when run without `--dry-run` and `BENCHMARK_OPENAI_API_KEY` is set. Do not use it for networked execution as part of this task.
- `verify-results.mjs`: offline verifier for recorded response usage, rate calculations, score details, aggregate totals, and reservation arithmetic. It makes no network calls and does not require the media files.

Run the offline check from the repository root:

```sh
node benchmarks/token-efficiency/context-study/verify-results.mjs
```

## Reported confirmatory result

Three requests per arm, same system instruction/question/output schema, `gpt-6-luna`, low reasoning effort. Each response scored four timestamped samples, so each arm has 12/12 exact text-and-region fields across repeats.

| Arm | Input | Cached input | Output | Exact fields | Rate-derived cost |
| --- | ---: | ---: | ---: | ---: | ---: |
| Editable timeline code | 1,143 | 0 | 639 | 12/12 | $0.00043380 |
| Four rendered frames | 30,030 | 30,021 | 285 | 12/12 | $0.00044361 |

The code condition used 96.1938% fewer provider-reported input tokens in this one text-overlay lookup. Confirmatory API latency was 1.689–2.529 s for code and 1.376–1.714 s for frames; it excludes render and extraction time. The estimated cost difference was $0.00000981 across three calls, which is small; nearly all frame input was cached. Rates used were $0.10/M uncached input, $0.01/M cached input, and $0.50/M output. These are usage-derived estimates, not billing-console charges.

Calibration: six requests with a 250-token output cap; one code response was truncated, five completed. Confirmation: six requests with an 800-token cap; all completed. Across both sets: 12 HTTP 200 responses, 62,346 input / 50,035 cached / 2,000 output tokens, and $0.00273145 estimated cost. The $0.02825404 reservation is calibration estimate ($0.00185404) plus six confirmation reservations at $0.0044 each (40K input / 800 output per request). No retries were reported.

## Reproduction limits

The media bytes are intentionally not included. The Page records source camera/audio, MP4 render, and JPEG frame hashes, but this checkout cannot verify those file hashes or rerender the exact frames. The handoff reports ZIP SHA-256 `7de4198389b3c2d1e82a9956044e273db34b9ee6a5198e6294f1310f58f5b384`; that full archive hash was **not** verified locally. `verify-results.mjs` verifies the supplied text records and recalculates scores from the saved response text and answer key only. It is not independent visual QA.

The original runner retains its source paths from the borrowed study directory. Its timeline/meta project files are reconstructed at the expected sibling path, but the source camera/audio and four frame files are absent. Full render/replay would require recovering those media bytes and validating their hashes; the offline saved-response audit above is complete without them.
