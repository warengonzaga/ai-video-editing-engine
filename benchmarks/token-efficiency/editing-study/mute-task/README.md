# Narrow synthetic mute task

This single pre-registered task is the first valid matched AIVEE-versus-visible-Kdenlive pair in this evidence set. Both arms used the same synthetic 8-second source and task, pinned `gpt-6-luna` at low reasoning, and the same independent video/mute acceptance criteria. AIVEE 0.5.0 used the CLI arm; Kdenlive 24.12.3 used actual GUI screenshots and mouse/key actions. The ten-request ceiling was reached before a final model text acknowledgment, so acknowledgment is unverified; the runner independently completed and persisted output QA for both rendered files. The exact task is recorded in `preregistration.json`: mute A1, preserve both clip positions and the full 8-second video.

| Arm | Requests | Input | Cached input | Output | Rate-estimated cost | Output QA |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| AIVEE 0.5.0 CLI | 5 | 9,034 | 5,405 | 258 | $0.00054595 | 8.000 s, 240 frames, 1080×1920, 30 fps, SSIM 0.989257; audio stream absent |
| Kdenlive 24.12.3 GUI | 5 | 41,503 | 27,932 | 278 | $0.00177542 | 8.000 s, 240 frames, 1080×1920, 30 fps, SSIM 0.993639; AAC 48 kHz, 8 s, reported −240 dBFS RMS (the verifier floor for digital silence) |

Both passed the pre-registered rendered-media QA for video duration/frame count/SSIM and inaudible audio: the AIVEE renderer omits audio when its track is muted, while the Kdenlive render retained silent AAC. The saved AIVEE timeline record also preserves both clips at their original positions. The GUI evidence independently verifies rendered frames and audio silence, but contains no native timeline-state readback for Kdenlive; structural clip-position parity is therefore not independently verified. The outputs are not byte-identical. The reported −240 dBFS is the verifier's measurement floor for silence (it clamps RMS to 1e−12 before taking log10). For this single synthetic mute task, AIVEE used 78.23% fewer input tokens, 77.76% fewer input-plus-output tokens, and had 69.25% lower rate-estimated cost. This is a narrow observation, not a general claim about editing workflows, semantic quality, or Dropcut. There was one task, no repeats, and no direct cost invoice data.

The ten Responses calls reported 50,537 input tokens (33,337 cached), 536 output tokens, and $0.00232137 rate-estimated cost. Aggregate API response time was 6.319 s for AIVEE and 8.979 s for the GUI; render durations are reported separately above. Each arm generated five calls. Recorded render durations were 39.934 s for AIVEE and 19.764 s for Kdenlive; these are render times, not full editing-session times. `ledger.json` preserves all provider usage, calls, timing, QA and local artifact hashes. `runner.mjs` and `verify-mute-output.py` preserve the run harness and independent media QA source. `verify-mute.mjs` checks the per-arm token/cost totals, QA contract, savings arithmetic, and reconciles the prior trim attempts with this task.

## Reconciled cohorts

The latest editing group combines the previous unmatched trim attempts and this mute task: **67 HTTP-success responses**, 708,861 input tokens (588,045 cached), 5,267 output tokens, and $0.02059555 rate-estimated. The trim group's 57 responses and one pre-HTTP failure remain separately documented at `../latest-unmatched/`. The new mute task added ten HTTP-success responses. The latest run's pre-registered conservative known-plus-unresolved bound is $1.234863 against the $5 authorization; it is not invoice-confirmed.

The earlier context study remains separate: 12 calls across calibration and confirmation, 62,346 input / 50,035 cached / 2,000 output tokens, and $0.00273145 rate-estimated; the confirmation comparison had 96.19% fewer input tokens for its narrow overlay-data-versus-frame lookup task. The earlier editing pilot is separate too: 128 HTTP 200 responses, 127 recorded usages, 1,427,353 input / 1,167,543 cached / 10,148 output tokens, and $0.04273043 rate-estimated; one HTTP 200 usage record remains missing. The sum of the three cohorts’ recorded rate estimates is $0.06605743, before any unknown usage, and is not invoice-confirmed. The $1.234863 bound is the latest run’s recorded bound, not a lifetime total; it does not add that separate 128-response editing cohort. Do not add a cohort cost to a recorded bound if the bound already carries that prior estimate. Historical unknown usage remains unknown.

## Provenance and local verification limits

The source Page contains the full pre-registration, fixture metadata, sanitized raw ledger, runner and QA source. The run used AIVEE 0.5.0 and Kdenlive 24.12.3 with the same synthetic source hash and task text. The per-arm totals and media acceptance are independently checked from the ledger by `verify-mute.mjs`; this local verifier does not replace the recorded FFmpeg/FFprobe QA against unavailable media bytes. The page-reported fixture/render SHA-256 values are retained in `fixture.json` and `ledger.json`, but the synthetic media and rendered MP4s were not transferred into this checkout. This local session can parse and cross-check the ledger and run its included QA implementation against media if those files are provisioned; it cannot independently recompute video SSIM or audio RMS from missing media.

Before commit, the absolute private workspace prefix was replaced with `<fixture-root>` in `fixture.json` (six occurrences), `ledger.json` (20), and the runner's two CLI/stage defaults. The runner uses environment overrides for those paths. The JSON records remain parseable; the numerical usage, QA, hashes, and selected tool calls were not changed.

| File | Source SHA-256 | Committed SHA-256 |
| --- | --- | --- |
| `preregistration.json` | `79d9017e38a21a05f4a0d8602c6645b051c189b73ba1c62eb435a9e95241f6a5` | `79d9017e38a21a05f4a0d8602c6645b051c189b73ba1c62eb435a9e95241f6a5` |
| `fixture.json` | `3c11716d47189595dd9b96c094165068d6bb71b9d42bb3ed9163bc5e373895a9` | `16dfdc72e5b26e9eeead6f5ebbba7da3a6833231f443e39ebd9d17a215ea91ac` |
| `ledger.json` | `97534dd518ef16795584a29983a975cfd339edcba8f00914334d1e6605d26d40` | `86043a942b17a0ffb495e32061116cb9ae5405275e4615fe1b37bfe6fb5202da` |
| `runner.mjs` | `ef222a420168413601ea211e2c7ab90d65491a57f2bca9bd70901c252cdabb39` | `048cc110dc4c370f4f9ac3e2345ecf02210c62db5c55efe2c0dec453ad1041d9` |
| `verify-mute-output.py` | `63f68f5117f1ecf0fbfbf9f0f9f16be89fd0d09430059c1e2d5cf42b16222a71` | `63f68f5117f1ecf0fbfbf9f0f9f16be89fd0d09430059c1e2d5cf42b16222a71` |
| `safe-usage.mjs` | `9bd963426eeaf01c1e0d8ca0ff1bb74d27e9501b60b154b41d97110ab326baac` | `9bd963426eeaf01c1e0d8ca0ff1bb74d27e9501b60b154b41d97110ab326baac` |
| `safe-usage.test.mjs` | `402787c866dff25405fd9b30196066b17df5f42b18a055d47c2e4aca00a64d69` | `402787c866dff25405fd9b30196066b17df5f42b18a055d47c2e4aca00a64d69` |
| `media-qa.mjs` | `60f4fa0fc9f949d183611cccd26e55b9d95075905f3b4e33ba424453aa3efeab` | `60f4fa0fc9f949d183611cccd26e55b9d95075905f3b4e33ba424453aa3efeab` |

## Checks

```sh
node benchmarks/token-efficiency/editing-study/mute-task/verify-mute.mjs
node --test benchmarks/token-efficiency/editing-study/latest-unmatched/safe-usage.test.mjs
node --check benchmarks/token-efficiency/editing-study/mute-task/runner.mjs
PYTHONPYCACHEPREFIX="$(mktemp -d)" python3 -m py_compile \
  benchmarks/token-efficiency/editing-study/mute-task/verify-mute-output.py
```

These checks make no network or model calls.
