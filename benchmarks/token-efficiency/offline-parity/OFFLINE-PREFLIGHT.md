# Offline preflight for the AIVEE editing pilot

This work was performed offline. No model request was sent and the API credential was not used.

## Safe usage accounting

`runner.mjs` now persists normalized provider usage immediately after parsing every JSON HTTP response, before testing the reservation. It records status, elapsed time, request byte count, usage, derived rate estimate, reservation bounds, screenshot hash/size, and allowlisted function-call names/arguments. It does not persist headers, response bodies, message text, reasoning, encrypted reasoning, or credential values. A valid error JSON body can therefore still yield a usage record; a non-JSON or missing-usage response is recorded as unknown and stops without retry.

Preflight uses a conservative UTF-8 request-body byte upper bound plus 4,096 structural-token allowance, cumulative request bytes for the Responses chain, and exact output-token counts from prior responses. Text requests above the 50,000-token bound fail before networking. `max_output_tokens` stays set to 1,500 and is checked against returned usage. Requests containing image/audio inputs fail closed because there is no validated model-specific input-token upper bound for the active model and screenshot detail. This intentionally blocks Kdenlive screenshot requests until that bound is established.

The new operating ceiling is $4, with $1 reserved for the earlier response whose usage was not persisted, under the user’s $5 total ceiling. Reservation is per request and uses the all-uncached input rate plus the enforced output maximum. It is not a provider-side hard cap, but its request-context estimate is byte-based for text and rejects multimodal payloads.

## Deterministic synthetic fixture

Create both native starting projects and baseline renders with:

```sh
python3 generate-parity-fixture.py <fixture-root>/editing-study/parity-fixture-rerun
python3 verify-parity-fixture.py <fixture-root>/editing-study/parity-fixture-rerun
python3 verify-edit-output.py \
  <fixture-root>/editing-study/parity-fixture-rerun/assets/camera.mp4 \
  <fixture-root>/editing-study/parity-fixture-rerun/aivee/baseline.mp4 8
python3 verify-edit-output.py \
  <fixture-root>/editing-study/parity-fixture-rerun/assets/camera.mp4 \
  <fixture-root>/editing-study/parity-fixture-rerun/kdenlive/baseline.mp4 8
AIVEE_EDITING_FIXTURE=<fixture-root>/editing-study/parity-fixture-rerun node runner.mjs --dry-run
```

The generator uses fixed FFmpeg lavfi test pattern and 440/660 Hz tone inputs, then creates an AIVEE 0.5.0 project using the published CLI and a vertical 1080×1920 30 fps Kdenlive native project derived from the saved Kdenlive starter. Both baseline timelines use source frames 0–239 and the same source audio. The script refuses to overwrite a non-empty destination. For a fresh output folder, point the runner at it with `AIVEE_EDITING_FIXTURE=<folder>`.

Verified output under `parity-fixture-final2`:

- Source SHA-256: `b8ffcd556d9f1b57a9c4620bd1df6fee04a7c43a40ecbff62ce70d96f57d2393`; 240 video frames, 8.000 s, mono 48 kHz audio.

- AIVEE baseline SHA-256: `cc4005ad3cf958cca8122fea5fb437ec94f0b34e1778ecfbfd235e08cbb1e4b7`; 240 frames, 8.000 s.

- Kdenlive baseline SHA-256: `f2384bc22f356e14a65721c05ec656c211e5341b5dc6f044c1312b95e0e58cc2`; 240 frames, 8.000 s.

- AIVEE vs Kdenlive common-frame SSIM: Y 0.994031, U 0.988938, V 0.969335, All 0.989066.

- Decoded audio correlation: source vs AIVEE 1.000000 at 0 ms; source vs Kdenlive 0.999933 at 0 ms; AIVEE vs Kdenlive 0.999933 at 0 ms.

- Source-prefix independent QA passed for both renders; output includes exact frame count and duration, video SSIM, and audio correlation.

Kdenlive was rendered using the system MLT `melt` command from the generated native `.kdenlive` file, not through its visible UI. The MLT command emitted missing headless `qtblend`/timestamp warnings but completed with 240 frames and the technical parity checks above. Opening/saving this regenerated project in the visible Kdenlive app remains unverified. This technical check does not establish that the requested edit is artistically correct.

## Bounded visible GUI action protocol

The model sees only current screenshots and can ask for one visible action at a time: click, drag, allowlisted key, or short single-line text. Coordinates are restricted to the 1920×1080 screenshot; typed text is at most 240 characters. The runner captures and attaches the next screenshot automatically, so there is no screenshot action. It saves with Ctrl+S and renders through Kdenlive’s visible Project → Render menu; Ctrl+Return was removed because it previously opened a marker/guide dialog.

`verify-edit-output.py` independently checks each proposed 4 s or 3 s render against the first source seconds: exact 30 fps frame count, dimensions, duration, 48 kHz audio presence, SSIM, and decoded audio correlation/alignment. The runner does not accept model completion unless that technical QA passes. Screenshots are still rejected by API preflight until model-specific image-token bounds are available.

## Checks run

```sh
node --test safe-usage.test.mjs
node --check runner.mjs
node --check safe-usage.mjs
node --check media-qa.mjs
python3 -m py_compile generate-parity-fixture.py verify-parity-fixture.py verify-edit-output.py
node runner.mjs --dry-run
```

The Node suite has 8 passing cases, including persisting over-reservation input and output usage before refusing the request, unknown-usage handling, image-input fail-closed behavior, and independent render QA detection. The dry run returned an $1.57773145 theoretical full-100-request reserve including the prior estimate and $1 uncertainty reserve (below the $4 operating ceiling); it sent no API request. Because multimodal requests are rejected before networking, it does not authorize a new paid run.

``
