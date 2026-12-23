# Token efficiency benchmark

This directory contains preparation for issue [#42](https://github.com/warengonzaga/ai-video-editing-engine/issues/42), a narrow synthetic context pilot in [`context-study/`](context-study/README.md), a narrow editing pilot in [`editing-study/`](editing-study/README.md), and offline baseline parity/guard evidence in [`offline-parity/`](offline-parity/README.md). The context pilot compares editable overlay data against four rendered frames for a text-and-location question. The editing pilot is incomplete and does not establish equivalent full-task quality. Offline SSIM/audio checks cover simple baselines, not visible-GUI edits. No broad or end-to-end editing savings claim is supported.

The pilot's sanitized text records and reproduction source are included in `context-study/`. `node benchmarks/token-efficiency/context-study/verify-results.mjs` independently recomputes saved text responses' scores, token totals, rate estimates, source block hashes, and reservation without network access. Source media/frame bytes were not transferred, so their hashes and render cannot be verified locally.

## Arms and versions

The measured code arm is the published `aivee@0.5.0` package, invoked through `aivee timeline edit <timeline.json> <operation.json> <output.json>` and `aivee timeline validate <output.json>`. Pin the package integrity and runtime in the run record. Do not substitute the dev checkout. The GUI arm must use a visible Kdenlive window through the adapter contract in `gui-adapter.md`; project-file edits and hidden APIs are forbidden. Record exact Kdenlive, OS, resolution/scaling, adapter and tool versions.

The future end-to-end benchmark arms must start from byte-identical copies of the same baseline. Give them the identical system instruction, model snapshot, reasoning effort, and five prompts in `prompts.json`, in order. Each arm sees only its own state and results. Keep all failures and retries in the report. The separate context pilot in `context-study/` used three independent calls per condition and retains its incomplete calibration response; do not combine its findings with a GUI editing result.

## Usage and spend

Benchmark evidence records HTTP status, provider-reported input/output tokens, cached input where available, selected tool metadata, timing, and per-study QA. It omits raw Responses bodies, credentials, and screenshot payloads; screenshot digests/byte counts may be retained. Visual tokens and tool context are subsets of provider input totals and must not be added a second time. The Responses endpoint does not return billing cost, so rate-derived dollar figures are estimates, not actual spend. Confirm actual spend in the provider billing console.

The generic repository entrypoint is dry-run only and makes no network calls. The separately authorized paid studies used the per-study runners and budget guards documented under `editing-study/`; their evidence is summarized below. They use a $5 authorization ceiling with a $4 operating ceiling and a $1 unknown-usage reserve. Rate-derived costs are estimates, and one earlier HTTP 200 response still has unknown usage. No credentials or raw response bodies are committed here.

## Run

```sh
node scripts/benchmark-token-efficiency.mjs --dry-run
```

The generic script supports only the deterministic dry-run above. For measured-study reproduction, use the runner-specific instructions in `context-study/`, `editing-study/latest-unmatched/`, and `editing-study/mute-task/`. They require the separately provisioned published AIVEE package, generated synthetic fixture, and visible Kdenlive/Xvfb environment. Those source scripts and sanitized records are included; the media bytes and render outputs are not in this checkout. Do not commit credentials, private media, or raw screenshots.

The current fixture is a deterministic JSON timeline fixture for CLI behavior. The available Kdenlive baseline is a different one-clip, 12-second project; it is not this fixture. Native Kdenlive project/media parity and independent rendered-output QA remain necessary before interpreting any measured pair as equivalent. The adapter must expose normalized timeline state for hard structural QA. Visual QA samples must be retained separately. Do not report savings unless both arms pass the equivalence rubric in `run-record.template.json`.

## QA and reporting

Require clip source/timeline boundaries within one project frame, track order and state, caption wording/style/timing, logo identity/placement, and audio gain within 0.1 dB/alignment within one frame. Capture actual render and compare fixed-frame samples. Count tool calls by type. Record active editing and render durations separately. Include every attempt and failure. Report raw pairs and descriptive statistics only after the approved repeated study; do not generalize from the wiring pilot.

## Additional pilot evidence

The editing pilot ledger and offline verifier are in `editing-study/`; its report documents a measured but incomplete two-task synthetic pilot, including the failed 3-second GUI attempt and QA mismatch. One successful 4-second duration check alone is not full quality parity. One HTTP 200 response lacked recoverable usage, so historical cost and compliance with the spend ceiling remain uncertified. The offline parity report independently describes baseline technical checks (SSIM 0.989066 and decoded audio correlation 0.999933 at 0 ms); its Kdenlive output was rendered with MLT, not the visible editor. That offline work made no API requests and provides no paid GUI measurement.

The later benchmark budget is $5 total, with a $4 operating ceiling and $1 held for unknown usage in the offline guard snapshot. This does not retroactively certify the earlier pilot's total usage. Image-bearing requests remained blocked by the missing validated image-token upper bound in that snapshot.

## Narrow pilot observations

These are task-specific observations on synthetic fixtures, not general editing-efficiency results:

| Study | Narrow observation | Limit |
| --- | --- | --- |
| [Context lookup](context-study/README.md) | 96.19% fewer input tokens for a text/location lookup using editable overlay data versus sampled frames | One narrow lookup condition; not a GUI editing task |
| [Muted audio track](editing-study/mute-task/README.md) | 78.23% fewer input tokens, 77.76% fewer input-plus-output tokens, and 69.25% lower rate-estimated cost for the AIVEE arm | One synthetic task pair; QA passed in both arms, but no repeats or invoice billing data |
| [Trim attempt](editing-study/latest-unmatched/README.md) | No comparison claim | GUI outputs failed target-duration/frame QA; no valid matched pair |

The latest editing group combines the unmatched trim attempts and the mute task: 67 HTTP-success responses, 708,861 input tokens (588,045 cached), 5,267 output tokens, and $0.02059555 rate-estimated. The context study and the earlier 128-response editing pilot remain separate; the earlier pilot has one missing usage record. Across the three cohorts, their recorded rate estimates sum to $0.06605743 before unknown usage, not invoice-confirmed billing. The latest run's preregistered conservative known-plus-unresolved bound is $1.234863 under the $5 authorization; it is not an all-history bound because the separate 128-response pilot is not in that run's calculation. Historical unknown usage remains unknown. No broad savings, quality, or comparison with another editor is supported.
