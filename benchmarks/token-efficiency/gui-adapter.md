# Visible GUI adapter contract

The pilot requires a separately running adapter backed by an actual Kdenlive GUI session and screenshot/action tools. The adapter is not an editor simulator. It must refuse operations unless the Kdenlive window is visible and the user has loaded the supplied baseline copy.

No adapter implementation is included yet. The contract alone does not make the pilot runnable. In the available Cloud CUA environment, CUA cannot call a local HTTP bridge or transfer screenshot bytes to the local runner. A valid integration must provide both directions without changing or interpreting model actions: real screenshots must be supplied byte-for-byte as `input_image`, and exact tool actions/results must be returned. Do not substitute text descriptions or fabricated image/token counts.

The runner sends JSON POST requests to the configured origin:

- `POST /v1/session` body `{ "action":"start", "baseline":"<absolute path>", "width":1080,"height":1920,"fps":30 }`. Return `{ "sessionId":"...", "editor":"Kdenlive", "version":"...", "os":"...", "display":"...", "tools":[...] }`.
- `POST /v1/action` body `{ "sessionId":"...", "action":"inspect"|"screenshot"|"click"|"type"|"key"|"scroll"|"render", ... }`. Return `{ "result":..., "screenshot":"data:image/png;base64,..." }` when a screenshot was requested or returned by the real tool.
- `POST /v1/session` body `{ "action":"state", "sessionId":"..." }`. Return `{ "timeline": <normalized AIVEE schema JSON> }` from actual visible GUI state, verified by the adapter/operator. Never synthesize state from a planned action.
- `POST /v1/session` body `{ "action":"close", "sessionId":"..." }`.

Only the above explicit interaction actions are allowed. The model sees screenshots as image inputs and gets tool results exactly as returned. Log every action and screenshot dimensions. The adapter must not invoke shell, scripts, project-file edits, or hidden editor APIs. Its `state` response supports structural QA; an independent visual QA pass is still required. If no compliant adapter exists, stop: do not substitute a mocked GUI arm.
