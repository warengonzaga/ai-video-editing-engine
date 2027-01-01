---
navTitle: Frame proof and QA
order: 3
---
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

## Scene contact checks

`sceneContacts` is an optional proof extension for one selected `scene3d`
occurrence. Keep the request in the external options file. It samples actual
named Three.js `Object3D` points after each draw, using each point's world
transform and the camera matrices from that same draw. It checks every frame in
each declared half-open interval, even when the selected still list is shorter.
It does not change the timeline or scene descriptor.

An optional scene rig can declare named local landmarks on its joints. Those
landmarks are created as ordinary Three.js objects in each occurrence and can
be referenced by `sceneContacts` by their exact object names. The rig contract
does not imply decoded-pixel visibility or general collision detection; use the
contact report's stated coverage and limits.

The `timeline plan-motion` command can emit a `sceneContacts` request for the
planted portions of a generated motion. Run that request through `qa proof` to
measure the actual post-control transforms. Planner diagnostics only check its
analytic forward kinematics; they do not replace rendered contact proof. Walk
support intervals exclude each foot's swing. Run flight frames are not marked
as planted contacts.

```json
{
  "frames": [4, 8, 10, 11, 12],
  "replayFrames": [11, 8, 4, 8],
  "contactSheet": true,
  "trustedSceneDigests": ["<current digest from scene inspect>"],
  "sceneContacts": {
    "schemaVersion": 1,
    "trackId": "overlay-main",
    "clipId": "shot",
    "landmarks": [
      { "id": "heel", "object": "heel", "point": [0, 0, 0] },
      { "id": "palm", "object": "palm", "point": [0, 0, 0] },
      { "id": "grip", "object": "handle", "point": [0.2, 0, 0] }
    ],
    "contacts": [
      { "id": "plant", "startFrame": 4, "endFrameExclusive": 12,
        "points": ["heel"], "maxWorldError": 0.01, "maxDriftPx": 2,
        "requireInFrame": true },
      { "id": "grip", "startFrame": 4, "endFrameExclusive": 12,
        "points": ["palm"], "target": "grip",
        "expectedRelativeQuaternion": [0, 0, 0, 1], "maxAngleDegrees": 5,
        "maxWorldError": 0.01, "maxDriftPx": 2, "requireInFrame": true }
    ]
  }
}
```

Landmark names resolve by exact, unique `Object3D.name` traversal within the
chosen occurrence; `point` is in that object's local coordinates. A plant
freezes its declared points at the interval start. A grip compares its one
point to a moving target point in world space. Its optional quaternion threshold
checks target-relative orientation independently from position. Use different
target offsets for separate handles.

The report records per-frame world error, screen drift, visibility and reason
codes, first failure, worst measured frame, interval coverage, source time,
camera matrices and sampler version. Screen drift projects expected and actual
world points through the same current camera, so camera motion alone does not
count as contact slip. Selected stills keep their decoded RGBA hashes and range
replays separately; `decodedFrameProofs` links a sampled contact frame to those
pixel hashes. Unselected worst frames are suggested proof frames and are not
silently added to the caller's still list.

`passed: true` means all requested contact frames were measurable and within
their thresholds. A measured threshold violation is `false`. Missing, hidden,
clipped, behind-camera, ambiguous or unsupported observations make required
coverage incomplete (`null`); the overall proof exits 1 for either `false` or
incomplete contact coverage. Optional named blocker objects may be listed in
`blockers`; the ray test is only an authored opaque-mesh approximation. A
transparent or ambiguous blocker is reported unsupported. Neither frustum nor
ray checks claim that a point is visible in decoded pixels. This does not
provide collision detection, mesh penetration checks, or general IK.

For a deliberately failing example, keep the request above but move `heel`
0.10 world units at project frame 8. The report identifies frame 8, measures
about 0.10 world units and, for a parallel camera at depth 4 with this canvas,
about 5.43 px of drift. Fix the authored motion and rerun the proof; do not
raise the threshold to hide the planted slip.

The CLI retains evidence and exits 1 on a contact violation, incomplete
required coverage, or decoded replay mismatch. This geometry pass samples only
the selected occurrence. It assumes authored object names and does not infer
hand shapes, bones, or contact intent from rendered pixels.

## Decoded scene subject checks

`sceneSubjects` measures after-revision full-resolution PNG pixels around declared
native scene landmarks. Keep its request in the existing external proof
options file. Supply an explicit inclusive 8-bit sRGB mask for visibility,
silhouette shape, and framing checks; the engine does not detect faces or
choose colors for you. Luminance checks linearize sRGB before calculating
relative luminance. A named landmark and region only define where the proof
looks. The reported pixel measurements come from the actual decoded final
output PNG, including composited overlays.

```json
{
  "frames": [4, 8, 12, 16],
  "replayFrames": [16, 8, 4, 8],
  "contactSheet": true,
  "trustedSceneDigests": ["<current digest from scene inspect>"],
  "sceneSubjects": {
    "schemaVersion": 1,
    "trackId": "overlay-main",
    "clipId": "portrait-shot",
    "landmarks": [
      { "id": "head", "object": "headCenter", "point": [0, 0, 0] },
      { "id": "rim", "object": "rimSample", "point": [0, 0, 0] },
      { "id": "cheek", "object": "cheekSample", "point": [0, 0, 0] }
    ],
    "regions": [
      { "id": "face", "anchor": "head", "widthPx": 100, "heightPx": 110,
        "mask": { "minRGB": [10, 60, 80], "maxRGB": [100, 230, 255] }, "minPixels": 1200 },
      { "id": "rim", "anchor": "rim", "widthPx": 12, "heightPx": 12 },
      { "id": "skin", "anchor": "cheek", "widthPx": 12, "heightPx": 12 }
    ],
    "checks": [
      { "id": "face-visible", "type": "visibility", "region": "face", "minPixels": 1200 },
      { "id": "head-shape", "type": "aspect-ratio", "region": "face", "min": 0.72, "max": 0.88 },
      { "id": "safe-frame", "type": "framing", "region": "face",
        "inside": { "unit": "fraction", "x": 0.1, "y": 0.08, "width": 0.8, "height": 0.84 } },
      { "id": "rim-light", "type": "luminance-ratio", "region": "rim", "reference": "skin", "min": 1.2 }
    ]
  }
}
```

Regions can use a projected landmark plus integer pixel dimensions, or a fixed
output-space `rect`. A color-mask region measures its connected foreground
component at the projected landmark, or the largest component when one is
unambiguous. Ambiguous, hidden, clipped, or missing regions are unobservable;
they are not reported as zero-error passes. Unsupported animated 2D placement,
rotation, opacity, or masking on the selected scene occurrence is rejected.
Landmark-centered rectangles round their top-left output pixel to the nearest
integer; fixed rectangles include every pixel touched by their resolved
rectangle. Each request is bounded to 16 selected frames, 16 regions, 32
checks, 1 million pixels per region, and 16 million region pixels total.
Unrelated overlay content remains in the decoded PNG, so it can cover a
declared subject region and cause the corresponding check to fail.

The report includes selected PNG file and decoded-pixel hashes, camera samples,
check thresholds, measurements, coverage, replay links, and an
`evidenceSha256` binding. Pass a recorded digest as `expectedEvidenceSha256`
to reject stale pixels or scene inputs. A measured violation is `false`;
missing required observations are `null`. Same-colored occluders may be
indistinguishable from the requested mask. These checks do not infer arbitrary
subjects, validate physical lighting, or establish general occlusion.

## Camera paths and motion checks

`sceneCamera` checks actual rendered camera poses over one half-open interval
of up to 300 project frames. It records world position, quaternion, field of
view and focus distance, then measures world speed, acceleration, jerk and
angular speed. Set all four finite nonnegative limits. Intentional move ranges
may replace individual limits and require a reason; original and applied
limits remain in the report. High speed is never inferred to be a cut.

```json
{
  "frames": [2, 8, 16, 17, 18],
  "replayFrames": [8, 17],
  "contactSheet": true,
  "trustedSceneDigests": ["<current digest from scene inspect>"],
  "sceneCamera": {
    "schemaVersion": 1,
    "trackId": "overlay-main",
    "clipId": "tracking-shot",
    "startFrame": 2,
    "endFrameExclusive": 20,
    "limits": {
      "maxSpeed": 8,
      "maxAcceleration": 40,
      "maxJerk": 300,
      "maxAngularSpeedDegrees": 120
    },
    "intentionalMoves": [
      { "startFrame": 12, "endFrameExclusive": 16,
        "reason": "Deliberate whip pan", "maxAngularSpeedDegrees": 360 }
    ]
  }
}
```

For a legacy camera, `cutFrames` may annotate known cuts in the request. With
an authored camera path, cuts come from its keyframes and supplied annotations
must agree. Derivatives reset at cuts. The report gives per-frame measurements,
units, thresholds, earliest worst frames, cuts, intentional ranges, coverage
and selected PNG links. Up to three preceding frames provide derivative
context for an interval that starts mid-shot. Suggested proof frames are not
silently added to the selected stills. Geometry-seek repeats are separate from
decoded PNG range replay checks. If only one is requested, the manifest does
not claim parity for the other.

A passing example is the request above when all measured values stay under
their limits and required frames are observable. For a failing example, use
the same request with `maxSpeed: 0.1` on a camera that moves at 1 world unit
per second. The report marks the speed violation and its project frame; fix
the camera path or choose an explicitly justified move interval. Raising a
limit solely to suppress a reported issue hides the evidence.

Camera path authoring is documented in [native scene usage](usage.md#scene-controls-and-keyframes).
`focusDistance` is captured as camera state and drives depth of field only when
the selected occurrence has explicit `scene3d.post.depthOfField` settings.
Motion diagnostics do not establish subject
visibility, composition quality or decoded-pixel framing, and do not include
an automatic smoothing or collision solver.

## Native scene post-processing

An occurrence can opt in to one native Three.js color/depth target and a
deterministic fullscreen pass with `scene3d.post`. It supports bounded depth
of field, short-range screen-space contact shading, depth-aware bloom, and
screen-space light shafts from an authored world point. With no active effect
or with `post: null`, capture uses the existing direct `renderer.render`
path. Camera `focusDistance` alone does not change the image.

Use `set-scene-post` through `editTimeline` and inspect its revision-bound
review plan before applying. Frame Proof can compare disabled and enabled
renders with `sceneSubjects`; those measurements are decoded PNG evidence.
Depth effects are strongest on opaque depth-writing geometry and authored
cutouts. Glass, custom depth shaders, intersecting translucent layers and
physical volumetric behavior are not established by this pass. Targets are
RGBA8 with a 16-million-pixel ceiling per capture; Bloom and shafts are
screen-space approximations. See [native scene usage](usage.md#scene-controls-and-keyframes)
for the request example and setting bounds.

The pass preserves the center sample's alpha and ignores fully transparent bloom
neighbors. A transparent canvas area should still show the underlying timeline
layer; alpha is not a guarantee of correctness for custom or translucent depth
materials.

## Deterministic scene sampling

An occurrence may opt in to `scene3d.sampling` for bounded temporal exposure
and 2× spatial resolve. Frame Proof, range replay, and export use the same
native capture path. A no-op setting with one sample, zero shutter, and 1×
scale keeps the legacy direct draw. Up to five temporal samples and 2× spatial
scale are supported within a combined 12-sample and 256 MiB attachment budget.

Exposure times come from the absolute rational project frame and are clamped
to the occurrence and its shot. Source-time cuts and camera path cuts make the
boundary frame a single incoming-shot draw. Geometry observations are recorded
once at nominal frame time; decoded still hashes cover the resolved image.
Authors must make `renderAt(sourceTimeSeconds)` deterministic for independent
fractional seeks and declare every internal cut. Stateful simulation,
wall-clock animation, temporal feedback, and motion blur across the whole
timeline composition are outside this contract. The native renderer and
untouched underlying alpha continue through the composition path.

See [native scene usage](usage.md#scene-post-processing-and-temporal-sampling) for settings
and the `set-scene-sampling` edit. Review both direct and sampled stills before
using the effect; frame proof does not claim that sampled motion matches every
hardware multisample implementation.

Procedural surfaces are generated once during scene setup. Particle transforms
are evaluated from absolute source time for every nominal frame and shutter
sample. Frame Proof captures the resulting decoded output through the existing
path and does not claim physical particle behavior. Reopening a portable
project regenerates transient textures and instances from the authored module
and editable seeds.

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

## Semantic cue timing

`timeline resolve-cues` and `timeline plan-cues` can turn explicit marker,
caption, transcript, and source-audio anchors into visible project frames and
reviewable scene keyframe edits. Use the resolver's cue frame suggestions to
select stills immediately before, at, and after an intended visual change.
`sceneCamera` can then measure the actual native camera and authored cut at
those frames. This demonstrates visual timing only: Frame Proof omits audio,
so it does not prove that narration is audible or aligned to the image. Decode
and inspect a mixed preview separately for audio timing.

For transcript or audio sources, the cue resolver verifies the registered
media digest, stream identity, and any supplied word-timing document. A valid
transcript JSON is still only supplied timing; AIVEE does not establish that
the words match the recording. Applying a cue review plan rechecks all bound
project-local cue input hashes. If the source changed, generate a new
resolution and plan before applying. See [semantic shot and narration cue
anchors](usage.md#semantic-shot-and-narration-cue-anchors) for timing formulas
and limits.
