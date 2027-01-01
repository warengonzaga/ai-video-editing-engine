---
name: aivee
description: Use AIVEE's generic video editing engine for local media registration, editable timeline inspection and edits, validation, template composition, and rendering.
metadata:
  engine-version: 0.8.1
---

# AIVEE Engine

This manual matches AIVEE 0.8.1. Check `aivee capabilities` when a workflow
depends on optional tools or render features. Run `aivee guide` to print this
file offline. Discovery is read-only: it does not install or register a skill,
or edit existing agent or Studio instructions.

## Responsibility boundary

AIVEE owns generic media registration, validated editable timelines, clip and
track operations, audio processing, and rendering. Explainer Studio owns
explainer scripts, storyboards, brand and avatar choices, speech-to-mouth
mapping, and creative review. AIVEE treats Studio data as caller-owned and
accepts generic media such as timed images and narration. A Studio can consult
this manual for Engine operations while keeping its own workflow and approval
instructions authoritative. Do not copy this manual over a Studio skill or
replace Studio directions with Engine commands.

## Inspect, register, and edit source

Use the project `timeline.json` as editable source. Inspect before changing it;
write a targeted operation to a new file, validate it, then render a short range
to review the result:

```sh
aivee asset list video-projects/launch
aivee asset register video-projects/launch media/narration.wav narration
aivee timeline inspect video-projects/launch/timeline.json
aivee timeline preview-edit video-projects/launch/timeline.json operation.json
aivee timeline edit video-projects/launch/timeline.json operation.json timeline-reviewed.json
aivee timeline validate timeline-reviewed.json
aivee timeline render-range video-projects/launch timeline-reviewed.json 4 7 renders/check.mp4 standard
aivee timeline render video-projects/launch timeline-reviewed.json renders/final.mp4 high
```

`asset register <project> <media> [assetId]` probes and copies a file into the
project and updates its asset manifest. IDs are lowercase kebab-case. It
refuses an existing ID or destination. `asset list <project>` lists registered
assets; `asset verify <project>` checks their files and hashes.

Register a self-contained `.glb` as a `model3d` asset using the same
command. Use `aivee asset inspect <project> <assetId>` to see bounded model and
embedded animation metadata. Reference it in an overlay occurrence's
`scene3d.assets` and attach it in `createScene` with `loadModel(alias)`.
Use `scene3d.animations` and the `set-scene-binding` operation for timeline
animation choices. Read the portable GLB section of `docs/usage.md` for the
complete binding format and limits.

An operation is either one JSON object or a non-empty array of operations. A
targeted keyframe update has this exact shape (times are clip-local seconds;
the first keyframe must start at zero):

```json
{
  "type": "set-keyframes",
  "trackId": "overlay-main",
  "clipId": "title",
  "keyframes": [
    { "time": 0, "properties": { "x": 0.08, "opacity": 0 } },
    { "time": 0.4, "properties": { "x": 0.2, "opacity": 1 }, "ease": "power2.out" }
  ]
}
```

Keyframes apply to video and overlay clips. Supported properties are `x`, `y`,
`width`, `height`, `opacity`, `rotationDegrees`, `objectPositionX`,
`objectPositionY`, `zoom`, `maskProgress`, `brightness`, `contrast`,
`saturation`, `blurPixels`, and `hueDegrees`. Eases include `none`, `power1` through
`power4`, `sine`, and `back` with `.in`, `.out`, or `.inOut`. Values are checked
against clip and canvas bounds by timeline validation. The example edit writes
a new timeline; `timeline preview-edit` describes changes without writing.

The equivalent JavaScript API uses the same objects and returns a validated
timeline:

```js
import {
  editTimeline,
  inspectTimeline,
  registerMediaAssetAsync,
  validateTimeline,
} from 'aivee';

await registerMediaAssetAsync('video-projects/launch', 'media/narration.wav', { id: 'narration' });
const summary = inspectTimeline(timeline);
const edited = editTimeline(timeline, operation);
validateTimeline(edited);
```

`editTimeline` returns a new timeline and does not mutate the input. The CLI
equivalents are `timeline inspect`, `timeline edit`, and `timeline validate`.

For a large timeline, pass a query JSON file after the timeline path. Use
`{"schemaVersion":1,"view":"detail","trackId":"visuals","clipId":"intro"}` to
read one clip, or use `view: "window"` with `startFrame`, `endFrame`, and
`limit` to page through a half-open frame range. Use the returned
`continuation` with the same window query while the source revision is current.
For an applicable edit plan, add `--plan` to `timeline preview-edit` and save
the returned `reviewPlan` object. After review, run
`aivee timeline apply-plan <timeline.json> <review-plan.json>`. A stale plan
must be regenerated.

For video or still clips, use `set-color-grade` to apply an SDR grade or a
preset from `set-color-grade-presets`. Keep `.cube` LUT files inside the
project and declare the LUT color space as `srgb` or `linear-srgb`. Use
`aivee qa layout <timeline.json> <options.json>` to check selected canvas
alignment, equal spacing, or grid snapping with `align`, `distribution`,
or `grid`. Set a constraint's `projectFrames` for simultaneous placement
at zero-based project frames, or `sampleTimes` for independent clip-local
samples. Use only one clock per constraint.

Project frames also support `bounds` for overflow and edge padding,
`overlap` and `spacing` for an explicitly named clip pair, `short-lived`
for visible runs that start on a sampled frame, and `motion` for placement
jumps from the previous frame. Set `minPixels` for padding or minimum
spacing, `minFrames` (2–120) for short runs, or `maxPixelsPerFrame` for
motion. Use `severity: "warning"` for advisory findings. Set
`expectedCuts` to exempt exact motion frames and `intentionalOverlap: true`
to exempt one overlap pair.

Use at most 18,000 project frames per constraint and 18,000 combined
clip-frame samples for the preflight rules. Opaque compositions and 3D
scenes have unsupported placement coverage. An incomplete check without
an error reports `passed: null` and exits 1. These read-only checks measure
placement geometry. Use rendered evidence for masks, fades, pixel clipping,
and visual quality.

## Templates, composition, and rendering

### Save and reopen an editable project

Save a project directory as a versioned `.aivee` archive, then open it under a
new slug to continue from the same editable timeline:

```sh
aivee project save video-projects/launch projects/launch.aivee
aivee project open projects/launch.aivee launch-resumed video-projects
aivee timeline inspect video-projects/launch-resumed/timeline.json
```

The JavaScript API exposes the same asynchronous operations:

```js
import { openProjectPackage, saveProjectPackage } from 'aivee';

await saveProjectPackage('video-projects/launch', 'projects/launch.aivee');
const { projectPath } = await openProjectPackage('projects/launch.aivee', 'launch-resumed', {
  projectsDirectory: 'video-projects',
});
```

Opening creates a separate writable project and refuses an existing destination.
Version 1 preserves project-relative regular files, including assets, the
timeline, metadata, history, and opaque Studio data. It omits `renders/`,
caches, and `node_modules`; save/open never renders. Packages use a versioned
ZIP manifest and SHA-256 checks, with limits of 2 GiB per file, 8 GiB total,
10,000 files, 16 MiB each for project metadata and timelines, and a 1000:1
compression ratio.
Unsafe paths, symlinks, collisions, incompatible versions, corrupt files, and
credential-looking files are rejected. Studios retain ownership of their data
and workflows; AIVEE does not interpret or branch on Studio-specific content.

Use `.aivee` save/open to resume existing work. Use the executable project
template commands below to create independent projects from reusable blueprints
with declared input slots.

Templates are executable project templates with typed slots. Export, inspect,
validate, instantiate, and compose them with the CLI; inputs and composition
manifests are JSON files:

```sh
aivee template export video-projects/approved templates/approved slots.json render-settings.json
aivee template inspect templates/approved
aivee template validate templates/approved
aivee template instantiate templates/approved campaign inputs.json
aivee template compose composition.json templates/combined
aivee template validate templates/combined
aivee template instantiate templates/combined combined-film
```

Template slots are a JSON array. Text targets one existing text overlay; media
slots declare a typed registered asset and the existing clip IDs to replace; a
duration slot changes project duration:

```json
[
  { "id": "headline", "type": "text", "clipId": "title-card", "default": "A reusable title" },
  { "id": "logo", "type": "image", "assetId": "brand-mark", "clipIds": ["logo-shot"] },
  { "id": "runtime", "type": "duration", "default": 12 }
]
```

Instantiation inputs are an object keyed by slot ID. Text values are strings,
duration values are positive seconds, and image/video/audio values are local
media file paths. Missing values use defaults. A media slot requires a path
unless its `defaultAssetId` references a bundled asset of the declared type.
Composition packages resolved media and retains resolved text as defaults.
Use `template inspect` to find namespaced slot IDs for section-specific overrides.
Template export copies project source as data and does not execute it.

Composition manifest example:

```json
{
  "schemaVersion": 1,
  "sections": [
    { "id": "hook", "template": "templates/hook", "inputs": { "headline": "A quick hook" } },
    { "id": "body", "template": "templates/body" }
  ],
  "sharedTracks": [{ "sectionId": "hook", "trackId": "audio-main", "durationFrames": 360 }]
}
```

Composition manifest schema version 1 has a non-empty `sections` array. Each
section has a unique kebab-case `id`, a `template` directory, and optional
`inputs` and non-negative integer `startFrame`. Optional `sharedTracks` entries
have `sectionId`, `trackId`, and optional positive integer `durationFrames`.
Shared tracks stay on the parent timeline clock instead of being offset with
their section. `durationFrames` extends the last clip, and validation requires
enough source media. Sections must share canvas, frame rate, source fit, and
background settings. Composition retains editable clips and source files and
does not execute template code.

The JavaScript API uses the same schemas and paths:

```js
import {
  composeProjectTemplates,
  exportProjectTemplate,
  instantiateProjectTemplate,
  validateProjectTemplate,
} from 'aivee';

exportProjectTemplate(projectPath, 'templates/approved', { slots, renderSettings });
validateProjectTemplate('templates/approved');
instantiateProjectTemplate('templates/approved', 'campaign', inputs);
composeProjectTemplates('composition.json', 'templates/combined');
```

`timeline render-range` arguments are project, timeline JSON, start and end
seconds, a new output path, optional `draft|standard|high`, then optional
render-options JSON. The range does not edit the source timeline. The
JavaScript equivalent is:

```js
import { renderTimelineAsync, renderTimelineRangeAsync } from 'aivee';

await renderTimelineRangeAsync(projectPath, timeline, 4, 7, 'renders/check.mp4', 'standard');
await renderTimelineAsync(projectPath, timeline, 'renders/final.mp4', 'high');
```

Both render APIs accept an optional options object. Async rendering accepts an
`AbortSignal`; async APIs can report progress with `onProgress`. CLI renders
accept an options JSON path after quality. Render output paths must be new.
`aivee doctor` reports local render prerequisites.

`timeline render` and `renderTimelineAsync` support opt-in incremental PNG
capture with `{"format":"png-sequence","workers":1,"incremental":"auto"}`.
This is limited to draft, whole-frame, opaque SDR projects containing certified
static Engine text with an explicit installed font. Image assets and other
unsupported content use continuous rendering. `"incremental":"refresh"`
recaptures eligible intervals; omitted or `"off"` keeps the continuous path.
The current profile does not certify audio or MP4 output. Check
`render.incremental` from `aivee capabilities` for the exact runtime limits.

For repeated random frame reads while editing a certified static composition,
use the opt-in `createPreviewSession(projectPath, timeline)` API. It keeps
representative PNGs in process memory, supports 1800 frames and four visual
states, and allows only `set-overlay` edits of `properties.text`. Pass the
returned revision as `expectedRevision` to reject stale operations. Always
`await session.close()` in a `finally` block. Unsupported compositions need a
cold `previewTimelineAsync` call.

For timed captions, the range uses the full caption layout and the selected
portion of its word highlights. Read `rangeDiagnostics` for skipped audio
rules, range-local sidechain context, or mastering reanalysis. Use
`aivee qa audio <path-to-final-media> [targets.json]` to check delivery loudness
and true peak after rendering. With `resumeCheckpoint: true` in async render
options, repeating an interrupted render can reuse completed browser capture.

## Inspect exact rendered frames

Run `aivee qa proof <project> <timeline.json> <new-output-dir> <options.json> [before-timeline.json]`
for local visual evidence. Set `HYPERFRAMES_BROWSER_PATH` to a Chromium
executable and check `render.frameProof` in `aivee capabilities`. Choose
1–16 unique, zero-based indexes in `frames`. Add an integer pixel `crop`,
`contactSheet: true`, or up to 24 ordered `replayFrames` from the selected
frames per revision. The optional before timeline uses the same project
inputs, canvas, and frame rate.

The command saves silent PNG evidence and a versioned `manifest.json` with
frame times, input and runtime identity, and file and decoded pixel hashes.
A replay mismatch exits 1 and keeps the evidence. Pixel comparison describes
the recorded environment. Use a new output directory outside the project.

Each revision must align to whole frames and fit both limits, 300 frames
and 250 million capture pixels. For example, a 1080×1920 timeline at 30 fps
can cover up to 120 frames (4 seconds). Use a short, frame-aligned project
or separately prepared excerpt for longer material. See the
[frame proof guide](../../docs/frame-proof.md) for input and replay details.

For authored contact QA, add `sceneContacts` to the same external options JSON.
Name one scene occurrence, exact unique `Object3D.name` landmarks and local
points, then declare held plant or target-relative grip intervals with explicit
world, pixel and optional orientation thresholds. The proof samples actual
world transforms and camera matrices after each draw across every interval
frame. Review `passed`, coverage, reason codes and worst-frame evidence; the
command exits 1 on measured failure or incomplete required coverage. This is
not decoded-pixel visibility, general collision detection or general IK.

For camera path authoring, declare `camera.defaults.path` as the camera's
only property and edit `scene3d.keyframes.camera.path` with
`set-scene-keyframes`. Use complete world-space position/look-at and lens
poses, a first key at source time zero, and explicit `cut: true` keys for shot
boundaries. Roll is continuous degrees around the local optical axis; 350 to
370 degrees is a 20 degree turn. The shot-local shape-preserving cubic
interpolator smooths velocity at ordinary knots, but not acceleration or jerk.
`focusDistance` is recorded and can drive depth of field only when the scene
occurrence explicitly enables `scene3d.post.depthOfField`. Inspect the
evaluated `path` value at the exact source time before capture.

Native scene post effects are occurrence-local `scene3d.post` settings edited
with `set-scene-post`. Review and apply its revision-bound plan. Disabled or
all-zero effects preserve direct rendering. The bounded deterministic pass
supports depth of field, contact shading, depth-aware bloom, and authored
screen-space shafts. Prefer opaque depth-writing geometry; glass and custom
depth shaders have limited coverage. See the [Frame Proof guide](../../docs/frame-proof.md)
for measured decoded-output comparisons and limits.

An occurrence may also use `scene3d.sampling` with `set-scene-sampling` for
deterministic shutter exposure and a 2× spatial resolve. Keep the no-op form
(`temporalSamples: 1`, `shutterDegrees: 0`, `spatialScale: 1`) for the original
single-draw path. Fractional scene seeks must be deterministic; declare
source-time cuts, including authored cuts not represented by camera-path keys.
Exposure narrows at cut and occurrence boundaries. Scene geometry observations
remain nominal-time measurements; decoded proof stills measure the resolved
image. Stateful or wall-clock animation, temporal feedback, and full-composition
motion blur are unsupported. Review sampled and direct frames together. See
[native scene usage](../../docs/usage.md#scene-post-processing-and-temporal-sampling)
and the [Frame Proof guide](../../docs/frame-proof.md).

Native scene modules can use setup-only `procedural.surface()` and
`procedural.particles()` helpers. Surface seeds create tiled color and
roughness variation; dust and snow instance transforms are recomputed from
absolute source time on each seek. Use declared scene parameters for seeds,
counts, and other editable values. AIVEE owns and disposes generated materials,
textures, particle geometry, and instances per occurrence. The capture bounds
are 16 surfaces, 1,048,576 generated texture texels, 8 particle fields, and
2,048 instances. These helpers provide generic visual effects, not material
synthesis, weather, collision, fluid, or volumetric simulation. See the
[native scene usage guide](../../docs/usage.md#deterministic-procedural-surfaces-and-particles).

For camera motion QA, add `sceneCamera` to the external Frame Proof options.
Supply explicit limits for world speed, acceleration, jerk and angular speed;
give intentional fast moves explicit replacement limits and a reason. The
proof samples each requested frame and at most three preceding frames for
derivative context, then reports violations by ending project frame. Authored
path cuts are authoritative; legacy camera cuts may be annotated as
`cutFrames`. Review measured values and suggested frames, and keep geometric
seek repeats distinct from decoded PNG range replays. `focusDistance` does
not produce blur, and camera motion QA does not assess subject visibility or
composition quality. See the [Frame Proof guide](../../docs/frame-proof.md)
for complete request examples and limits.

For final decoded-output subject checks, add `sceneSubjects` to those same
Frame Proof options. Name native scene landmarks, choose pixel regions, and
declare explicit inclusive RGB byte masks for foreground visibility, shape,
and framing checks. Luminance comparisons use linearized sRGB from the actual
selected PNG. Review the output contact sheet, check coverage, replay hashes,
and the revision-bound evidence digest. This measures the authored regions;
it does not identify arbitrary subjects, distinguish all same-colored
occluders, or establish physically correct lighting. See the Frame Proof
guide for the complete request shape and limits.

## Render native 3D scenes

Run `aivee scene init <project> <id>` to scaffold a local Three.js scene and
add a `scene3d` clip on an overlay track. Run `aivee doctor --webgl --json` to
test Chromium WebGL2. `aivee scene inspect <project> <id>` reports the source
digest. Review the descriptor and module before adding that digest to
`trustedSceneDigests` in a caller-supplied render options file. AIVEE executes
the approved scene code during timeline capture.

Use `aivee asset register <project> <model.glb> <asset-id>` and
`aivee asset inspect <project> <asset-id>` with self-contained GLB assets.
Use `set-scene-binding` for model and embedded animation bindings, and
`set-scene-keyframes` for declared camera, light, or object channels. Query
`view: "scene-controls"` with `trackId`, `clipId`, and `sourceTimeSeconds`
to sample one scene occurrence. Keyframes use scene source time. See the
[native scene usage guide](../../docs/usage.md#native-threejs-scenes)
for schemas, formats, and capture limits.

Scenes may declare a project-local `.rig.json` file for a reusable joint
hierarchy, landmarks, material slots, and material-only appearance presets.
Provide an object quaternion control for each joint with a matching rest
quaternion; non-root pivots cannot animate position or scale. Each occurrence
gets fresh pivots. Authored modules can attach distinct Three.js objects with
`rig.attach(jointId, object)` and read the selected `rig.materials` and
`rig.expressions`. The rig bytes are part of the source digest. This does not
retarget skinned GLB hierarchies.

For an explicitly agreed two-link arm, call `timeline plan-reach` with a
schemaVersion 1 JSON request and inspect its diagnostics and review plan. First
verify that the authored upper pivot is at the requested root, the lower pivot
is its child at the upper link length, both links extend along local `+X`, and
the parent frame has unit scale. The descriptor cannot prove this hierarchy.
Apply only through the returned revision-bound plan. This planner does not
provide general physics or collision checks.

For a declared positive-X rig, `timeline plan-motion` compiles bounded idle,
walk, run, turn, two-link reach/hold, pose, and gesture requests into editable
scene keyframes. Inspect the revision-bound review plan before applying it. Its
`sceneContacts` request separately measures planted feet and held palms in the
actual native render. Reach and hold use a static authored target pose. The
planner does not adapt to terrain or simulate balance.

## Source-first animation and voiceover QA

When a rendered frame shows an element missing, misplaced, or in the wrong
state, first map its timecode to the source clip, track, keyframes, or
composition element. Check clip start and end, keyframe times and values,
canvas bounds, easing on the destination keyframe, and the state held between
keyframes. For a persistent state, inspect the final keyframe and the clip's
end; keyframed properties hold their last value through the clip unless another
keyframe changes them. Check narration against its transcript and timed words,
then compare intended visual changes with spoken beats. Make a focused source
edit and validate it before relying on rendered frames.

Example: if a card enters at 2.0 s but appears to snap back before its clip ends
at 4.0 s, inspect the card's source keyframes. A keyframe at clip-local 0.5 s
sets `x: 0.7`, followed by one at 1.0 s setting `x: 0.2`, explains a return at
3.0 s. If it should remain at `x: 0.7`, remove or correct that later keyframe;
validate and preview the source around 2.0–4.0 s. Inspect easing, bounds, and
start/end/hold states too. Then confirm with rendered playback and frames just
before, at, and after the transition. Rendered pixels help confirm appearance;
they do not replace tracing editable project source.

For raw footage without an editable Engine project, use media probe, scene
detection, transcripts, or other source-media analysis as appropriate. That is
analysis of footage, not inspection of an editable timeline or authored
composition. Do not claim quantitative token or time savings without a
benchmark.

## Studio compatibility

This skill documents only generic AIVEE operations. Keep Studio-specific
workflow, creative decisions, brand/avatar rules, and review gates in the
Studio's existing instructions. Studios may reference `aivee guide` for
Engine commands; discovery only prints this manual and never writes into a
Studio workspace or changes its guidance.

## Resolve semantic shot and narration cues

Use `timeline resolve-cues` for read-only mapping of existing markers, caption
word timings, supplied word transcripts, or source-media timestamps. Use
`timeline plan-cues` to compile selected anchors into existing scene keyframe
operations, inspect the returned review plan, and apply it through
`timeline apply-plan`. Re-resolve after moving narration or changing a
transcript, marker, or source. Cue plans recheck project-local input hashes at
apply time. Repeated phrases require an explicit one-based occurrence.

The resolver maps a cue to the first visible project frame using a ceiling;
for forward audio it accounts for source inpoint and constant playback rate.
Reverse playback, speed ramps, nonzero stream start offsets, and out-of-trim
word timings are unsupported. A supplied transcript is timing metadata, not
proof that its words match the recording. This workflow does not transcribe,
force-align, or synthesize speech, and supplied timings do not establish that
the recording contains those words. Frame Proof verifies visual timing and
decoded frame consistency but excludes audio. Inspect a mixed preview
separately for audible synchronization. See the [cue usage guide](../../docs/usage.md#semantic-shot-and-narration-cue-anchors).
