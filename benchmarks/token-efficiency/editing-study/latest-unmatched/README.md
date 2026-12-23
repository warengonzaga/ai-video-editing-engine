# Latest unmatched GUI pilot attempt

This is the latest evidence from the synthetic 4-second trim attempt. It did not produce a valid matched pair. In the final 20-request run, the AIVEE arm passed its technical QA at 4.000 seconds and 120 frames. The visible Kdenlive arm first rendered the full 8 seconds (240 frames), then 3.946 seconds (118 frames); both failed the four-second/frame-count QA. The final render's source-prefix audio report records 0 ms offset and 0.997044 correlation. An earlier attempt in the same evidence has a 3.968-second, 119-frame render with 50 ms audio offset. Do not merge those observations into one render result.

Across the 57 HTTP-success responses in all recorded attempts, provider usage sums to 658,324 input tokens, including 554,708 cached, and 4,731 output tokens. At the stated Standard rates this is an estimated $0.01827418, not invoice-confirmed spend. There was one request failure before an HTTP response, with unknown usage. In that final run, AIVEE used 4 calls (9,506 input / 4,980 cached / 131 output; estimated $0.00056790) and Kdenlive used 16 calls (375,345 input / 331,334 cached / 1,313 output; estimated $0.00837094). The final run reached its 20-request ceiling. Its known plus unresolved conservative upper bound is $1.23254163 under the authorized $5 ceiling. It is not a completed matched benchmark and supports no claim that either arm is more token-efficient.

`pilot-ledger.json` preserves the sanitized run structure, provider usage, actions and QA results. `verify-pilot.mjs` independently recomputes totals and asserts the final attempt's failure state. `runner-original.mjs`, `safe-usage.mjs`, and `safe-usage.test.mjs` are the source and ten offline tests from the same snapshot. `generate-parity-fixture.py`, `verify-edit-output.py`, and `media-qa.mjs` preserve the synthetic fixture and technical QA implementation. Rendered video/media bytes were not included, so this checkout cannot independently reproduce the reported measured output hashes or frame QA.

## Provenance and sanitization

The evidence JSON text read from the source Page, with a final newline, was 131,605 bytes and matched the supplied SHA-256 `b51e4b155fbb36feea2271bad7be861aee2d84cedabc12eb90f999f8d9664d5c`. Before committing, 39 occurrences of the absolute private workspace prefix were replaced with `<fixture-root>`; the sanitized `pilot-ledger.json` SHA-256 is `da11369fef4f97293b5ed59fe93206c2836bf7dfe545e1f13e1152b7374bd903`. The runner's two absolute CLI/stage paths were replaced with optional environment overrides and fixture-relative defaults; source hash `aeb77db5516fcd96ebaed9116288b356ba2a1384a921f537f601fc9d396120c4`, sanitized hash `b92a4f776e76c68c8b57dace43d7cd7d271f53a1e43d52688d5f994568e5fe5f`. Those are path-only changes. The remaining source/test/fixture files were transferred unchanged from the Pages. No credential value, authorization header, or raw HTTP body is present. The copied runner source is retained for provenance; running it still requires the separately provisioned published AIVEE CLI, frozen fixture, and authenticated visible Kdenlive/Xvfb stage. Those media bytes and editor session are not in this checkout.

## Checks

```sh
node benchmarks/token-efficiency/editing-study/latest-unmatched/verify-pilot.mjs
node --test benchmarks/token-efficiency/editing-study/latest-unmatched/safe-usage.test.mjs
node --check benchmarks/token-efficiency/editing-study/latest-unmatched/runner-original.mjs
PYTHONPYCACHEPREFIX="$(mktemp -d)" python3 -m py_compile \
  benchmarks/token-efficiency/editing-study/latest-unmatched/generate-parity-fixture.py \
  benchmarks/token-efficiency/editing-study/latest-unmatched/verify-edit-output.py
```

No API call is made by these checks. The image-bearing runner now uses an explicit 1,050,000-token context bound for conservative reservation; the execution still failed to meet the 4-second GUI QA within its 20-request ceiling.
