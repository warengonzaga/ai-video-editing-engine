# Frame proof

Use `qa proof` for local PNG evidence of exact frames on a short Engine
timeline. Set `HYPERFRAMES_BROWSER_PATH` to an installed Chromium executable.
Use a new output directory outside the source project.

```sh
aivee qa proof ./project ./after.json ./evidence ./options.json ./before.json
```

The before timeline is optional and uses the same project snapshot. The API
is `createFrameProof(project, after, output, options, { before, signal })`.

```json
{
  "frames": [0, 15, 30],
  "crop": { "x": 32, "y": 20, "width": 320, "height": 200 },
  "contactSheet": true,
  "replayFrames": [30, 15, 0, 15, 30],
  "trustedSceneDigests": []
}
```

- `frames` contains 1–16 distinct zero-based project frames. Stills and
  contact sheet cells appear in ascending order.
- `crop` is an optional integer rectangle in output pixels, measured from
  the top left. The proof retains the full still alongside each crop.
- `contactSheet` adds a thumbnail grid for each revision.
- `replayFrames` optionally lists up to 24 requests from `frames`, including
  repeats and out-of-order requests. Each request opens a separate one-frame
  range capture. The manifest compares its decoded RGBA pixels against
  the matching continuous capture. A difference sets `passed: false` and
  exits 1 while retaining the evidence. With no replay requests, `passed`
  records successful artifact generation and makes no repeatability claim.
- `trustedSceneDigests` uses the same scene approvals as timeline rendering.

The project duration must align to whole frames. Each revision is limited to
300 frames and 250 million capture pixels. The command takes a local project
snapshot, captures a silent continuous PNG sequence with the draft profile,
and saves the requested evidence. Audio is outside the scope of frame proof.
Existing renders, dependency directories, and render caches are excluded.
Projects with linked input files are unsupported. Use materialized local
inputs with no external render dependencies for a reproducible proof.

`manifest.json` schema version 1 records rational FPS, frame indexes,
timestamps, timeline and project SHA-256 identities, runtime versions and
the Chromium binary digest. Each PNG has a file SHA-256 and a decoded RGBA
SHA-256. A before timeline adds paired pixel hashes and a change flag for
every selected frame. The file appears after all artifacts are written.

Treat pixel equality as evidence for the captured frames in the recorded
environment. Browser builds, fonts, platform libraries, GPU behavior,
and authored composition dependencies can differ across devices. Range
capture can also disagree with continuous output. Review mismatches and
inspect the stills before relying on the result. A proof does not validate
the codecs, audio, or timing of an exported video.
