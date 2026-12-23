# Token efficiency benchmark

This directory contains preparation for issue [#42](https://github.com/warengonzaga/ai-video-editing-engine/issues/42), a narrow synthetic context pilot in [`context-study/`](context-study/README.md), a narrow editing pilot in [`editing-study/`](editing-study/README.md), and offline baseline parity/guard evidence in [`offline-parity/`](offline-parity/README.md). The context pilot compares editable overlay data against four rendered frames for a text-and-location question. The editing pilot is incomplete and does not establish equivalent full-task quality. Offline SSIM/audio checks cover simple baselines, not visible-GUI edits. No broad or end-to-end editing savings claim is supported.

The pilot's sanitized text records and reproduction source are included in `context-study/`. `node benchmarks/token-efficiency/context-study/verify-results.mjs` independently recomputes saved text responses' scores, token totals, rate estimates, source block hashes, and reservation without network access. Source media/frame bytes were not transferred, so their hashes and render cannot be verified locally.

## Arms and versions

The measured code arm is the published `aivee@0.5.0` package, invoked through `aivee timeline edit <timeline.json> <operation.json> <output.json>` and `aivee timeline validate <output.json>`. Pin the package integrity and runtime in the run record. Do not substitute the dev checkout. The GUI arm must use a visible Kdenlive window through the adapter contract in `gui-adapter.md`; project-file edits and hidden APIs are forbidden. Record exact Kdenlive, OS, resolution/scaling, adapter and tool versions.

The future end-to-end benchmark arms must start from byte-identical copies of the same baseline. Give them the identical system instruction, model snapshot, reasoning effort, and five prompts in `prompts.json`, in order. Each arm sees only its own state and results. Keep all failures and retries in the report. The separate context pilot in `context-study/` used three independent calls per condition and retains its incomplete calibration response; do not combine its findings with a GUI editing result.

## Usage and spend

The runner stores each raw Responses API response, including provider `usage` fields. It records provider input/output tokens and cached input when reported. Visual tokens and tool context are subsets of the provider input total; do not add them a second time. Unknown provider fields remain `null` with an explanation. The response endpoint does not return billing cost, so the runner labels any rate-derived dollar figure as an estimate, never actual spend. Confirm actual spend in the provider billing console.

The pilot requires explicit `--pilot`, `BENCHMARK_OPENAI_API_KEY` (or `OPENAI_API_KEY`), a verified `aivee@0.5.0` install, a frozen native project matching the JSON fixture, and a real GUI adapter. Dry-run makes no network calls. Before each request the runner reserves its configured worst-case input/output cost under a strict USD 2 maximum. It stops before exceeding that reserve. Redirects are rejected; error response bodies are omitted from logs. No API request or paid trial has run from this preparation session.

## Run

```sh
node scripts/benchmark-token-efficiency.mjs --dry-run
node scripts/benchmark-token-efficiency.mjs --pilot --gui-adapter http://127.0.0.1:4317
```

The second command is not runnable in the current environments: only the adapter contract exists, and CUA cannot connect to a local HTTP bridge or hand screenshot bytes to this process. It also requires the missing matching native baseline. It writes a timestamped run directory below `benchmarks/token-efficiency/runs/` only once those prerequisites exist. Never add credentials or private media to that directory or commit raw screenshots without review.

The current fixture is a deterministic JSON timeline fixture for CLI behavior. The available Kdenlive baseline is a different one-clip, 12-second project; it is not this fixture. Native Kdenlive project/media parity and independent rendered-output QA remain necessary before interpreting any measured pair as equivalent. The adapter must expose normalized timeline state for hard structural QA. Visual QA samples must be retained separately. Do not report savings unless both arms pass the equivalence rubric in `run-record.template.json`.

## QA and reporting

Require clip source/timeline boundaries within one project frame, track order and state, caption wording/style/timing, logo identity/placement, and audio gain within 0.1 dB/alignment within one frame. Capture actual render and compare fixed-frame samples. Count tool calls by type. Record active editing and render durations separately. Include every attempt and failure. Report raw pairs and descriptive statistics only after the approved repeated study; do not generalize from the wiring pilot.

## Additional pilot evidence

The editing pilot ledger and offline verifier are in `editing-study/`; its report documents a measured but incomplete two-task synthetic pilot, including the failed 3-second GUI attempt and QA mismatch. One successful 4-second duration check alone is not full quality parity. One HTTP 200 response lacked recoverable usage, so historical cost and compliance with the spend ceiling remain uncertified. The offline parity report independently describes baseline technical checks (SSIM 0.989066 and decoded audio correlation 0.999933 at 0 ms); its Kdenlive output was rendered with MLT, not the visible editor. That offline work made no API requests and provides no paid GUI measurement.

The later benchmark budget is $5 total, with a $4 operating ceiling and $1 held for unknown usage in the offline guard snapshot. This does not retroactively certify the earlier pilot's total usage. Image-bearing requests remained blocked by the missing validated image-token upper bound in that snapshot.

The latest unmatched trim attempt and its sanitized ledger/source/tests are preserved in [`editing-study/latest-unmatched/`](editing-study/latest-unmatched/README.md). Across 57 HTTP-success calls it records 658,324 input tokens (554,708 cached), 4,731 output tokens and $0.01827418 rate-estimated cost, plus one failed request with unknown usage. AIVEE passed the 4.000 s / 120-frame technical QA; the GUI arm's final 8.000 s and 3.946 s / 118-frame outputs failed. The separate earlier GUI render at 3.968 s / 119 frames recorded a 50 ms audio offset. The overall conservative bound is $1.23254163 under the $5 ceiling. There is no valid matched pair and no efficiency claim. The evidence ledger records 0 ms for the final 3.946 s render; the 50 ms offset belongs to an earlier attempt.
