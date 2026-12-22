# Token efficiency benchmark (preparation)

This folder prepares issue [#42](https://github.com/warengonzaga/ai-video-editing-engine/issues/42). It contains deterministic, synthetic timeline fixtures only. It does **not** run an agent, call a model, render video, or produce benchmark measurements. Run the measured study only after the featuring Reel is published and the benchmark is approved.

## Pinned setup

- AIVEE source: `dev` at `a257275afa096afb92089076f5a07db3f53cadc2` (2026-12-22 checkout); package metadata currently says `0.1.0`. This is newer than tag `v0.5.0` (`963a98ab6d653ab747e814785d391c83bb9589fc`), so use the `dev` commit and record it exactly.
- Node.js: project requirement is `>=22`; repository package manager is Bun `1.4.4`. The preparation runtime is Node.js `v24.22.3`; Bun is unavailable here. Record exact installed versions for both arms in the study.
- GUI baseline: record editor name/build, OS, display dimensions, agent harness/version, model/provider/version, and enabled UI tools. Do not claim equivalence if any are unavailable.
- Fixtures are generated synthetic project JSON, with no source media. They verify command behavior only; use identical licensed source assets in both study arms after approval.

## Dry-run

From the repository root, run `node scripts/benchmark-token-efficiency.mjs --dry-run`. This validates the task manifest, exact prompts, both arm instructions, and deterministic expected edit results. It writes no files and reports no token/time savings. The check runs with Node built-ins and the repository's AIVEE timeline modules.

## Matched protocol

For each matched sequence, begin both arms from the same immutable source project and asset hashes. Give each arm the exact `prompts.json` user prompt in order, carrying each accepted result into the next revision. Use the same model snapshot, system/developer instructions, temperature, context window, and maximum tool budget; save their literal values and hashes in the run record. The AIVEE arm uses `baseline.json`'s AIVEE instructions and CLI commands. The GUI arm uses its GUI instructions and equivalent visible editor actions; capture tool schemas, screenshots returned to the model, and all return text. Do not let either arm inspect the other arm's output.

The five steps cover clip move/trim, caption wording, BGM volume, logo replacement, and a multi-track change. For each prompt, carry the previous accepted project forward as the next step's initial state. Save every model request, response, tool call, and tool result. Rejected attempts and retries remain in the denominator. Run at least five matched pairs per task, randomized by arm order; report each raw run, failures, and median plus min/max across successful runs. Report failure rate separately. Keep setup and verification calls in totals.

Count model input and output tokens from provider usage records, splitting cached and uncached input when the provider reports it. Visual tokens and tool-returned context are subsets of provider totals, not additional tokens to sum; retain provider raw usage payloads and separately annotate context origin when exposed. If a provider does not expose a field, record `null` and the reason. Record actual model cost only from provider-reported usage/pricing. Count tool calls by type. Record wall time separately for active editing, preview/render, and final render; record render hardware and settings. Never convert media bytes or render CPU/GPU time into model tokens.

QA equivalence is checked against a shared rubric: clip source and timeline frame boundaries (within one project frame), track membership/order/state, caption text/style and timing, logo asset identity/placement, audio gain within 0.1 dB and alignment within one frame, and visual similarity on the same fixed frame samples. Require all hard checks to pass before counting a pair as equivalent; include the exact QA artifacts and thresholds. A full render's time is reported separately and is not evidence of context savings.

## Run record

Copy `run-record.template.json` for each arm/run. Keep raw JSONL events and provider usage exports alongside it, one directory per matched pair. Use `null` for unreported fields; never fill them with estimates. The only current fixture outputs are deterministic expected JSON and dry-run pass/fail.
