# AIVEE vs Kdenlive editing pilot

This is a small troubleshooting pilot, not a fair repeated benchmark. It does not support broad editing-efficiency claims.

## Measured outcome

| Arm | Task 1: trim to 4 s | Task 2: revise to 3 s |
| --- | --- | --- |
| AIVEE CLI (`aivee@0.5.0`) | 4.000 s, H.264/AAC; duration passed | 3.000 s, H.264/AAC; duration passed |
| Kdenlive UI (24.12.3) | 4.010 s, H.264/AAC; passed 0.1 s duration tolerance | Attempts 3.946, 3.712, 3.370 s; target failed |

The frozen baseline renders differed (AIVEE 8.000 s; Kdenlive 7.936 s), limiting pair comparability. The selected successful outputs were reported as 1080x1920, 30 fps, 120 frames. Common-interval video SSIM was 0.986351; this is a similarity measure, not proof of semantic or project equivalence. Audio QA failed to establish equivalence: decoded-sample correlation was 0.427302 at zero offset and 0.431707 at the best offset within +/-100 ms. No listening or semantic audio QA was performed.

## Usage and budget

The sanitized ledger reports 128 HTTP 200 responses, 127 with persisted usage: 1,427,353 input tokens, 1,167,543 cached input, and 10,148 output. At configured rates, persisted usage estimates to $0.04273043. Including the earlier context pilot estimate gives $0.04546188 known estimated spend. These are rate estimates, not invoice charges.

One HTTP 200 (Kdenlive task 2, request 18) has no persisted usage or response body because it exceeded the runner's reservation envelope. Thus total cost and compliance with the authorized $5 ceiling cannot be certified. No more calls were made after the guard.

## Evidence and provenance

This summary transcribes the sanitized Pages supplied with the pilot: [raw ledger](https://chatgpt.com/space/page_5ed90b5e964c8191941cbc93f9d78c61), [runner source](https://chatgpt.com/space/page_d7043a0b5ed48191af88872535c8a447), and [per-arm totals, fixture hashes and offline QA](https://chatgpt.com/space/page_5d88070688048191901ee54a58d67c67). Reported successful output hashes: AIVEE 4 s `53cca7e14b1c4d19d729d4bb22490022f1d95c8afa5428bab115fada7dee285e`; Kdenlive 4 s `17e33ce2d8ce665725949ea061e65a9fc855e57a3774b1b013e650c1ffaa9553`; best failed GUI revision `9fe4c42a6867f6247627e5078248fa4185e1f747524aa35e35703e1d85f89702`. Hashes and media metrics are reported by the source Pages and were not independently recomputed from media bytes in this checkout.

`ledger.json` is the sanitized transfer of the ledger block with the private absolute workspace prefix replaced by `<fixture-root>` (SHA-256 `bb5bc911d625f44e19098ebc75ee9177f77c27936ff7da288db9e4138f03c42b`). `runner-original.mjs` has the two corresponding absolute runner paths replaced with `<published-aivee-cli-path>` and `<isolated-xvfb-stage>` (SHA-256 `cef52fb780ea83165d39766c572bf032f263d20e3e37f3c2f3838696ad50929f`). These are narrow path-only transformations; the runner is not byte-identical to its source Page (reported original SHA-256 `d0c5e4ffafeac7fdbe48e479f2f4096ca2117e75b2e8caa7803421ec759820b1`). Tool arguments, observed QA, numeric usage, and run hashes were retained.

Only synthetic media was used. The media/project pre-existed; no historical fixture-generation command was found. The native runner and source media bytes are not present in this checkout, so the exact run and hashes cannot be reproduced here. Early attempts also involved repeated inspections, protocol/adapter corrections, and a GUI render retry; the source ledger reports these calls in its usage totals.

## Remaining acceptance work

- Recover and retain usage for the envelope-rejected response, then independently audit cap accounting.
- Freeze byte-identical starting states and matching duration/timebase assumptions.
- Fix the successive GUI revision path and verify exact target duration.
- Establish video, audio-content and A/V-sync equivalence with independent QA.
- Complete the requested task suite and repeated paired trials before making general claims.
