# Offline guard and baseline parity evidence

This directory preserves the sanitized source and report from the offline AIVEE guard and synthetic baseline parity preparation. No API request was made in this preparation. The runner source is evidence of an offline preflight implementation; it is not a completed paid-run harness for image-bearing Kdenlive turns. Its two machine-specific workspace roots were replaced with fixture-relative defaults and optional `AIVEE_PUBLISHED_CLI` / `AIVEE_XVFB_STAGE` overrides. No private workspace path or credential value is included.

## Reported baseline comparison

The report records deterministic synthetic media with 240 frames at 30 fps, 8.000 seconds, 1080×1920 video and mono 48 kHz audio. Reported common-frame AIVEE-to-Kdenlive SSIM was 0.989066. Decoded audio correlation was 0.999933 at 0 ms (source-to-Kdenlive and AIVEE-to-Kdenlive); source-to-AIVEE was 1.000000 at 0 ms. These figures describe technical baseline parity for a simple synthetic fixture. They do not demonstrate semantic editing quality or a successful visible-GUI edit. The Kdenlive baseline was rendered through MLT, and reopening/saving the regenerated project through the visible UI was not verified.

The offline guard rejected image/audio-bearing API requests because a validated model-specific image-token upper bound was unavailable. Therefore this artifact does not contain or enable a measured paid GUI comparison. It retains the previous paid editing pilot separately; its one missing response usage record means the historical spend ceiling could not be certified. Later paid trials require their own evidence and accounting.

## Verification

From this directory:

```sh
node --test safe-usage.test.mjs
node --check runner.mjs
node --check safe-usage.mjs
node --check media-qa.mjs
python3 -m py_compile generate-parity-fixture.py verify-parity-fixture.py verify-edit-output.py
```

The originating report records eight passing safe-usage tests and a dry run with no API requests. The exact source hashes are listed below; `runner.mjs` is the only source whose bytes were changed for path sanitization. The report markdown also replaces absolute workspace prefixes with `<fixture-root>` in its reproduction commands.

| File | SHA-256 |
| --- | --- |
| `runner.mjs` (sanitized) | `9e44ee0bd19127b8f9f34cfa05d4cab62be35af773a43c35e76c0ea0746da243` |
| `runner.mjs` (source before path-only sanitization) | `ffe8c99e4fc456eea205d9ead9672301c3db25329157be6b329404836aeff192` |
| `safe-usage.mjs` | `c02571010ba46247666e02c7890fd39921b64510423f5c0482dbf96d03d0362b` |
| `safe-usage.test.mjs` | `c9b62e43ef2af8eea87657c700aa86c85ad72c6fb208eb29a8267f3e38d60367` |
| `media-qa.mjs` | `60f4fa0fc9f949d183611cccd26e55b9d95075905f3b4e33ba424453aa3efeab` |
| `generate-parity-fixture.py` | `0cb1cfd113c9d9d236575cca6e79f114cc326650ca4d856f38f5636604c90526` |
| `verify-parity-fixture.py` | `7ef8f1323fb2f25bad4cca94b6c4c9c31711c984896eac904b98da8c13719275` |
| `verify-edit-output.py` | `47193c6b330986960ffa358025b631d65587f7aad422adcf2202531c0ae0efcf` |
| `OFFLINE-PREFLIGHT.md` (path-sanitized report) | `bac5b6a3458b3351e0bcfb7f4dfd8a5b9da0abf8d2fd00db15308826e89e4812` |
