---
navTitle: Editing and rendering
order: 2
---
# Video Editing Usage Guide

For an agent-led editing pass, inspect the affected clip or frame window,
preview the proposed edit, and render just the relevant seconds for review.
After approval, apply the reviewed plan and render the full timeline. Run
delivery QA on the encoded file.

Run `aivee guide` for the bundled, version-matched Agent Skills manual. This guide covers generic project creation, media registration, editing, rendering, transcripts, and OpenTimelineIO interchange. Avatar artwork and speech-driven character animation belong to consuming studios; use generic image and audio tracks in Engine timelines.

## Set up a Studio workspace

After installing AIVEE, a Studio plugin can initialize its user workspace with
one command:

```sh
aivee studio setup explainer
aivee studio setup explainer --home /path/to/AIVEE
```

The default AIVEE home is `~/AIVEE`. `--home` selects a different AIVEE home
directory. Setup creates `Studios/<Studio Name>/Library/Avatar Packs` and
`Studios/<Studio Name>/Projects`; it is safe to run again. The command returns
the resolved paths as JSON so the calling Studio can save the selected root.
The AIVEE CLI manages workspace files; Codex, Claude Code, and other hosts
manage installation and registration of their plugins.

Create an Engine-backed project inside the Studio workspace with:

```sh
aivee studio project create explainer my-first-film --preset vertical
```

Studio projects use the same validated project structure and canvas options as
`project create`, while storing the project under
`Studios/<Studio Name>/Projects/<slug>`. The command returns both `project`
and `studioData` paths. `studioData` points to `studio-data/<studio-id>` inside
the project; AIVEE creates this empty namespace for the calling Studio but does
not define or interpret its contents. The Studio owns its workflow files and
directs composition, while AIVEE owns the project folder, registered media,
timeline, and renders.

## Create a project

```sh
bun run new-video -- my-video
bun run new-video -- vertical-video 1080x1920 30 15
bun run new-video -- short-video --preset vertical --fit cover
bun src/cli.mjs presets list
```

The default canvas is 1920×1080 at 30 fps for 10 seconds. Named presets are
`vertical` (`9:16`), `portrait-feed` (`4:5`), `square` (`1:1`), and `landscape`
(`16:9`). Use `presets list` to inspect their default dimensions and destinations.
Custom dimensions remain available with `WIDTHxHEIGHT`. A preset is recorded as
`canvasPreset` in project metadata. See
[`docs/aspect-ratio-presets.md`](aspect-ratio-presets.md) for the baseline
and platform references. Source media uses `contain` by default to preserve the
whole frame; select `cover` to crop overflow or `fill` to stretch. Set a
project-wide policy with `--fit`, then override it for individual video clips
with their `fit` field. Projects are created under `video-projects/` and
existing project folders are never overwritten. Each project starts with a
valid `timeline.json` containing ordered video, audio, and overlay tracks plus
all currently registered project assets. For an existing project missing that
file, initialize one from its metadata and media catalog with:

```sh
bun src/cli.mjs timeline create video-projects/my-video
```

## Save and open an editable project

Save a directory project to a single portable `.aivee` package, then open it
under a new slug and continue editing the copied project:

```sh
aivee project save video-projects/my-video projects/my-video.aivee
aivee project open projects/my-video.aivee my-video-resumed video-projects
aivee timeline inspect video-projects/my-video-resumed/timeline.json
```

`project open` never changes the source project and refuses to replace an
existing destination. The package carries the editable timeline, project
metadata, registered source assets and proxies, captions, audio, composition
sources, edit history, and other regular project files. It skips project
`renders/`, caches, and `node_modules`; it does not render anything while
saving or opening. It rejects symbolic links, unsafe or colliding archive
paths, unsupported format versions, oversized entries, and integrity failures.
Credential-looking filenames or small text files containing common credential
patterns are refused. Native composition clips must reference an included,
regular project file, so missing, excluded, unsafe, or directory sources fail
before save or open publishes a package or project. Remove or relocate sensitive
files before saving.

Packages use a versioned ZIP manifest and SHA-256 hashes for included files.
Version 1 supports files up to 2 GiB each and 8 GiB total, and rejects entries
with a compression ratio above `1000:1`. It supports at most 10,000 files, and
project metadata and timelines are limited to 16 MiB each. A Studio's opaque
project data is copied as regular project files and is not interpreted by AIVEE.
Studios such as Explainer Studio continue to own their workflow data and
creative rules; this format does not introduce Studio-specific behavior.

The JavaScript API has the same operations:

```js
import { openProjectPackage, saveProjectPackage } from 'aivee';

await saveProjectPackage('video-projects/my-video', 'projects/my-video.aivee');
const { projectPath } = await openProjectPackage('projects/my-video.aivee', 'my-video-resumed', {
  projectsDirectory: 'video-projects',
});
```

Use executable templates when you want a reusable blueprint with declared
input slots. Use `.aivee` save/open when you want to resume the exact editable
project state, including its existing timeline and project data. Existing
directory projects remain supported.

## Reuse an editable project as a template

An AIVEE template is a directory containing a versioned `template.json` and a
checksummed copy of project source under `project/`. Export includes the
timeline, project metadata, HTML/composition code, and assets, while omitting
render outputs and generated `.hyperframes/` state. It refuses symbolic links
and credential-like files. AIVEE copies source code as data and never executes it
during export, validation, inspection, or instantiation. The current engine
major and template schema versions must match when a template is opened. Native
composition clips must reference regular files included in the template
manifest. Generated timeline undo-history and lock sidecars are omitted from
templates and new instances, including nested project copies. Legacy template manifests are
verified before their history sidecars are omitted. Use `.aivee` save/open to
preserve an existing project's history session.

Declare only values that should change in a slots JSON file. Text slots target
an existing text overlay by stable clip ID; media slots target a typed asset
and explicit clip IDs; a duration slot changes project duration. Layout,
keyframes, compositions, and undeclared clips stay as exported. A shorter
duration fails timeline validation if any clip extends past the new end;
duration changes do not automatically stretch clips or retime markers.

```json
[
  { "id": "headline", "type": "text", "clipId": "title-card", "default": "A reusable title" },
  { "id": "logo", "type": "image", "assetId": "brand-mark", "clipIds": ["logo-shot"] },
  { "id": "runtime", "type": "duration", "default": 12 }
]
```

```sh
aivee template export video-projects/approved-explainer templates/explainer slots.json render-settings.json
aivee template inspect templates/explainer
aivee template validate templates/explainer
aivee template instantiate templates/explainer spring-campaign inputs.json
aivee timeline render video-projects/spring-campaign video-projects/spring-campaign/timeline.json renders/spring-campaign.mp4 high video-projects/spring-campaign/render-options.json
```

`inputs.json` maps slot IDs to text, positive duration seconds, or a local media
file path for image/video/audio slots. Missing entries use slot defaults. A
media slot requires a path unless it has a `defaultAssetId` that references a
bundled timeline asset of the slot's declared type. Instantiation copies to a
new project and fails if its destination already exists. It probes replacement media and
copies it into the instance, leaving both the template and source project
unchanged. Timeline validation also catches missing asset files, invalid slot
types, traversal paths, and attempts to change undeclared values. Assets retain
relative paths and SHA-256 integrity metadata. Render output may vary across
platforms, browser runtimes, or encoder versions; templates preserve inputs and
settings but do not promise bit-identical encoded files.

The optional render settings file has this shape; the export records both the
quality profile and options. The instance receives `render-options.json`, which
can be passed to `timeline render` as its final argument:

### Compose several templates into one editable project

Use a JSON manifest to place independent hook, introduction, body, CTA, and
outro templates on one frame-aligned timeline. Omitted `startFrame` values place
sections sequentially; explicit values can create gaps or overlaps. All
sections must have the same canvas, rational frame rate, source fit, and
background setting. Clip effects, keyframes, masks, audio tracks, assets, and
slot bindings are retained with section-prefixed identifiers. Assets and
executable composition sources are copied as data into `sections/<id>/`; AIVEE
does not execute source code while composing.

Section inputs become the composed template's defaults. Bound text is stored as
the text default. Bound media is copied into the template and recorded as a
`defaultAssetId` that references the section's bundled asset. The asset catalog
includes the rebased source and proxy paths. Instantiate with no new inputs to
reuse those bindings. To replace one section's media or text, get the namespaced
slot IDs from `aivee template inspect` and pass only those keys. The JavaScript
`composeProjectTemplates` and `instantiateProjectTemplate` functions use the same
manifest and input format.

```json
{
  "schemaVersion": 1,
  "sections": [
    { "id": "hook", "template": "templates/hook", "inputs": { "headline": "A quick hook" } },
    { "id": "intro", "template": "templates/self-intro" },
    { "id": "body", "template": "templates/body" },
    { "id": "cta", "template": "templates/cta" },
    { "id": "outro", "template": "templates/outro" }
  ],
  "sharedTracks": [{ "sectionId": "hook", "trackId": "audio-main" }]
}
```

```sh
aivee template compose composition.json templates/finished-reel
aivee template validate templates/finished-reel
aivee template instantiate templates/finished-reel finished-reel
```

`sharedTracks` keeps the referenced source track on the parent timeline clock
instead of offsetting it with its section, and omits same-ID copies in the
other sections. Slots on the retained track target its final clips. Composition
rejects slots that target omitted clips or have ambiguous targets.
Composition rebinds timing ducking and signal-aware sidechain rules to the
final track IDs. Separate speech tracks can drive the shared music track.
Identical rules between two shared tracks are kept once when a section that
supplies one of those tracks declares the rule. Composition rejects
conflicting rules for that shared route, incompatible track mappings, and
overlapping clips on different sections' source tracks routed to the same
shared target.

Track gain keyframes on ordinary audio tracks shift by the section's start
time and hold their initial gain until that start. The designated shared
track keeps its gain keyframes on the parent clock. Clip-local gain keyframes
and fades keep their local times. Either every section leaves mastering unset
or every section supplies the same normalized settings. Compatible settings
apply once to the final mix. Incompatible or mixed policies fail before
the composed template is created.

`durationFrames` extends the track's last clip to a chosen parent-timeline frame.
Its media source must be
long enough or validation rejects it. Without that field, the source clip keeps
its original length. AIVEE does not loop media silently. The
composition contains editable clips and source files, not flattened section
renders. Source behaviors outside the native timeline schema remain preserved
as data and are not interpreted by the timeline renderer. Composition rebases
local HTML `src`/`href`/`poster` attributes and CSS `url(...)` references; paths
created dynamically by JavaScript remain authored source and are not rewritten.

```json
{ "quality": "high", "options": { "useProxies": false } }
```

Use the reviewable `set-project-state` operation to change timeline duration,
the project-wide `sourceFit`, or the canvas background color; validation
refuses a duration that would clip any existing timeline item. `sourceFit: null`
clears the project override. `backgroundColor: null` makes the canvas
transparent; existing timelines without a background retain their black render
background. New projects default to `#10141c`.
Canvas width, height, and frame rate remain tied to project metadata and are
not editable through a timeline-only operation.

```json
{ "type": "set-project-state", "state": { "sourceFit": "cover", "durationSeconds": 30, "backgroundColor": "#f3f0eb" } }
```

The optional output path can create a separate timeline. Pass a duration as the
second argument to keep the default output path, or as the final argument after
an output path to override the project default.

Frame rates accept integers and rational values such as `30000/1001` for
NTSC-style 29.97 fps. Rendering passes the project frame rate to HyperFrames
and checks the output rate. Select MP4, WebM, MOV, or GIF by the output file
extension:

```sh
bun src/cli.mjs render video-projects/my-video renders/final.webm high
bun src/cli.mjs timeline render video-projects/my-video timeline.json renders/final.mov standard
bun src/cli.mjs timeline render video-projects/my-video timeline.json renders/final.mp4 high render-options.json
bun src/cli.mjs timeline render-range video-projects/my-video timeline.json 12.5 24 renders/segment.mp4 standard
bun src/cli.mjs render video-projects/my-video renders/frames high png-options.json
```

The timeline CLI and `renderTimelineAsync` also accept an opt-in experimental
incremental PNG profile. Use a new output directory and set one worker:

```json
{ "format": "png-sequence", "workers": 1, "incremental": "auto" }
```

This profile is limited to draft renders with an opaque SDR background, a
whole-frame duration, a canvas up to four million pixels, and certified static
Engine text clips. Text clips need an explicit `fontFamily` that resolves to a
local font file. Static image assets, including formats that may be animated,
use continuous rendering until their time independence is proven. The cache
does not reuse video, audio, transitions, masks, grading, proxy processing, or
3D scenes. It captures one representative PNG for each certified visible text
state and expands verified PNG bytes to the full ordered frame sequence. Use
`"incremental": "refresh"` to recapture eligible states while checking the
cache for deterministic output. Omit the option or set it to `"off"` to use
continuous rendering. Unsupported profiles fall back to continuous rendering;
`aivee capabilities` reports the supported profile and fallback codes. The
private project-local cache is stored under `renders/.aivee-cache/v1/` and is
not included in project packages or templates.

The result includes an `incremental` summary with cache hits and misses,
captured and reused frames, bytes, and stage timing. The current certified
profile is PNG sequence only; MP4 and audio delivery remain on the continuous
path until their parity gates pass.

### Process-local warm frame preview sessions

`createPreviewSession(projectPath, timeline, options)` opts into an in-memory session for
certified static draft PNG compositions. A session captures each unique visual
state once, then returns defensive PNG copies for random and repeated frame
requests without starting a renderer. It requires verified fonts, opaque SDR,
frame-aligned timing, no audio, no video, and no dynamic effects. It supports at
most 1800 frames, four visual states, one visible text occurrence per state,
and 64 MiB of retained PNG data. Other timelines should use
`previewTimelineAsync` for a cold continuous preview.

```js
import { createPreviewSession } from 'aivee';

const session = await createPreviewSession(projectPath, timeline);
try {
  const first = await session.frame(24);
  const edited = await session.update({
    type: 'set-overlay', trackId: 'overlay-main', clipId: 'title',
    properties: { text: 'Revised title' },
  }, { expectedRevision: first.revision });
  const next = await session.frame(24, { expectedRevision: edited.revision });
} finally {
  await session.close();
}
```

Frames are zero-based. `frame()` returns `{ frameIndex, revision, width,
height, sha256, source, timing, png }`. `status()` reports the current revision,
retained state count and bytes, captures, hits, and closed state. `update()`
accepts only a validated `set-overlay` text edit and publishes its new revision
after changed states have been captured successfully. Pass `expectedRevision`
to reject stale work, an `AbortSignal` to cancel it, or `timeoutSeconds` to bound
an operation. `close()` is idempotent and releases buffers and private scratch
files. Sessions expire after 60 seconds idle. They never persist a render cache
or edit project files. `idleTimeoutMs` can shorten the default 60-second idle
expiry to any integer duration from 1 to 60000 milliseconds.

If you use a nonstandard project rate with audio, check the delivered stream
durations as well as the frame count. A 2D fixture at `8000/1001` fps rendered
2.5025 seconds of video with 0.834 seconds of audio on the v0.6.0 baseline.

`timeline render-range` renders a selected project-time window from the source
timeline without editing it. Timed caption renders keep the complete in-flight
caption layout and shift word highlighting to the selected project-time window.
JavaScript consumers can use
`renderTimelineRangeAsync(projectPath, timeline, startSeconds, endSeconds,
outputPath, quality, options)` or extract a reusable segment with
`extractTimelineRange(timeline, startSeconds, endSeconds)` and pass it to
`renderTimelineAsync`. The synchronous `renderTimelineRange` API is also
available. A range must include at least one project frame and cannot cut
through a clip fade or edge transition.

Range render results include `rangeDiagnostics`. Its `status` is `exact` when
the selected window can use every configured audio rule without changing
mastering or compressor context; otherwise it is `approximate`. `silentAudioWindow`
states whether the range has no enabled audio clips. `skippedRules` lists up to
32 inactive ducking or sidechain rules with the inactive track and reason,
while `skippedRuleCount` and `skippedRulesTruncated` show whether more were
omitted. `limitations` identifies omitted rules, mastering reanalyzed on the
range, or range-local sidechain compressor context. Original mix settings are
validated before slicing and remain unchanged. Mastering is skipped when a
range contains no active audio, so it cannot add an audio stream.

`render-options.json` can choose a video `codec`, integer encoder `crf`, or
`videoBitrate`, for example `{ "encoder": { "codec": "h265", "crf": 26 } }`
or `{ "encoder": { "codec": "vp9", "videoBitrate": "8M" } }`. Bound
render resources with `{ "workers": 2, "lowMemoryMode": true }`; `workers`
also accepts `"auto"`, while numeric values must be 1–64. MP4 supports
H.264/H.265, MOV supports H.264/H.265/ProRes, and WebM supports VP9. ProRes
uses its HQ profile and does not accept CRF or bitrate overrides. The codec
override runs as a verified FFmpeg final encode. With an explicit codec and no
CRF/bitrate override, FFmpeg's codec default is used. Add `"timeoutSeconds": 900`
to bound rendering (1–86400 seconds). `renderTimelineAsync` includes FFmpeg
audio alignment, speed/reverse/effect proxy generation, sidechain processing,
HyperFrames capture, final encoding, output probing, and audio mastering in
that deadline. `renderProjectAsync` also applies cancellation and timeouts to
capture, final encoding, and output probing. Timeout terminates the active
media process and removes temporary output. The JavaScript async APIs
`renderProjectAsync`, `renderTimelineAsync`, and `renderEditedProjectAsync` accept an
`AbortSignal` as `signal`. CLI renders handle Ctrl+C by cancelling the active
render and its FFmpeg preprocessing processes. The synchronous `renderProject`
and `renderTimeline` APIs remain available without cancellation. JavaScript
consumers can pass an `onProgress` callback to async render APIs. Events report
pipeline stages such as proxy resolution, audio alignment, playback processing,
audio effects, sidechain processing, HyperFrames capture, encoding, output
validation, publishing, timeline audio validation, and mastering analysis,
encoding, validation, and publication. Each event
includes `stage` and `phase` (`started`, `completed`, or `skipped`); capture
events include HyperFrames phase progress, while FFmpeg video and audio
mastering events report elapsed media time and a percentage. Events may include stage details such as
codec, target, or completed/total counts. Callback failures emit a warning and
do not cancel the render. To render PNG frames, set
`{ "format": "png-sequence" }`; the output path is a new directory. Defaults
remain controlled by HyperFrames quality (`draft`, `standard`, or `high`).
Set `"colorProfile": "rec709"` or `"colorProfile": "rec2020-sdr"` to convert
the rendered SDR video from the renderer's BT.709 working output and write
matching color metadata. This requires FFmpeg's `colorspace` filter and
performs a final video encode. Set `"colorProfile": "hdr10"` for MP4 or MOV to
convert the BT.709 SDR render to 10-bit BT.2020/PQ and encode with HEVC Main 10.
This SDR-to-HDR conversion maps reference white to 203 nits; it cannot recover
highlight detail absent from the SDR render. HDR10 output requires FFmpeg's
`zscale` filter and `libx265`. `bun run doctor` reports filter and encoder
availability. Before rendering, the Engine checks required final encoders and
filters and reports a setup error before generating timeline proxies or
starting browser capture when one is missing.

For long renders, add `{ "resumeCheckpoint": true }` to the render options.
After a complete HyperFrames capture, the async renderer keeps a validated
intermediate if final encoding is interrupted or fails; retry the same render
to reuse it. The cache is content-fingerprinted, SHA-256 checked, removed after
success, limited to 8 GiB per capture by default, and expires after 72 hours.
Override those bounds with `checkpointMaxBytes` (1 MiB–100 GiB) and
`checkpointMaxAgeHours` (1–720). An interruption during browser capture still
requires that capture stage to run again. PNG sequences and synchronous render
APIs do not support checkpoints.

`createCaptionTrack` also accepts reusable text styling options such as
`fontFamily`, `fontWeight`, `lineHeight`, `verticalAlign`, `paddingPixels`,
`textOutline`, and `textShadow`. These settings compile to validated CSS values;
raw CSS is not accepted. `textOutline` uses `{ color, widthPixels }`, while
`textShadow` uses `{ color, blurPixels, offsetXPixels, offsetYPixels }`.
Choose `layoutPreset: 'subtitle' | 'social' | 'socialPop' | 'socialStack' | 'speechBubble' | 'lowerThird'`
for reusable placement and styling defaults; explicit options override the
selected preset.
`socialPop` enables timed word highlighting by default, with a brief pop when
each word becomes active. `socialStack` provides a two-line social caption
layout with three words per line and six words per caption by default. Set
`wordsPerLine` and `wordsPerCaption` to customize line and caption lengths.
For other layouts, word-timed transcripts can set
`wordHighlight: true` and choose `wordHighlightAnimation: 'scale' | 'pop'`;
`wordHighlightColor` customizes the highlight. Explicit options override preset
defaults. Caption presets wrap long text at word boundaries by default; set
`wordWrap: false` to keep a single line. Wrapped words preserve the layout's
horizontal alignment and vertical placement. Use `listCaptionLayoutPresets()`
or `resolveCaptionLayoutPreset(name)` to inspect available layouts. Cue-level
transcripts do not contain enough timing detail for word animations.

Keyword emphasis is separate from karaoke highlighting. Set `emphasisWords`
to 1 to 100 words and `emphasisColor` to a hex color. Matching ignores case and
surrounding punctuation on normalized word text, so `Open-Source,` matches
`open-source`. Hyphen and apostrophe variants match too, so `Don’t` matches
`don't`. Symbols that are part of a word, such as `C++`, stay in the token.
Optional `emphasisWeight` uses the same values as `fontWeight`.
The emphasis color stays for the whole time the caption is visible. Karaoke
can run at the same time: the active word uses the highlight color, then
returns to the emphasis color. Cue-level transcripts can use emphasis by
matching words inside the cue text. A layout preset may define the same
fields, and explicit options override it. Pass the fields in the
`timeline captions` options JSON, or change an existing overlay with
`timeline edit` `set-overlay`. These values compile to CSS color and
font-weight. Raw CSS is rejected.

Hyphenated words, such as `open-source`, stay on one line in every layout
preset. Captions still wrap at spaces.

`speechBubble` renders each timed phrase on a rounded panel with a directional
tail. Customize its placement, typography, foreground, and fill with the same
caption options, and customize the tail with a partial `bubble` object. For
example, `{ "layoutPreset": "speechBubble", "x": 0.34, "backgroundColor":
"#ffffff", "bubble": { "tailSide": "left", "tailPosition": 0.35,
"tailSizePixels": 24, "cornerRadiusPixels": 30 } }`. `tailSide` accepts
`top`, `right`, `bottom`, or `left`; `tailPosition` is normalized from 0.08 to
0.92 along that edge. The layout defaults can be changed per generated caption
track through `timeline captions` options, or per existing overlay through the
JavaScript API and `timeline edit`. Standard overlay keyframes and transitions
can animate the bubble entrance, exit, and position.

GIF cannot carry audio, so timeline rendering rejects GIF requests when audio
clips are present. PNG image sequences export full-resolution RGBA frames to a
new directory and cannot carry audio or audio mastering. Optional CRF and
video-bitrate overrides are available for MP4, MOV, and WebM exports; the
default is still controlled by HyperFrames quality.

Media probes retain the container and separate audio/video stream start times
and time bases. Timeline source times use the media presentation timeline;
frame rounding helpers are available in the JavaScript API. If a linked video
and audio stream has a meaningful start/duration offset, rendering creates and
cleans a temporary timestamp-aligned audio proxy without changing the source.
Standalone audio with a non-zero stream start is also normalized to timeline
zero through a temporary proxy. Variable-frame-rate sources remain seconds-based. A synthetic 30/15 fps source
has been verified rendering at 30 fps on Windows; cross-platform VFR behavior
still needs validation.

## Editing workflow

```sh
# Inspect media and create a project
bun src/cli.mjs probe path/to/source.mp4
bun src/cli.mjs project create my-video 1080x1920 30 15 --background-color '#f3f0eb'

# Create or import a transcript
bun src/cli.mjs transcribe video-projects/my-video path/to/source.mp4
bun src/cli.mjs import-transcript video-projects/my-video path/to/source.mp4 path/to/captions.srt
bun src/cli.mjs transcript export video-projects/my-video/transcripts/transcript.json vtt output/captions.vtt

# Propose edits, review the EDL, then apply approved cuts
bun src/cli.mjs plan-silence video-projects/my-video/transcripts/transcript.json video-projects/my-video/edits/silence-edl.json
bun src/cli.mjs mistake-candidates video-projects/my-video/transcripts/transcript.json
bun src/cli.mjs apply-edl path/to/source.mp4 path/to/approved-edl.json path/to/clean-cut.mp4
bun src/cli.mjs apply-edl path/to/voiceover.wav path/to/approved-edl.json path/to/voiceover.m4a path/to/cut-options.json
bun src/cli.mjs retime video-projects/my-video/transcripts/transcript.json path/to/approved-edl.json video-projects/my-video/transcripts/retimed.json

# Lint, preview, and render the composition
bun src/cli.mjs lint video-projects/my-video
bun src/cli.mjs preview video-projects/my-video
bun src/cli.mjs render video-projects/my-video
```

### Assemble an edited video in one render

The generic timeline workflow can copy and fingerprint a source, use an
imported or generated transcript, apply a reviewed EDL, retime the transcript,
generate captions, and render the final composition:

```sh
bun src/cli.mjs project create my-edit --preset landscape
bun src/cli.mjs asset register video-projects/my-edit path/to/source.mp4 camera
bun src/cli.mjs asset register-many video-projects/my-edit path/to/camera.mp4 path/to/music.wav path/to/logo.png
bun src/cli.mjs transcribe video-projects/my-edit video-projects/my-edit/assets/camera.mp4

# Check copied media and restore a moved or damaged asset under its existing ID.
bun src/cli.mjs asset verify video-projects/my-edit
bun src/cli.mjs asset relink video-projects/my-edit camera path/to/replacement.mp4
bun src/cli.mjs asset preview video-projects/my-edit camera

# Create a reusable draft proxy; request proxy use in timeline render options.
bun src/cli.mjs asset proxy create video-projects/my-edit camera 960 28
# Normalize a VFR source proxy to the 30 fps project timeline.
bun src/cli.mjs asset proxy create video-projects/my-edit camera 960 28 30
bun src/cli.mjs timeline render video-projects/my-edit timeline.json renders/review.mp4 draft render-options.json

# Generate a proposal, review it, then save approved decisions as approved.json.
bun src/cli.mjs detect-silence video-projects/my-edit/assets/camera.mp4 video-projects/my-edit/edits/silence-proposal.json
# Find candidate shot boundaries; inspect the analysis before editing.
bun src/cli.mjs detect-scenes video-projects/my-edit/assets/camera.mp4 video-projects/my-edit/edits/scene-candidates.json
bun src/cli.mjs edit video-projects/my-edit camera video-projects/my-edit/transcripts/transcript.json path/to/approved.json
```

Consumers can inject a transcription provider without coupling the Engine to
one cloud vendor or credential store. The provider returns word/cue objects;
the Engine validates and normalizes them against the probed source duration:

```js
await transcribeWithProvider(projectPath, mediaPath, {
  id: 'my-provider',
  async transcribe({ mediaPath, durationSeconds, options }) {
    return providerClient.transcribe(mediaPath, { ...options, durationSeconds });
  },
}, { granularity: 'word', providerOptions: { language: 'en' } });
```

Provider credentials stay inside the consumer's provider client and are not
written to project metadata or the normalized transcript.

The JavaScript API exports `probeMediaAsync(path, { signal })` for cancellable
FFprobe inspection when a consumer needs media metadata without registering the
asset first. The CLI `probe` command uses the same asynchronous path and Ctrl+C
stops its active FFprobe process.

`asset register` probes and copies sources asynchronously. Ctrl+C cancels the
probe or staged copy and cleans the incomplete registration; source files and
existing project assets are left untouched. When `timeline.json` exists, the
new asset's probed metadata is added to its asset catalog without adding a clip;
the editing agent can then place it on a track. JavaScript consumers can use
`await registerMediaAssetAsync(projectPath, sourcePath, { id, signal, onProgress })`
to receive byte-based copy progress plus probe and publish stages. The CLI prints
copy progress to stderr and keeps the registered asset JSON on stdout.
Both synchronous and asynchronous registration now probe and fingerprint the
staged copy, so the recorded metadata describes the bytes committed to the
project. Registration prefers hard-link publication and falls back to an
exclusive copy when the filesystem does not support hard links; the async path
supports cancellation and reports fallback copy progress through the publish
stage.
`asset register-many` and `registerMediaAssetsAsync(projectPath, sources, {
signal, onProgress })` add multiple sources sequentially. Each source is an
independent transaction; the batch continues after per-source errors and
returns `{ registered, failed }` so partial success is explicit. Duplicate IDs
and existing destination conflicts are rejected before any files are copied.
The CLI prints batch and per-asset stage progress to stderr, writes the complete
result on stdout, and exits with status 1 if any source failed. Batch
registration does not add clips to the timeline. The async API returns batch
progress events at `asset-batch` and `asset-batch-item` stages.
`asset relink` emits the same copy/hash, probe, and publish progress for the
replacement source. Its CLI progress stays on stderr.

`asset verify` checks registered source and proxy SHA-256 identities against
the manifest and reports missing or modified files. The CLI hashes media
asynchronously and reports byte-based scan progress on stderr. Ctrl+C cancels
the scan; JavaScript consumers can pass `onProgress(event)` to
`verifyProjectAssetsAsync(projectPath, { signal, onProgress })` for the same
overall progress in their UI.
The synchronous `verifyProjectAssets(projectPath)` API remains available.
`asset relink` replaces
the media for an existing asset ID, refreshes its probe metadata and
fingerprint, and keeps
the project-relative path stable so existing timeline references continue to
work. If `timeline.json` exists, its asset metadata and source fingerprint are
refreshed as well; the timeline is revalidated before the replacement is saved.
Stale proxies are removed when the source fingerprint changes. Relinking only
accepts the original media type and extension, and preserves the replacement
source file. The CLI stages and probes the replacement asynchronously; Ctrl+C
cancels before commit or restores the prior asset, manifest, and timeline if
the commit fails. JavaScript consumers can use
`await relinkProjectAssetAsync(projectPath, assetId, sourcePath, { signal })`.
Asset registration and relinking update timeline metadata. When a persistent
timeline history sidecar exists, the Engine resets its snapshots automatically
and preserves the configured history limit because asset metadata changes form
a new undo baseline.

Use `asset list` to inspect all registered media, including assets that are not
yet referenced by a timeline. Video/audio records include container aliases
and metadata for every video and audio stream. The command returns versioned
manifest metadata as JSON without touching media files:

```sh
bun src/cli.mjs asset list video-projects/my-edit
```

The JavaScript API exposes the same operation as
`listProjectAssets(projectPath)`.

Use `asset unregister` to remove unused media from the project manifest and
timeline catalog. It refuses to unregister an asset referenced by any clip.
The source and proxy files stay on disk, so this operation does not discard
media; delete those files separately only when you have confirmed they are no
longer needed. The API returns the removed asset metadata and confirms that the
files were preserved:

```sh
bun src/cli.mjs asset unregister video-projects/my-edit unused-intro
```

The JavaScript API exposes the same operation as
`unregisterProjectAsset(projectPath, assetId)`.

`asset proxy create` generates an H.264, video-only proxy for a registered
video asset. The optional arguments set maximum dimension, CRF, and output
frame rate (defaults: 960 and 28, with no frame-rate conversion); valid ranges
are 160–3840 pixels, CRF 18–40, and frame rate 1–240 fps. A specified frame
rate normalizes source timestamps to a CFR proxy, which can help browser
previews of VFR media. Proxies preserve smaller source dimensions instead of
upscaling and force a keyframe every second to make timeline seeking faster.
Match the proxy frame rate to the project and enable proxy rendering. The
Engine records the proxy profile, fingerprint, and media metadata
in the asset manifest and reuses a matching current proxy. To use proxies for
draft review, set
`{ "useProxies": true }` in the timeline render options JSON. This switches
video clips to the smallest current proxy and leaves audio clips on registered
source media. `asset verify` checks proxy files too; a modified proxy is
regenerated when the same proxy settings are requested again. Regular final
renders continue using the original assets unless proxy use is explicitly
requested. The CLI uses cancellable FFmpeg processing; Ctrl+C stops proxy
generation and removes its staged output. JavaScript consumers can call
`await createAssetProxyAsync(projectPath, assetId, { signal, ...options })`.
Pass `onProgress(event)` to receive proxy preflight, FFmpeg encoding percentage,
integrity validation, and publication events. The CLI reports proxy progress on
stderr while keeping the final proxy record as JSON on stdout.

`asset preview` creates cached thumbnails and/or an audio waveform for a
registered asset. It returns source-relative thumbnail timestamps and paths,
plus min/max waveform samples that preview clients can draw at any zoom level.
Preview files live under `assets/previews/` and are keyed by the source hash and
generation settings; changed source media cannot silently reuse stale previews.
Pass an options JSON file to override `thumbnailIntervalSeconds` (default 2,
0.25–60), `thumbnailMaxDimension` (default 320, 80–1280), or `waveformPoints`
(default 2000, 32–20000). The JavaScript API is
`await generateAssetPreview(projectPath, assetId, { signal, ...options })`;
thumbnail extraction, waveform decoding, and media probing respond to the
signal. Pass `onProgress(event)` to receive integrity hashing, media probing,
thumbnail extraction, waveform decoding, and cache publication status. The CLI
writes these updates to stderr and keeps preview JSON on stdout; Ctrl+C cancels
active preview processes.

Media-analysis providers use the same injected approach. Their findings are
time-checked against the probed source and returned as suggestions for an AI or
human editor to review; the Engine does not turn them into automatic cuts:

For a local first-pass shot map, `detect-scenes` uses FFmpeg's scene-change
score and returns review-required `scene-cut` findings in the same normalized
analysis format. It accepts an optional JSON file with `threshold` (0.05–1,
default 0.35), `minimumSpacingSeconds` (0–60, default 0.5), and
`maximumFindings` (1–10000, default 2000). Raising the threshold finds only
more pronounced visual changes. This detects visual differences; it does not
identify semantic topics, camera quality, or whether a cut is editorially
useful. The JavaScript API is `detectSceneChangesAsync(mediaPath, options)` and
supports `AbortSignal` cancellation.

```sh
bun src/cli.mjs detect-scenes path/to/source.mp4 edits/scene-candidates.json
```

Scene candidates can guide a provider or editing agent when selecting ranges
for a rough cut, B-roll, or chapter markers. They do not create or apply edits
by themselves.

Generate a complete shot-review folder with a representative JPEG thumbnail for
each detected shot, a contact sheet, and `scene-review.json` mapping shot
indexes and time ranges to the images:

```sh
bun src/cli.mjs scene-review path/to/source.mp4 video-projects/review/source-shots
```

The default pack is bounded to 300 shots and a 60-frame contact sheet. Use an
options JSON file to adjust detection settings or set `maximumShots`,
`thumbnailSize`, `contactSheetLimit`, and `columns`; the contact sheet is capped
at 64 megapixels. The schema v2 pack includes the source SHA-256 identity. It is
staged and published as a new directory; an existing output directory is never
replaced.
All findings remain review-required, and the thumbnails do not infer scene
meaning. The API exposes `createSceneReviewPackAsync(mediaPath, outputDir, options)`
with cancellation and progress callbacks; the CLI reports progress on stderr
while writing the review manifest to stdout.

An editing agent can turn explicitly selected review shots into a dry-run B-roll
insertion plan. Register the same source media used to create the scene-review
pack as a video asset, then provide only the shot, timeline position, and
optional source trim selections:

```json
[
  {
    "shotIndex": 2,
    "timelineStartSeconds": 8,
    "sourceOffsetSeconds": 0.25,
    "durationSeconds": 2,
    "clipId": "market-broll-01"
  }
]
```

```sh
bun src/cli.mjs timeline plan-broll timeline.json scene-review.json broll-source video-broll placements.json edits/broll-plan.json
```

The command writes a `reviewRequired` plan with validated `add-clip` operations,
a before/after preview, and SHA-256 identities for the timeline and source.
It verifies the registered asset matches the media used by the scene-review
pack. It does not change the timeline or choose semantically relevant shots.
The selected source ranges must fit within their reviewed shot. Review the saved plan,
then explicitly apply it through the undoable command:

```sh
bun src/cli.mjs timeline apply-plan timeline.json edits/broll-plan.json
```

Application refuses if the timeline has changed since planning. The JavaScript
APIs are `planSceneReviewPlacements(timeline, sceneReview, assetId, trackId,
placements)` and `applyTimelineReviewPlan(timelinePath, plan)`.

```js
const { analysis } = await analyzeMediaWithProvider(mediaPath, {
  id: 'scene-detector',
  async analyze({ mediaPath, durationSeconds, media, options }) {
    return detector.inspect(mediaPath, { durationSeconds, media, ...options });
  },
});
```

Each normalized finding has a stable result-local ID, kebab-case type, start
time, optional end time, optional confidence, and optional description.
Providers may attach a validated `remove-range` suggestion with source bounds
and a reason. Convert explicit suggestions into a review-required EDL draft,
then approve it only after review:

```sh
bun src/cli.mjs analysis-to-edl edits/analysis.json edits/candidate-edl.json
bun src/cli.mjs approve-edl edits/candidate-edl.json edits/approved-edl.json
```

Candidate EDLs carry `reviewStatus: "needs-review"`; rendering, timeline
construction, and transcript retiming reject them until the explicit approval
command writes a separate approved file. Confidence filtering is optional via
an options JSON file containing `minConfidence` from 0 to 1.

For CLI workflows, pass a trusted JavaScript module that exports a provider as
its default export (or as `mediaAnalysisProvider` / `provider`). The module
receives normalized media metadata and optional provider settings; suggestions
are written to a new JSON file and existing output is never overwritten:

```sh
bun src/cli.mjs analyze path/to/source.mp4 path/to/provider.mjs edits/analysis.json provider-options.json
```

Keep provider credentials in the provider's own runtime configuration. The
Engine validates the results and does not store provider credentials.

The EDL is a JSON object with `schemaVersion`, `sourceDurationSeconds`, and
`cuts` entries containing source-time `sourceStart`, `sourceEnd`, and `reason`.

### Trim a voiceover

`detect-silence` reads any media file that has an audio stream, including a
voiceover with no picture (`.wav`, `.m4a`, `.mp3`, and other FFmpeg inputs).
The proposal is an EDL. Review it, approve it when it is marked
`needs-review`, then retime a transcript whose duration matches the source and
render the kept ranges:

```sh
bun src/cli.mjs detect-silence path/to/voiceover.wav edits/silence-proposal.json silence-options.json
bun src/cli.mjs retime path/to/transcript.json edits/silence-proposal.json edits/retimed.json
bun src/cli.mjs apply-edl path/to/voiceover.wav edits/silence-proposal.json output/voiceover.m4a cut-options.json
```

`detect-silence` writes a proposal you still review before rendering. When that
file has `reviewStatus` set to `needs-review`, run `approve-edl` and pass the
approved file to `retime` and `apply-edl`.

`silence-options.json` uses the same fields as the JavaScript API
(`noiseDb`, `minSilenceSeconds`, `paddingSeconds`). `cut-options.json` is
optional:

```json
{ "joinFadeMs": 12 }
```

`apply-edl` writes `.mp4` for a video source, and `.m4a` (AAC) or `.wav`
(16-bit PCM) for audio. The encoder follows the output extension. Any other
extension is rejected. An audio-only source cannot be written as `.mp4`.
`joinFadeMs` defaults to `0`, which leaves the current hard cut unchanged. A
positive value fades the audio in and out at every kept-range edge and is
clamped so one fade never lasts longer than half of that segment. It does not
fade the picture. The JavaScript API is
`renderCuts(inputPath, edl, outputPath, { joinFadeMs })`.

### Mix sound effects

`sfx` places sound-effect clips on a video or audio source at exact times. The
cue file is a JSON array. Each `file` path is resolved from that cue file's
directory. `at` is seconds, or an object with either `seconds` or `frame`. A
frame uses the source frame rate. An audio-only source has no frame rate, so
set `fps` in the options file when a cue uses `frame`.

```sh
bun src/cli.mjs sfx path/to/source.mp4 path/to/cues.json output/with-sfx.mp4 sfx-options.json
```

```json
[
  { "file": "click.wav", "at": 1.25, "gainDb": -6, "fadeInMs": 10, "fadeOutMs": 40 },
  { "file": "whoosh.wav", "at": { "frame": 36 } }
]
```

The original audio stays at its current level, and the sound effects are added
on top. `sfx-options.json` is optional:

```json
{ "duckUnderSpeech": true, "gainCapDb": -1 }
```

`duckUnderSpeech` compresses only the sound-effect bus while the source audio
is loud. It can be `true`, or an object with `thresholdDb` (-60 to 0, default
-24), `ratio` (1 to 20, default 4), `attackMs` (0.01 to 2000, default 10), and
`releaseMs` (0.01 to 9000, default 250). It follows the loudness of the source
audio. `gainCapDb` (-24 to 0) limits that same bus before the mix, so the
effects stay under the ceiling. Omit both options to keep each effect at its
own `gainDb`.

`gainDb` defaults to 0 and must be from -60 to 24. Fades default to 0. A cue
that starts at or after the end of the source is rejected. A missing file, a
file without audio, a fade longer than the placed clip, and an unknown field
are rejected before FFmpeg runs. Outputs use `.mp4`, `.m4a`, or `.wav`. `.mp4`
copies the source picture and requires a video input. `.m4a` and `.wav` write
audio only. An existing output is left in place.

The JavaScript API is `mixSfx(inputPath, cues, outputPath, options)`.
`parseSfxCues(cues, context)` checks the cue list. Paths passed to the API are
resolved from the current working directory. Sources with more than two
channels are mixed as stereo.

The `edit` command refuses to overwrite existing timeline, approved EDL,
retimed transcript, or render artifacts. It stores the source SHA-256 and
artifact paths in timeline lineage. To edit transcript words before rendering,
apply corrections with `transcript correct` and provide the corrected file to
`edit`. You can also build and render a generic timeline directly with the
JavaScript API (`createProjectTimeline`, `timelineFromEdl`, `editTimeline`,
`editTimelineBatch`, `editTimelineFile`, `undoTimelineFile`,
`redoTimelineFile`, `detachAudioFromTimelineClip`, `createTimelineHistory`,
`createCaptionTrack`, and `renderTimeline`).

Use `timeline inspect` to give an editing agent a compact, read-only view of the
project format, assets, ordered tracks, clip source and timeline ranges,
transitions, and audio settings before it proposes an edit:

```sh
bun src/cli.mjs timeline inspect timeline.json
```

The JavaScript API exports the same view through
`inspectTimeline(timeline)`. It validates the timeline first and does not write
or modify project files. Computed clip end times in the summary are rounded to
six decimal places to avoid floating-point display noise. Region flicker and
safe-zone checks are separate commands; see [Region render checks](#region-render-checks).

For bounded inspection, pass a versioned query file to the CLI or pass the same
object as the second argument to `inspectTimeline`:

```sh
printf '%s\n' '{"schemaVersion":1,"view":"window","startFrame":240,"endFrame":288,"limit":20}' > query.json
bun src/cli.mjs timeline inspect timeline.json query.json
```

`view` can be `summary`, `detail`, or `window`. Detail requires both `trackId`
and `clipId`. A window uses half-open project-frame bounds and returns clips
that intersect that range, ordered by track order, clip start, then clip ID.
The default page size is 50 and the maximum is 200. If `truncated` is true,
pass the returned `continuation` unchanged with the same window query to get
the next page. Continuations are tied to the full timeline fingerprint and
query; edits make them stale. Query results include only selected clip/track
fields and summaries for referenced assets, without asset paths. The original
no-query inspection remains available.

Generic edit operations can add/remove/reorder tracks and add/remove/duplicate clips, detach clip audio,
move clips within and between compatible tracks, trim/slip/split clips,
insert a synchronized gap or ripple-delete a time range across every track,
apply crossfades or clip-edge transitions, and preserve timeline validation at
each step. Gap insertion trims clips at the insertion point and shifts their
remaining segments and later clips while keeping source ranges, keyframes,
speed ramps, captions, and track synchronization aligned. Ripple deletion
trims or splits clips that straddle the cut, retimes later clips, and shortens
the project. Adding a clip or inserting a gap can extend project duration;
ordinary removal leaves it unchanged so existing downstream timing is preserved.
Cross-track moves preserve the clip id and all clip metadata, and require the
source and destination tracks to have the same kind. To move a video clip to a
different video layer, use `move-track` in an operation file:

```json
{
  "type": "move-track",
  "trackId": "video-main",
  "clipId": "interview-shot",
  "targetTrackId": "video-broll",
  "timelineStart": 8
}
```

For AI-proposed arbitrary time ranges, use `ripple-delete-range` with explicit
project-time boundaries. It applies the same cut to every track, preserves the
left/right clip segments, and retimes later clips, keyframes, audio automation,
and markers together:

```json
{ "type": "ripple-delete-range", "startSeconds": 12.4, "endSeconds": 13.1 }
```

The JavaScript API exposes this as
`rippleDeleteTimelineRange(timeline, startSeconds, endSeconds)`.

Use `set-track-state` to show or hide video/overlay tracks, mute or solo audio
tracks, lock either track kind, or adjust audio-track volume through the same
reviewable operation workflow.
Partial state updates preserve other settings, and `null` clears an override:

```json
{ "type": "set-track-state", "trackId": "music", "state": { "muted": true, "volume": 0.35 } }
```

Disable an individual clip without removing it from the timeline with
`set-clip-state`. Re-enable it with `enabled: true`, or clear the override with
`null`:

```json
{ "type": "set-clip-state", "trackId": "video-main", "clipId": "unused-take", "state": { "enabled": false } }
```

The JavaScript API exposes the same operation through
`setTimelineClipState(timeline, trackId, clipId, state)`.

Add a project-time marker for chapter points or review notes with `set-marker`.
Markers are stored in the edit timeline and returned by `inspectTimeline`; they
do not render into the video. Gap insertion moves markers at or after the
insertion point, and ripple deletion removes markers inside the cut and shifts
later markers with the retained edit:

```json
{
  "type": "set-marker",
  "marker": {
    "id": "review-audio-mix",
    "timeSeconds": 12.5,
    "label": "Review music level",
    "color": "#f59e0b"
  }
}
```

Use `remove-marker` with the marker id to delete it. The JavaScript API exposes
these operations as `setTimelineMarker(timeline, marker)` and
`removeTimelineMarker(timeline, markerId)`. Markers use stable kebab-case ids,
non-empty labels of at most 200 characters, optional six-digit hex colors, and
times within the project duration. OpenTimelineIO maps them to root-stack
markers; other interchange adapters may not preserve or display them.

To process every clip on a music track with the same chain, set its effects at
track level:

```json
{
  "type": "set-track-audio-effects",
  "trackId": "music",
  "audioEffects": [
    { "type": "lowpass", "frequencyHz": 16000 },
    { "type": "balance", "value": 0.15 }
  ]
}
```

Visual tracks accept `visible`; audio tracks accept `muted`, `solo`, `volume`, and
project-time `volumeKeyframes` through `set-track-state`. Both track kinds accept
`locked`. Lock or unlock it with a standalone operation:

```json
{ "type": "set-track-state", "trackId": "approved-footage", "state": { "locked": true } }
```

A locked track rejects clip edits and track-setting changes. Synchronized gap
insertion and ripple deletion are refused when they would change locked track
content. Unlock the track with `{"locked": false}` before editing it. Lock state
is preserved in Engine OpenTimelineIO metadata; OTIO itself has no portable
track-lock behavior.

Use the dedicated
`set-track-audio-effects` operation to replace or clear a track effect chain.
Its JavaScript API is
`setTimelineTrackAudioEffects(timeline, trackId, effects)`; pass `null` or an
empty array to clear it. Clip effects run first; then a track with effects is
mixed to one temporary stem and its chain runs across that full timeline.
Clip/track gain, fades, and timing ducking are preserved.

When one or more audio tracks have `solo: true`, draft and final timeline renders
include only unmuted solo tracks. Clear the solo override with `null` to return
to the full mix. Solo state is carried in Engine metadata during OpenTimelineIO
round trips.

Use `set-overlay` to reviewably change caption text, word timings, layout,
styling, keyword emphasis, or composition reference after adding the overlay
clip. The operation accepts validated overlay fields only, and `null` clears
optional overrides:

```json
{
  "type": "set-overlay",
  "trackId": "captions",
  "clipId": "caption-01",
  "properties": { "text": "A clearer caption", "fontSize": 48, "textAlign": "center" }
}
```

The JavaScript API is `setTimelineOverlay(timeline, trackId, clipId, properties)`.
Use `preview-edit` to inspect caption and layout changes before writing them.

Review the exact result before writing an edit. `preview-edit` prints the base
and result fingerprints, duration change, and each added, removed, or updated
project field, marker, track, clip, mix, or mastering setting as JSON. It does
not write a timeline file:

```sh
bun src/cli.mjs timeline preview-edit timeline.json edits/insert-gap.json
```

Add `--plan` to include an opt-in `reviewPlan` with the original operations and
base fingerprint. Save that object as a review-plan JSON file to apply it with
`timeline apply-plan`; the existing stale-revision check still applies:

```sh
bun src/cli.mjs timeline preview-edit timeline.json edits/insert-gap.json --plan
```

After reviewing the preview, apply the same operation plan to a new timeline
file. For example, save this as `edits/insert-gap.json`:

```json
{
  "type": "insert-gap",
  "timelineStart": 12.5,
  "durationSeconds": 2
}
```

Then write the result to a new timeline file:

```sh
bun src/cli.mjs timeline edit timeline.json edits/insert-gap.json timeline-edited.json
```

The operation file can also be a JSON array. The Engine applies each operation
in order, validates each intermediate timeline, and only writes the final file
if the entire batch succeeds:

```json
[
  { "type": "move", "trackId": "video-main", "clipId": "intro", "timelineStart": 0.5 },
  { "type": "transition", "trackId": "video-main", "clipId": "intro", "edge": "in", "transition": { "schemaVersion": 1, "type": "fade", "durationSeconds": 0.4 } }
]
```

Single-operation files remain supported. Existing output files are never
overwritten. The JavaScript API exposes the same behavior through
`editTimelineBatch(timeline, operations)`. `previewTimelineEdit(timeline,
operations)` returns the same validated change plan without modifying the input.

Replace a clip's media source through a reviewable `replace-asset` operation.
The clip keeps its timeline placement and visual/audio settings; provide new
source bounds when the old range does not fit the replacement. The operation
can also clear an incompatible playback rate or speed ramp with `null`, or
select/clear an audio stream:

```json
{
  "type": "replace-asset",
  "trackId": "video-main",
  "clipId": "b-roll-01",
  "assetId": "b-roll-alternate",
  "sourceIn": 2,
  "sourceOut": 5,
  "playbackRate": null,
  "reverse": false,
  "speedRamp": null
}
```

Use `timeline preview-edit` first to inspect the resulting clip changes. The
same operation is available as `replaceTimelineClipAsset` in the JavaScript API.

Detach the selected video clip's source audio into a synchronized audio clip.
This creates an audio track when the requested one does not exist and keeps
the video clip's source range, timeline placement, and playback rate or speed
ramp. Set `audioStreamIndex` to a zero-based ordinal to select a language or mic
track from a multi-audio source; registered assets expose each stream's codec,
channel layout, timing, language, and title. Edit the new audio clip
independently to create an L-cut or J-cut:

```json
{
  "type": "detach-audio",
  "trackId": "video-main",
  "clipId": "interview-shot",
  "audioTrackId": "interview-audio",
  "audioClipId": "interview-shot-audio",
  "audioStreamIndex": 1
}
```

For interactive workflows, wrap a timeline in bounded in-memory undo/redo
history. Failed edits leave the history untouched, each returned timeline is an
isolated snapshot, and applying a new edit after undo clears the redo branch:

```js
const history = createTimelineHistory(timeline, { limit: 100 });
history.applyBatch([
  { type: 'move', trackId: 'video-main', clipId: 'intro', timelineStart: 1 },
  { type: 'transition', trackId: 'video-main', clipId: 'intro', edge: 'in', transition: { schemaVersion: 1, type: 'fade', durationSeconds: 0.4 } },
]);
const reviewed = history.undo();
const restored = history.redo();
```

The history stores timeline snapshots in memory; save approved project files
separately through the consumer's normal persistence flow. For CLI agents and
other one-shot processes, persistent history operates directly on a timeline
file and keeps a bounded hidden sidecar beside it:

```sh
bun src/cli.mjs timeline preview-edit timeline.json edits/move-intro.json
bun src/cli.mjs timeline project-edit timeline.json edits/move-intro.json
bun src/cli.mjs timeline undo timeline.json
bun src/cli.mjs timeline redo timeline.json
bun src/cli.mjs timeline history timeline.json
```

The first edit creates `.timeline.json.history.json`; the default history limit
is 20 snapshots. Pass a limit on the first `project-edit` call to choose a
different bound. A failed or interrupted two-file update is recovered from its
atomic history journal on the next command; a lock serializes concurrent CLI
edits and stale locks from exited processes are cleared. If the timeline was edited outside
that history, the CLI reports the mismatch; use
`timeline history timeline.json reset [limit]` to begin a new history from the
current timeline.

For a crossfade between adjacent clips, apply a timeline edit before rendering:

```js
const transitioned = editTimeline(timeline, {
  type: 'crossfade',
  trackId: 'video-main',
  clipId: 'intro',
  incomingClipId: 'main',
  durationSeconds: 0.35,
});
```

Set `allowOverlap: true` on the track and place the incoming clip so it overlaps
the outgoing clip by `durationSeconds`. The operation verifies that timing and
configures opacity fades for video/text or volume fades for audio. Tracks still
control compositing order.

For reusable clip-edge transitions, assign a versioned fade or directional wipe
to a video or overlay clip:

```js
const transitioned = editTimeline(timeline, {
  type: 'transition',
  trackId: 'video-main',
  clipId: 'main',
  edge: 'in',
  transition: { schemaVersion: 1, type: 'wipe', direction: 'left', durationSeconds: 0.5 },
});
```

Use `edge: 'out'` for the clip end, or `transition: null` to remove the edge
transition. Wipes accept `left`, `right`, `up`, and `down`; both clip edges can
have transitions when their durations do not overlap. Fade transitions cannot
share opacity animation with that clip, and wipes cannot share a static mask.

Video clips and text/composition overlays can define clip-local visual
keyframes. `x`, `y`, `width`, and `height` are normalized to the canvas;
`opacity` ranges from 0 to 1, and `rotationDegrees` rotates around the element
center. Video clips can animate `objectPositionX` and `objectPositionY` from 0
to 1 to reframe media inside its existing `object-fit` viewport, and `zoom`
from 1× to 4× to scale the media inside a clipped, fixed-size viewport. Use
object-position keyframes to pan the zoom focus without moving the clip's
timeline bounds. Visual filter values include `brightness`, `contrast`, and `saturation`
(0–5), `blurPixels` (0–100), and `hueDegrees` (-360–360). Each keyframe time is
relative to its clip and the first keyframe must be at 0. Values interpolate to
the next keyframe; `ease` is optional and uses an allowlisted GSAP ease. The
last value holds through the clip end. Opacity keyframes cannot be combined
with clip fade fields. Use an `eases` map for per-property easing when one
keyframe changes multiple properties with different curve segments. Trim and
split operations rebase these easing ranges to preserve motion continuity.
An easing slice is represented as `{ type: 'range', name: 'power2.out',
from: 0.5, to: 1 }`, where `from` and `to` select a normalized part of the
allowlisted curve. The validator rejects unrecognized ease names and ranges.

Video and overlay clips also accept validated static masks: `circle` with
`centerX`, `centerY`, and `radius`; `ellipse` with `centerX`, `centerY`,
`radiusX`, and `radiusY`; or `rect` with normalized `x`, `y`, `width`, and
`height`. These are timeline data, not arbitrary CSS values. Animate a mask
with the `maskProgress` keyframe property from 0 to 1; it scales the chosen
shape from its center to its configured bounds. The first keyframe must include
`maskProgress`, and the clip must define a static mask.

Use `regionEffects` on a video clip to apply blur or pixelation only inside a
static mask. The effect clip follows the source clip's timing and framing, and
the source media remains unchanged. Blur accepts `blurPixels` from 1 to 100;
pixelation accepts an integer `blockSizePixels` from 2 to 128, measured against
the rendered project canvas. Region effects are available through
`set-region-effects` in timeline edits and `setTimelineClipRegionEffects` in the
JavaScript API. Pass an empty list or `null` to clear all region effects from a
clip.

```json
{
  "type": "set-region-effects",
  "trackId": "video-main",
  "clipId": "screen-recording",
  "regionEffects": [
    {
      "type": "blur",
      "mask": { "type": "rect", "x": 0.68, "y": 0.06, "width": 0.24, "height": 0.12 },
      "blurPixels": 18
    },
    {
      "type": "pixelate",
      "mask": { "type": "circle", "centerX": 0.5, "centerY": 0.5, "radius": 0.1 },
      "blockSizePixels": 12
    }
  ]
}
```

Video and overlay clips may set an allowlisted CSS `blendMode` to composite
against lower visual layers. Supported modes are `normal`, `multiply`,
`screen`, `overlay`, `darken`, `lighten`, `color-dodge`, `color-burn`,
`hard-light`, `soft-light`, `difference`, `exclusion`, `hue`, `saturation`,
`color`, and `luminosity`. For example, `blendMode: 'screen'` can lighten a
lower layer while preserving its dark areas. Blend modes are isolated to the
project canvas and cannot be applied to audio clips.

```js
const clip = {
  id: 'b-roll',
  assetId: 'camera',
  sourceIn: 0,
  sourceOut: 4,
  timelineStart: 2,
  durationSeconds: 4,
  keyframes: [
    { time: 0, properties: { x: 0.5, y: 0.1, width: 0.4, height: 0.8, opacity: 0 } },
    { time: 1, properties: { x: 0.3, opacity: 1 }, ease: 'power2.out' },
    { time: 4, properties: { x: 0.1, rotationDegrees: -3 } },
  ],
};
```

Animated bounds must stay within the canvas. Keyframes are part of the
schema-version-1 timeline object and use the same JavaScript renderer as other
timeline operations. AI workflows can replace or clear clip keyframes with the
reviewable `set-keyframes` timeline operation. It works in a batch and with
`timeline preview-edit`, so proposed motion can be inspected before saving:

```json
{
  "type": "set-keyframes",
  "trackId": "video",
  "clipId": "b-roll",
  "keyframes": [
    { "time": 0, "properties": { "x": 0.5, "width": 0.4 } },
    { "time": 2, "properties": { "x": 0.2, "width": 0.6 }, "ease": "power2.out" }
  ]
}
```

Set `keyframes` to `null` to remove the animation. The JavaScript API exposes
`setTimelineClipKeyframes(timeline, trackId, clipId, keyframes)`.

### Color correction and grading

Use `colorGrade` on a clip on a video track. It accepts an inline grade object
or a preset ID from the timeline's top-level `colorGradePresets` map. Both video
and still images use the same grading controls.

Use a batch with `timeline edit` or `timeline project-edit` to define and apply
a reusable grade. The following batch uses an existing 3D LUT at
`assets/looks/soft.cube` inside the project.

```json
[
  {
    "type": "set-color-grade-presets",
    "colorGradePresets": {
      "soft-warm": {
        "exposure": 0.25,
        "temperature": 0.2,
        "tint": -0.05,
        "lift": [0.01, 0.01, 0.02],
        "gamma": [1.05, 1, 1],
        "gain": [1, 1, 0.95],
        "curves": { "rgb": [[0, 0], [0.5, 0.55], [1, 1]] },
        "selectiveHue": [
          { "centerDegrees": 210, "widthDegrees": 70, "saturation": 0.8 }
        ],
        "lut": { "path": "assets/looks/soft.cube", "colorSpace": "srgb", "intensity": 0.65 }
      }
    }
  },
  {
    "type": "set-color-grade",
    "trackId": "video-main",
    "clipId": "b-roll",
    "colorGrade": "soft-warm"
  }
]
```

The SDK exposes `setTimelineClipColorGrade(timeline, trackId, clipId, colorGrade)`
and `setTimelineColorGradePresets(timeline, colorGradePresets)`. Pass `null` to
clear a grade or the preset map. Setting the preset map replaces it in full.
A preset must exist as long as any clip references it. Use `timeline inspect`
to see the clip assignments and the preset map, or `timeline preview-edit` to
review proposed changes.

| Control | Range and behavior |
| --- | --- |
| `exposure` | −4 to +4 stops in linear light. Default 0. |
| `temperature`, `tint` | −1 to +1, default 0. Positive temperature warms red relative to blue. Positive tint shifts green toward magenta. These controls balance RGB channels. |
| `lift`, `gamma`, `gain` | RGB triplets in channel order. Lift is −1 to 1, gamma is 0.1 to 4, and gain is 0 to 4. Defaults are `[0, 0, 0]`, `[1, 1, 1]`, and `[1, 1, 1]`. |
| `curves` | Use `rgb`, `red`, `green`, or `blue` with 2 to 32 normalized `[input, output]` points per channel. Inputs increase strictly from 0 to 1. Each curve interpolates linearly between points. |
| `selectiveHue` | Up to eight HSV ranges, applied in order. Use `centerDegrees` from 0 to 360, `widthDegrees` from 30 to 360, optional `hueDegrees` from −180 to 180, and optional `saturation` from 0 to 2. The shift and saturation multiplier are strongest at the center and taper to zero adjustment at the edges. Gray pixels stay neutral. |
| `lut` | A project-relative `.cube` path, an explicit `colorSpace` of `srgb` or `linear-srgb`, and optional `intensity` from 0 to 1 (default 1). Intensity blends the LUT result with the corrected image in display RGB. |

The grade runs exposure and white balance first, then lift, gamma, and gain,
the master and per-channel curves, selective hue, and the LUT. The correction
stage uses a 33×33×33 interpolated grid. Existing visual keyframes still apply
in the compositor after the grade.

Use SDR media in the sRGB/BT.709 gamut, with source RGB values treated as
sRGB-encoded after decoding. `linear-srgb` converts to linear light around the
LUT lookup. Convert HDR, log, and wide-gamut footage to SDR before grading.
Graded still images retain their alpha channel. The graded video proxy is opaque.

The LUT reader accepts 3D cubes with an edge size of 2 to 65, red changing
fastest, and optional `DOMAIN_MIN`/`DOMAIN_MAX` or `LUT_3D_INPUT_RANGE`.
The renderer clamps values outside the LUT's input domain to its edge.
Use `timeline validate <timeline.json> <project>` to validate LUT files and
settings together. Keep LUT files inside the project so `.aivee` packages
and templates can bundle them. Composition namespaces preset IDs and rebases
LUT paths for each section.

Use `timeline render-range <project> <timeline.json> <start> <end> <out.mp4>`
to preview the grade, and `timeline render` for the whole timeline. Both use
the same grade and preserve source timing and separate audio tracks. Each
render prepares a temporary graded source per asset, stream, and grade in use,
including range previews.

### Clip framing and playback

Use `set-framing` to reviewably change a video's static fit or normalized
viewport after adding it to the timeline. Partial updates preserve unspecified
fields; set a field to `null` to restore its inherited/default value:

```json
{
  "type": "set-framing",
  "trackId": "video",
  "clipId": "b-roll",
  "framing": { "fit": "cover", "x": 0.1, "width": 0.8 }
}
```

The JavaScript API exposes `setTimelineClipFraming(timeline, trackId, clipId,
framing)`. Timeline validation checks the resulting crop and viewport bounds.

Set a constant `playbackRate` from `0.1` to `5` on video or audio clips. The
source range must equal `durationSeconds * playbackRate`. Rendering creates a
temporary FFmpeg proxy for the selected source range (video is re-encoded;
audio uses pitch-preserving `atempo`) and removes it afterward. Original assets
and the saved timeline remain unchanged.

Set `reverse: true` on a video or audio clip to play its selected source range
backward. It can combine with a constant `playbackRate`, but not with
`speedRamp`. Rendering creates a temporary reversed media proxy and removes it
afterward. FFmpeg's reverse filters buffer the selected clip, so memory use
grows with the clip's duration and resolution. Reverse playback is not represented by the
OpenTimelineIO interchange profile. Detaching a reversed video clip copies the
reverse setting to its audio clip. Trim and split preserve the reverse source
direction. To change it as a reviewable edit, use the
`set-reverse` timeline operation with the CLI or `setTimelineClipReverse` API:

```json
  { "type": "set-reverse", "trackId": "video", "clipId": "shot-1", "reverse": true }
```

The `doctor` command and `getEngineCapabilities()` report whether the FFmpeg
`reverse` and `areverse` filters are available. Rendering checks the filter
needed by each reversed track before it creates temporary media.

For a smooth speed ramp, set source-relative `speedRamp` points instead of a
constant `playbackRate`:

```js
import { speedRampDuration } from 'aivee';

const speedRamp = [
  { sourceOffset: 0, playbackRate: 1, ease: 'easeInOutCubic' },
  { sourceOffset: 2, playbackRate: 2 },
];
const clip = {
  sourceIn: 0,
  sourceOut: 2,
  durationSeconds: speedRampDuration(speedRamp),
  speedRamp,
};
```

The `ease` field on a point controls the outgoing segment. Supported curves are
`linear`, `easeIn`, `easeOut`, `easeInOut`, `easeInCubic`, `easeOutCubic`, and
`easeInOutCubic`; omitted easing defaults to `linear`. The renderer samples
eased rate curves into bounded linear segments for video timestamp mapping and
audio automation. The clip duration is `integral(ds / playbackRate(s))` over
its source range; the first point starts at offset 0 and the last ends at
`sourceOut - sourceIn`. Use the reviewable `set-speed` edit operation to set a
constant rate, replace a speed ramp, or reset to normal speed. It recalculates
clip duration and scales clip-local animation, fades, transitions, word timing,
and volume automation to preserve their relative timing:

```json
{
  "type": "set-speed",
  "trackId": "video-main",
  "clipId": "shot-1",
  "speed": { "playbackRate": 1.5 }
}
```

Pass `null` for `playbackRate` or `speedRamp` to reset to normal speed. The
same operation is exposed as `setTimelineClipSpeed`.
Rates must stay between 0.1× and 5×. Use the exported `speedRampDuration`
helper to compute the required clip duration. The video proxy maps frame
timestamps through the curve. Audio uses pitch-preserving FFmpeg `rubberband`
commands sampled at up to 50 ms source intervals, then pads or trims to the
clip's exact timeline duration. Audio speed ramps require an FFmpeg build with
the `rubberband` filter; the renderer reports a clear error when it is missing.
The `doctor` command reports whether the filter is available. Trim and split
operations rebase speed curves and visual keyframes at the edit point.

Audio tracks and clips accept `volume` from 0 to 1, and audio clips accept
`fadeInSeconds` and `fadeOutSeconds`.

Use `set-audio-state` to reviewably change an audio clip's static volume, fade
durations, or selected source audio stream. Partial updates preserve unspecified
fields; `null` restores the inherited/default value:

```json
{
  "type": "set-audio-state",
  "trackId": "narration",
  "clipId": "voice-over",
  "state": { "volume": 0.8, "fadeInSeconds": 0.2, "audioStreamIndex": 0 }
}
```

The JavaScript API is
`setTimelineClipAudioState(timeline, trackId, clipId, state)`. Timeline
validation checks the selected stream and clip-bound fade durations.

Video clips can select a zero-based video-stream ordinal with
`videoStreamIndex`. Registered assets expose stream ordinals and their FFmpeg
stream indexes in `videoStreams`. Use `set-video-state` to reviewably change or
clear the selection; rendering creates a temporary clip proxy for the chosen
stream and leaves the source media unchanged:

```json
{
  "type": "set-video-state",
  "trackId": "video-main",
  "clipId": "interview-shot",
  "state": { "videoStreamIndex": 1 }
}
```

The JavaScript API is
`setTimelineClipVideoState(timeline, trackId, clipId, state)`. The same
selection can be supplied when replacing a clip asset with `videoStreamIndex`.

For changing clip gain over time, use `volumeKeyframes`. Times are relative to
the audio clip, begin at 0, and interpolate linearly between points. The last
value holds through the clip end. Trim, split, gap insertion, and ripple delete
preserve the curve. Use `set-volume-keyframes` or the
`setTimelineClipVolumeKeyframes` API to reviewably replace the curve; pass
`null` or an empty array to clear it.

```json
{
  "type": "set-volume-keyframes",
  "trackId": "narration",
  "clipId": "voice-over",
  "volumeKeyframes": [
    { "time": 0, "volume": 1 },
    { "time": 2.5, "volume": 0.35 },
    { "time": 4, "volume": 1 }
  ]
}
```

Audio tracks can also define `volumeKeyframes` to automate the track fader over
project time. These points start at time 0, use linear interpolation, and hold
the last value. Clip and track automation multiply together with static track
  and clip gain. `set-track-state` can replace the track curve; pass `null` to
  clear it. Gap insertion and ripple deletion preserve its timing:

```json
{
  "type": "set-track-state",
  "trackId": "music",
  "state": {
    "volumeKeyframes": [
      { "time": 0, "volume": 0.7 },
      { "time": 5, "volume": 0.25 },
      { "time": 12, "volume": 0.7 }
    ]
  }
}
```

Audio clips can also define an ordered `audioEffects` array. The supported
effects are `equalizer` (`frequencyHz`, `gainDB`, optional `q`), `highpass` or
`lowpass` (`frequencyHz`, optional `order` 1–2), `compressor` (`thresholdDB`,
`ratio`, optional attack/release and makeup gain), and `denoise`
(`reductionDB`, 0.01–30). `balance` takes a `value` from `-1` (left) to `1`
(right), with `0` centered. Effects are applied to a temporary clip proxy,
leaving the registered source unchanged. Denoise requires the `afftdn` filter;
stereo balance requires `stereotools`. `doctor` and `capabilities` report these
and other audio filter availability. Render preflight checks all filters
required by selected clip/track effects, sidechain, and mastering settings
before creating temporary media.
Audio tracks may define the same `audioEffects` array; the Engine mixes the
track's clips to a temporary stem, then applies the track chain across that
complete stem. Use `set-track-audio-effects` to replace or clear the track
chain without editing the timeline file by hand.
Use the reviewable `set-audio-effects` operation or the
`setTimelineClipAudioEffects` API to apply or replace this ordered list. Pass
`null` or an empty array to clear it.

```json
{
  "audioEffects": [
    { "type": "highpass", "frequencyHz": 80 },
    { "type": "denoise", "reductionDB": 12 },
    { "type": "compressor", "thresholdDB": -20, "ratio": 3 },
    { "type": "balance", "value": -0.2 }
  ]
}
```

Keep the final `audioMastering` stage for whole-mix processing such as loudness,
final equalization, limiting, and output channel layout.

To duck a music track while narration clips are active, add this to the timeline:

```js
timeline.audioMix = {
  // Clip-timing ducking remains available without signal analysis.
  ducking: [{
    sourceTrackId: 'narration',
    targetTrackId: 'music',
    attenuation: 0.22,
    attackSeconds: 0.12,
    releaseSeconds: 0.3,
  }],
  // Or compress the music from the actual narration signal.
  sidechain: [{
    sourceTrackId: 'narration',
    targetTrackId: 'music',
    thresholdDb: -24,
    ratio: 4,
    attackSeconds: 0.01,
    releaseSeconds: 0.25,
  }],
};
```

`attenuation` is a multiplier on the target's current volume while source clips
are active. This timing-based option compiles with track/clip gain and fades to
one automation envelope. `sidechain` instead listens to the source track's
rendered signal and applies FFmpeg sidechain compression to target clips. Its
defaults are -24 dB threshold, `4:1` ratio, 10 ms attack, and 250 ms release.
Threshold is limited to -60–0 dB, ratio to `1:1–20:1`, attack to 0.01–2000 ms,
and release to 0.01–9000 ms. The detector stem uses source track/clip gain and
fades; output track/clip gain and fades remain applied by the timeline renderer.
This is broadband compression, not speech recognition or phoneme-aware audio
mixing. Final settings still need listening review on varied real material.
Use the reviewable `set-audio-mix` edit operation or
`setTimelineAudioMix(timeline, audioMix)` API to replace these rules; pass
`null` to clear them.

Optional final-mix loudness mastering is configured on the timeline:

```js
timeline.audioMastering = {
  integratedLoudnessLUFS: -16,
  truePeakDBTP: -1.5,
  loudnessRangeLU: 11,
  equalizer: [{ frequencyHz: 120, gainDB: 2, q: 1 }],
  limiter: { limitDBFS: -1, attackMs: 5, releaseMs: 80 },
  channelLayout: 'stereo',
};
```

Defaults are -16 LUFS, -1.5 dBTP, and 11 LU. The renderer analyzes the final
mix and uses two-pass FFmpeg `loudnorm` when the measurements are finite;
unmeasurable non-silent audio falls back to single-pass dynamic normalization.
Fully silent audio is re-encoded without loudness filtering because it has no
measurable level to normalize. Before replacing the unmastered render, the
encoded output is checked for duration, dimensions, and audio presence. GIF
output cannot be mastered because GIF has
no audio stream. Accepted ranges are -70 to -5 LUFS, -9 to 0 dBTP, and 1 to
50 LU, respectively.
Equalizer bands accept 20–20000 Hz, ±18 dB, and Q values from 0.1 to 10 (up to
10 bands). The optional limiter accepts a -20 to 0 dBFS ceiling, 0.1–80 ms
attack, and 10–1000 ms release. Equalization is applied before loudness analysis
and normalization; the limiter runs at the end of the final mix chain. These
controls need listening review against varied real material before mix presets
can be recommended.
`channelLayout` can request a mono or stereo final mix; the encoded channel count
is checked before the mastered render replaces its input. Use the reviewable
`set-audio-mastering` edit operation or
`setTimelineAudioMastering(timeline, settings)` API to replace settings; pass
`null` to clear mastering.

Silence and repeated-word detection produce proposals only. Review and save the
approved cuts in the versioned EDL format before applying them. Source media,
transcripts, EDLs, and render outputs are kept separate; commands refuse to
overwrite existing outputs.

The CLI and JavaScript package exports are the engine interface. Editing agents,
plugins, and creator-facing workflows can be built as separate consumers. See
[`docs/architecture.md`](architecture.md) for contracts and runtime
requirements, and [`docs/handoff.md`](handoff.md) for the full project
context, validation state, and consolidated remaining-work checklist.

## Region render checks

### Delivered audio

`qa audio` measures decoded loudness in the delivered media file. It checks the
selected audio stream after encoding and does not alter the file. Pass a JSON
target object to compare the measured values; without targets it reports
measurements and state only. A local preview does not certify whole-program
delivery loudness. Missing FFmpeg tools or the `loudnorm` filter are reported as
tool diagnostics, separately from failed targets.

```sh
bun src/cli.mjs qa audio renders/final.mp4
bun src/cli.mjs qa audio renders/final.mp4 audio-targets.json
```

The target file can contain `integratedLoudnessLUFS` with optional
`toleranceLU`, `maxTruePeakDBTP`, and `maxLoudnessRangeLU`. Integrated loudness
uses an exact match when `toleranceLU` is omitted; the report records this as a
zero tolerance. For example:

```json
{
  "integratedLoudnessLUFS": -16,
  "toleranceLU": 1,
  "maxTruePeakDBTP": -1.5
}
```

The JavaScript API is `inspectAudioQuality(mediaPath, { targets, audioStream })`.
`audioStream` is the zero-based ordinal among audio streams and defaults to 0.
The report includes stream identity, decoded integrated LUFS, true peak in dBTP,
loudness range, timing deltas, explicit `measured`, `silent`, `missing`, or
`unmeasurable` state, and named target violations. `passed` is `null` when no
targets were supplied. The CLI exits 1 when a target fails or cannot be measured.

### Flicker, safe zones, and layout

`qa flicker` measures a rendered video inside one or more named regions.
`qa safe-zone` checks timeline layer bounds, including captions, or
caller-supplied boxes against a safe rectangle. Both commands print JSON
and do not write a file. The process exits with status 1 when `passed` is
false.

Regions and safe zones use frame-relative units. Omit `unit` for fractions of
the frame (`0.5` is halfway). Set `unit` to `percent` or `pixel` for the other
forms. A rectangle is `x`, `y`, `width`, and `height`, or edges `x0`, `y0`,
`x1`, and `y1`. A safe zone can instead use non-negative margins `left`,
`right`, `top`, and `bottom`. Ids are kebab-case. Nothing in these checks is
tied to a frame size, platform, brand, or language.

```sh
bun src/cli.mjs qa flicker render.mp4 flicker-options.json
bun src/cli.mjs qa safe-zone timeline.json safe-zone-options.json
bun src/cli.mjs qa layout timeline.json layout-options.json
```

`qa layout` checks only the objects and constraints named in its options file.
It is read-only and prints a JSON report with clip ids, constraint indexes, and
pixel deltas. No layout metadata is saved to projects or templates, and no
grid is added to production renders. The JavaScript API exports
`createCanvasLayout`, `snapCanvasBounds`, `alignCanvasBounds`,
`distributeCanvasBounds`, and `inspectCanvasLayout`.

```json
{
  "layout": { "columns": 4, "rows": 2, "margin": 48, "gutter": 24 },
  "constraints": [
    { "type": "grid", "clipIds": ["title", "chart"], "exceptions": ["chart"] },
    { "type": "align", "axis": "horizontal", "edge": "center", "clipIds": ["title", "subtitle"] },
    { "type": "distribution", "axis": "vertical", "clipIds": ["row-a", "row-b", "row-c"] }
  ]
}
```

Grid constraints snap-check the left/top edges by default; use `horizontal`
(`left`, `center`, `right`) and `vertical` (`top`, `center`, `bottom`) to
choose anchors. Constraints can include `sampleTimes` in clip-local seconds to
check animated bounds explicitly. Without sample times, QA checks the clip's
base bounds and leaves keyframed movement alone. `tolerancePixels` defaults to
one pixel. Exceptions are excluded only from the constraint where they are listed.

For alignment at the same displayed project frame, use `projectFrames` instead
of `sampleTimes`. Supply 1–18000 distinct, zero-based integer frame indexes.
Each clip is sampled at its own local time, relative to the shared project
clock. Only active clips on visible tracks participate: disabled clips and
clips with zero keyframed opacity are omitted, and the end of a clip is
exclusive. Grid needs one active clip, alignment two, and distribution three.

```json
{
  "constraints": [
    { "type": "align", "axis": "horizontal", "edge": "left",
      "clipIds": ["title", "subtitle"], "projectFrames": [30, 45, 60] }
  ]
}
```

The optional `projectFrameSamples` report records each frame, project seconds,
active clip IDs and status (`checked`, `not-applicable`, or `unsupported`).
A frame with insufficient active clips is not checked. A frame containing
opaque authored compositions or 3D scenes is unsupported rather than guessed.
Violations include the frame and project time. A report with no applicable
check for any requested frame constraint, or with unsupported coverage, has
`passed: null` unless a violation is found; the CLI exits 1 for incomplete or
failed checks. This is placement-rectangle QA only, not rendered pixel
inspection, glyph measurement, occlusion, fades, masks, or transformed visual
bounds. Legacy clip-local checks and reports are unchanged.

#### Pre-render placement and motion

Use these opt-in constraints with `qa layout` and explicit `projectFrames`.

| Type | Scope and settings |
| --- | --- |
| `bounds` | Selected clips. Checks overflow and empty placement; `minPixels` adds minimum canvas edge padding. |
| `overlap` | Exactly two clips. Checks intersecting axis-aligned placement bounds, including rotation. Set `intentionalOverlap: true` to record an exemption for this pair and frame selection. |
| `spacing` | Exactly two clips. Checks a gap of at least `minPixels` on the `horizontal` or `vertical` `axis`. |
| `motion` | Selected clips. Checks edge movement against `maxPixelsPerFrame` where the same clip was active on the preceding frame. `expectedCuts` exempts exact destination frames in this rule. |
| `short-lived` | Selected clips. Checks visible runs starting on a selected frame; `minFrames` is 2–120. Sample all candidate start frames for complete coverage. |

A rule has `severity: "error"` by default. Set `"warning"` to report its
findings without failing the command. Bounds, spacing, and overlap accept
`tolerancePixels` (default: one). Findings name the affected clip or pair and
project frame. The combined preflight budget is 18,000 clip-frame samples.
Coverage is limited to requested frames, and treats keyframed opacity zero
as inactive. Use rendered proof for text, clipping by masks, fades, other transforms,
opaque compositions, and 3D. Assess style and readability in human review.

Flicker options:

| Field | Default | Meaning |
| --- | --- | --- |
| `regions` | full frame, id `frame` | Named rectangles that must lie inside the frame |
| `metric` | `both` | `luminance`, `pixel`, or `both` |
| `luminanceSpike` | `8` | Gray-level change, from 0 to 255, required on both sides of a peak or dip |
| `toggleThreshold` | `12` | Mean absolute pixel change, from 0 to 255, required against both neighbors |
| `toggleNeighborRatio` | `0.5` | Neighbors must differ by less than this fraction of the toggle |
| `maxAnalysisDimension` | `160` | Longest side of the downscaled gray analysis image, from 16 to 640 |
| `maxFrames` | `18000` | Frame limit. The check fails instead of truncating |

A luminance spike is a one-frame peak or dip. A pixel toggle is a single-frame
blip: that frame differs from both neighbors, and the neighbors still match
each other. A sustained cut raises `maxPixelDelta` and is not a flicker event.
The JavaScript API is `inspectRegionFlicker(videoPath, options)`.

Safe-zone options:

| Field | Default | Meaning |
| --- | --- | --- |
| `preset` | `title-safe` | `full`, `action-safe` (5%), `title-safe` (10%), or `vertical-social` |
| `safeZone` | unset | Explicit rectangle or margins. Replaces `preset` |
| `subjects` | `overlays` | `overlays`, `text`, or `all` visual clips |
| `clipIds` | all selected subjects | Timeline clip ids to check |
| `boxes` | none | Extra boxes with optional `timeSeconds` and `durationSeconds` |
| `tolerancePixels` | `0.5` | Allowed overflow before an edge is a violation |
| `minOpacity` | `0.02` | Skip a sample whose opacity keyframe is below this |
| `ignoreFullFrame` | `true` | Skip a box that covers the whole frame |
| `fps` | timeline or boxes document | Frame rate used for boxes that have no timeline |

`vertical-social` is a generic tall-frame margin (`left` 0.06, `top` 0.14,
`right` 0.06, `bottom` 0.2) for a frame near `9:16`. It is not a platform
specification. Any preset or explicit safe zone replaces it. The report names
the preset only when an explicit `safeZone` was not passed.

The check uses each layer's rectangle. Text clips use the same default
placement as caption layout (`x` 0.08, `y` 0.76, `width` 0.84, `height` 0.16)
when those fields are omitted. That default sits outside the 10% `title-safe`
inset and inside the 5% `action-safe` inset. Visual keyframes for `x`, `y`,
`width`, `height`, `rotationDegrees`, and `opacity` are sampled at rendered
frame times (`frame / fps`). A layer is visible on `[start, start + duration)`,
so the sample at the exact end time is not a rendered frame. `startFrame` and
`endFrame` are the inclusive rendered frames in a violation. A steady layer
reports that whole span, so its `endSeconds` is exclusive. A moving layer's
`endSeconds` is the time of `endFrame`. A property that first appears
after the clip starts moves from the layer's placement value, matching render.
Rotation uses the axis-aligned bounds of the rectangle rotated around its
center. Hidden tracks, disabled clips, and samples below `minOpacity` are
skipped. A boxes document needs `width`, `height`, and a `boxes` array; `fps`
is optional. The JavaScript API is `inspectRegionSafeZone(timelineOrBoxes, options)`.
Preset margins are also available from `listSafeZonePresets()` and `SAFE_ZONE_PRESETS`.

## OpenTimelineIO interchange

The optional OTIO bridge imports and exports standard external-media clips and
gaps. Install the pinned Python adapter, then use a project timeline:

```powershell
python -m pip install -r requirements-otio.txt
bun src/cli.mjs timeline export-otio video-projects/my-edit timeline.json review.otio
bun src/cli.mjs timeline import-otio video-projects/my-edit edit.otio imported-timeline.json
```

The bridge uses the maintained OpenTimelineIO Python library; the Node.js API
and other Engine features work without it. OTIO files reference media by path
and do not embed media. The profile supports video/audio tracks, nested track
stacks and nested compositions inside tracks flattened into ordered Engine
tracks, cuts, gaps, root-stack markers, standard `SMPTE_Dissolve` transitions
on import, track enabled state, and project duration including trailing gaps.
Engine track lock and solo state are stored in the namespaced metadata; OTIO has
no portable track-lock state. Imported dissolves become overlapping clips with
video opacity fades or audio crossfades. Constant-rate retiming uses OTIO's
`LinearTimeWarp`; imported clip duration is calculated from the source span and
playback rate. Variable speed ramps and retimed crossfades remain unsupported.
Import applies a trimmed track's source range to its clips and gaps; it rejects
trims that partially cut transitions. Trimmed stacks are applied to direct tracks;
nested or combined stack/track trims remain unsupported. Import also rejects
custom transition types, other overlaps, third-party effects, nested-composition
trims combined with parent-track trims, and remote media references. Clip enabled
state is retained on import and export. Export converts explicitly faded two-clip overlaps into standard
`SMPTE_Dissolve` transitions. Unmarked or chained overlaps are rejected rather
than silently reinterpreted. Standalone fades, clip-edge transitions, clip
settings, track-level audio effects and automation, and overlay tracks are
retained in namespaced metadata for Engine round trips. Crossfade participants
with additional Engine-only clip settings are rejected because splitting those
clips would change the settings' timing or scope.
Crossfade offsets and source ranges are derived from the overlapping Engine
clips.
Standard OTIO playback still represents only the interoperable subset; other
editors may ignore or remove Engine metadata, and may not reproduce those
settings when rendering.

Run `bun run doctor` or `bun src/cli.mjs capabilities` to check whether the
selected Python environment has OpenTimelineIO and its `otio_json` adapter.
Set `AIVE_OTIO_PYTHON` to the Python command for a separate environment when
needed; the JavaScript capability API accepts the same override as `otioPython`.

## Native Three.js scenes

Use `aivee scene init <project> <id>` to create `scenes/<id>/scene.json` and an editable JavaScript module. Add a timed `scene3d` clip to an overlay track. For example, this instance shows a scene from project time 2 to 6 seconds.

```json
{
  "id": "product-shot",
  "timelineStart": 2,
  "durationSeconds": 4,
  "scene3d": {
    "source": "scenes/product/scene.json",
    "parameters": { "rotationSpeed": 0.8 }
  },
  "transitionIn": { "schemaVersion": 1, "type": "fade", "durationSeconds": 0.3 }
}
```

The v1 descriptor names Three.js revision `"180"` and an entry module relative to the descriptor directory. Declare parameters in `parameters` by name. Use `{ "type": "number", "default": 0.8, "min": -10, "max": 10 }`, a boolean declaration with a boolean `default`, or a string declaration with a string `default` and integer `maxLength`. The descriptor and entry are local regular files. Write or prebundle the entry as a single ESM file with no imports. AIVEE ships the Three.js runtime in its package and passes it to your module.

An optional descriptor `rig` points to a local `.rig.json` file in the same
project. V1 rigs define a bounded joint hierarchy, local landmarks, material
slots, named material-only appearances, and expression names tied to numeric
scene parameters. Declare one object quaternion control per joint; its default
must equal the joint rest quaternion. Non-root pivots cannot animate position
or scale. Each occurrence receives a fresh hierarchy. In `createScene`, use
`rig.attach(jointId, object)` to parent a distinct authored object and use
`rig.materials` and `rig.expressions` for the selected appearance and numeric
values. The rig file is included in the reviewed source digest. Appearance
edits use the existing `set-scene-parameters` operation and reject unknown
preset IDs before creating a review plan. This contract does not retarget
skinned GLB skeletons or replace authored animation.

Export `createScene({ THREE, scene, camera, parameters, procedural })`. Return `{ renderAt(sourceTimeSeconds, signal), dispose() }`. Setup and drawing may be asynchronous. Derive every pose directly from source time, so a backward seek or a repeated frame produces the same result. Use seeded randomness whose seed depends on stable inputs and avoid time-of-day, frame accumulation and a separate animation loop. For an `AnimationMixer`, set its absolute time for each draw. Stop asynchronous drawing on abort, and release authored geometry, material, texture and other resources in `dispose()`. AIVEE draws the final transparent canvas and owns the renderer lifecycle.

### Deterministic procedural surfaces and particles

`procedural.surface()` creates a `MeshStandardMaterial` with optional tiled
color and roughness variation. `procedural.particles()` creates a native
`InstancedMesh` for `dust` or `snow`. Call both only during `createScene`
setup; the engine seals the helper before the first frame. Returned materials
and particle meshes are engine-owned and disposed with that occurrence. Your
scene still owns and disposes its own geometry and unrelated resources.

Declare editable seeds and scene values in `scene.json`:

```json
{
  "parameters": {
    "surfaceSeed": { "type": "number", "default": 0, "min": 0, "max": 4294967295 },
    "particleSeed": { "type": "number", "default": 9, "min": 0, "max": 4294967295 },
    "moteCount": { "type": "number", "default": 48, "min": 0, "max": 512 }
  }
}
```

```js
const plaster = procedural.surface({ seed: parameters.surfaceSeed, color: '#9d785f', variation: 0.25, roughness: 0.78, roughnessVariation: 0.12, scale: 8, resolution: 128 });
scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 1.4), plaster));

const dust = procedural.particles({ preset: 'dust', seed: parameters.particleSeed, count: parameters.moteCount, bounds: [1.8, 1.2, 0.35], lifetimeSeconds: 4, velocity: [0.08, 0.04, 0], radius: 0.015, color: '#ffe8c8', opacity: 0.45 });
scene.add(dust);
```

Seeds are unsigned 32-bit integers; `0` is valid. Surface noise and particle
streams use independent indexed seed channels. Particle transforms are
recomputed from absolute scene source time, so seeking backward, repeating a
frame, changing ranges, or sampling shutter subframes does not advance hidden
simulation state. Dust and snow are generic visual primitives, not physical
material synthesis or weather simulation. Capture limits are 16 surface
materials and 1,048,576 generated texture texels, plus 8 particle fields and
2,048 instances per capture document. Surface resolutions are 64, 128, or
256. Update declared values with `set-scene-parameters`; parameter edits alter
capture identity and bind to scene revision review plans without changing the
authored source digest. Parameter-only review plans created before this
revision binding must be regenerated before applying them.

Preview and apply parameter changes with an operation such as:

```json
{
  "type": "set-scene-parameters",
  "trackId": "visuals",
  "clipId": "product-shot",
  "parameters": { "rotationSpeed": 1.2 }
}
```

```sh
aivee scene inspect ./project product
aivee scene validate ./project product
aivee timeline preview-edit ./project/timeline.json ./operation.json --plan
aivee timeline edit ./project/timeline.json ./operation.json ./edited.json
aivee doctor --webgl --json
```

The edit commands read scene descriptors from the input timeline's directory by default. Pass the project directory as the final argument when the timeline lives elsewhere. The JS equivalents are `createScene3d`, `inspectScene3d`, `validateScene3d` and `probeSceneWebgl`. Pass `{ projectPath }` to `editTimeline`, `editTimelineBatch` or `previewTimelineEdit` when editing scene parameters. Save the edited timeline to the project before exporting or packaging it.

Review the descriptor and module before approving execution. For scenes with a custom path or in a composed template, pass the project-relative descriptor path to `scene inspect` or `scene validate`. Copy the current `sourceDigest` reported by `scene inspect` into `trustedSceneDigests` in a render options file outside the project. For JS calls, pass that array explicitly in the options object. Inspect, validate, package and template operations read and hash scene files as data. Opening a relocated project requires you to supply approval again. A changed descriptor, module or bundled Three.js runtime requires a newly reviewed digest. Authored JavaScript executes with the browser capabilities available to the render process. Digest approval records a decision to execute code and provides no isolation.

```sh
aivee timeline preview ./project ./edited.json 1 2 ./preview.mp4 ./render-options.json
aivee timeline render-range ./project ./edited.json 1 2 ./range.mp4 draft ./render-options.json
aivee timeline render ./project ./project/timeline.json ./full.mp4 draft ./render-options.json
```

`previewTimelineAsync` renders a draft video for the requested time window. Full output and previews use the same scene timing, layer order, masks, transitions and compositing path. The WebGL2 diagnostic exercises a draw and pixel readback in a HyperFrames capture browser. It reports the runtime versions and a software, hardware, unknown or unavailable backend. Working software WebGL2 is supported. Render errors identify unavailable WebGL2, context loss, setup failure and draw failure. Install a compatible Chromium browser and FFmpeg before working offline.

Each scene occurrence uses its own WebGL context in the capture page. Browser
context and memory limits depend on the capture host. Use shorter range
previews when reviewing a timeline with many scene occurrences.

### Scene controls and keyframes

The optional `controls` array in a v1 scene descriptor declares editable targets.
The keys in `defaults` are the property allowlist for that target.

```json
{
  "schemaVersion": 1,
  "threeRevision": "180",
  "entry": "scene.mjs",
  "parameters": {},
  "controls": [
    { "id": "camera", "kind": "camera", "defaults": { "position": [0, 1, 6], "lookAt": [0, 1, 0], "fov": 45 } },
    { "id": "fill", "kind": "ambientLight", "defaults": { "color": "#ffffff", "intensity": 1 } },
    { "id": "model", "kind": "object", "defaults": { "visible": true } }
  ]
}
```

| Kind | Supported properties |
| --- | --- |
| `camera` | World-space `position`, world-space `lookAt`, vertical `fov` in degrees |
| `ambientLight` | `color`, `intensity` |
| `directionalLight` | `color`, `intensity`, local `position` |
| `object` | Local `position`, `quaternion`, `scale`, `visible` |

The engine binds the reserved `camera` ID to its perspective camera. In
`createScene`, call `bindControl('fill', light)` or
`bindControl('model', loadModel('actor'))` once per declared light or object.
Each target binds a distinct object. The `object` kind accepts authored Three.js
objects and GLB roots, with skeletal poses left to embedded animation. An
embedded animation and a declared control must address different properties on
the same object. Capture checks the bindings before drawing.

The camera may instead declare a `path` as its only property. Each pose has
world-space `position` and `lookAt`, vertical `fov` in degrees, positive
`focusDistance`, and continuous `rollDegrees` around the camera's local optical
axis. The path default is a complete pose, like this:

```json
{
  "id": "camera",
  "kind": "camera",
  "defaults": {
    "path": {
      "position": [0, 1.6, 6],
      "lookAt": [0, 1, 0],
      "fov": 45,
      "focusDistance": 6,
      "rollDegrees": 0
    }
  }
}
```

Store keys in `scene3d.keyframes.camera.path` with the existing
`set-scene-keyframes` operation. The first key is at source time zero; key
times are finite, nonnegative and strictly increasing. A key marked
`"cut": true` begins a new shot. The previous pose holds until the cut and the
new pose starts there. A path supports up to 256 keys. Do not mix `path` with
legacy camera channels. A roll change from 350 to 370 degrees is a continuous
20 degree turn. Shot-local shape-preserving cubic Hermite interpolation smooths
velocity at ordinary internal knots; two-key shots are linear, one-key shots
hold, and acceleration or jerk is not guaranteed continuous. Camera inspection
returns the same evaluated pose used by rendering. `focusDistance` sets the
camera focus plane. The scene image changes only when an occurrence explicitly
enables `scene3d.post.depthOfField`.

### Scene post-processing and temporal sampling

For a motivated rim, keep a soft key and lower-intensity ambient fill, then add
a restrained `directionalLight` behind and to one side of the subject. Aim that
light toward the visible edge and tune its color and intensity in the authored
scene; this uses native material response and does not add a synthetic outline.

Use the occurrence-local `set-scene-post` edit to enable depth effects without
changing camera controls, keyframes, or sibling occurrences:

```json
{
  "type": "set-scene-post",
  "trackId": "visuals",
  "clipId": "product-shot",
  "post": {
    "schemaVersion": 1,
    "depthOfField": { "focusDistance": "camera", "aperture": 0.35, "maxRadiusPx": 4 },
    "contactShading": { "intensity": 0.18, "radiusPx": 5, "maxDistance": 0.25 },
    "bloom": { "threshold": 0.8, "intensity": 0.08, "radiusPx": 4 },
    "shafts": { "sourceWorld": [-2, 3, -4], "color": "#FFDDB0", "intensity": 0.06, "length": 0.25 }
  }
}
```

Use `post: null` to restore the direct native render. Effects are deterministic
and use a single sampleable color/depth target. Start with conservative values:
depth blur and contact shading are most reliable on opaque depth-writing
geometry. Glass and custom depth materials have limited coverage. Bloom uses
linear relative luminance; shafts are a screen-space approximation. Shaft
`length` is a screen-space fraction, and zero disables the post path when it is
the only configured effect. See the
[Frame Proof guide](frame-proof.md) for decoded-output comparisons.

Settings require finite values. Depth of field accepts camera focus or a
positive world distance, aperture from 0 to 1, and a radius from 0 to 12
output pixels. Contact shading accepts intensity 0 to 0.6, radius 1 to 12
pixels, and maximum distance above 0 through 10 world units. Bloom accepts a
linear-luminance threshold from 0 to 1, intensity 0 to 0.5, and radius 1 to
12 pixels. Shafts accept an sRGB `#RRGGBB` color, intensity 0 to 0.3, and
screen-space length 0 to 1. Active post targets are capped at 16 million
pixels per capture.

For a deterministic short shutter or spatial resolve, use occurrence-local
`scene3d.sampling`. The no-op form `{ "schemaVersion": 1,
"temporalSamples": 1, "shutterDegrees": 0, "spatialScale": 1 }` retains the
direct draw path. A 3-sample, half-frame exposure at double spatial resolution
can be applied with `set-scene-sampling`:

```json
{
  "type": "set-scene-sampling",
  "trackId": "visuals",
  "clipId": "product-shot",
  "sampling": {
    "schemaVersion": 1,
    "temporalSamples": 3,
    "shutterDegrees": 180,
    "spatialScale": 2,
    "cutTimesSeconds": [1.5]
  }
}
```

Choose temporal samples from 1, 3, or 5; shutter angle from 0 to 360 degrees;
and spatial scale 1 or 2. One sample requires zero shutter. The product of
sample count and scale squared is capped at 12. Cuts are sorted unique scene
source times and combine with camera path keys marked `cut: true`. Exposure is
clamped to each occurrence and shot interval, so exact cuts render once from
the incoming shot and clip boundaries do not borrow neighboring media frames.
`sampling: null` clears the setting. The capture bounds its combined sampling
and post targets to 256 MiB and retains the 16-million-pixel post-target cap.

The authored `renderAt` function must be a deterministic function of its source
time and safe to call at fractional times in arbitrary order. Stateful
simulations, wall-clock animation, temporal feedback, undeclared internal cuts,
and full-composition motion blur are unsupported. Native geometry observations
remain at the exact output-frame center; decoded PNG evidence measures the
resolved exposure. See the [Frame Proof guide](frame-proof.md) for range and
replay evidence.

```json
{
  "type": "set-scene-keyframes",
  "trackId": "visuals",
  "clipId": "product-shot",
  "target": "camera",
  "property": "path",
  "keyframes": [
    { "time": 0, "value": { "position": [0, 1.6, 6], "lookAt": [0, 1, 0], "fov": 45, "focusDistance": 6, "rollDegrees": 0 } },
    { "time": 1, "value": { "position": [1, 1.6, 5], "lookAt": [1, 1, 0], "fov": 42, "focusDistance": 5, "rollDegrees": 2 } },
    { "time": 2, "value": { "position": [-3, 2, 4], "lookAt": [2, 1, 0], "fov": 50, "focusDistance": 6.4, "rollDegrees": 0 }, "cut": true }
  ]
}
```

Positions and scales are three-component vectors in Three.js's right-handed
Y-up coordinate system. The engine normalizes `[x,y,z,w]` quaternions. Use
six-digit sRGB hex colors and nonnegative intensities. Field of view must be
between 0 and 180 degrees, exclusive. A camera position and look-at point must
form a nonzero direction. Use standard Three.js transform updates for bound
objects.

Edit a single occurrence with the usual timeline edit commands and JS APIs.

```json
{
  "type": "set-scene-keyframes",
  "trackId": "visuals",
  "clipId": "product-shot",
  "target": "camera",
  "property": "position",
  "keyframes": [
    { "time": 0, "value": [0, 1, 6] },
    { "time": 2, "value": [2, 1, 4] }
  ]
}
```

`timeline preview-edit` reports the changed target and property. Use `--plan`
and `timeline apply-plan` for a revision-bound edit with undo and redo. The plan
checks the timeline, scene descriptor and entry, capture runtime, bound model
files and per-occurrence overrides. `timeline edit` writes a separate timeline
file. The JS APIs are `previewTimelineEdit`, `applyTimelineReviewPlan` and
`editTimeline`. Pass `{ projectPath }` to preview and direct edits.

Each curve lives under `clip.scene3d.keyframes[target][property]`. Use `[]` in
the edit to clear a curve. Times are finite, nonnegative and strictly increasing
in scene source seconds. Full and range renders use the original composition
inpoint and project frame rate. Each seek restores declared defaults, seeks any
embedded animation, runs authored `renderAt`, then applies the declared values.
They use the default before the first key and hold after the last. Numeric and
vector curves are linear, colors interpolate in linear RGB, quaternions follow
the shortest arc, and visibility steps at each key. Camera `path` is the
exception and follows its source-time interpolation and explicit cut rules.

Save a query like this and run
`aivee timeline inspect ./project/timeline.json ./query.json`. The JS equivalent
is `inspectTimeline(timeline, query, { projectPath })`. For a CLI timeline stored
outside its project, append the project directory after the query path.

```json
{
  "schemaVersion": 1,
  "view": "scene-controls",
  "trackId": "visuals",
  "clipId": "product-shot",
  "sourceTimeSeconds": 1.5
}
```

The result includes the selected occurrence, source inpoint, revision identity,
control kinds, defaults, effective values, and each channel's key count and time
bounds. Effective colors are linear `[r,g,b]` values in `[0,1]`. Set both
`target` and `property` to return the exact keys for one channel. Inspection
reads files as data and does not run the scene module. Each descriptor supports
32 targets, with up to 1,024 keys per channel and 8,192 per occurrence.

### Deterministic two-link reach planning

`timeline plan-reach` plans wrist positions for a constrained, authored
two-link arm. It writes no project or timeline files. Its JSON request names one
scene occurrence, two distinct declared `object` controls with quaternion
channels, a root, two link lengths, a pole direction, and strictly increasing
waypoints in scene source seconds. Set `rigAgreement` to
`authored-two-link-plus-x-fixed-unit-parent-v1` only after confirming that the
upper pivot is at `root`, the lower pivot is its child at `[upperLength, 0, 0]`,
both links extend along local `+X`, and the parent frame has unit scale. Scene
descriptor inspection cannot prove that authored hierarchy or transform setup.

```json
{
  "schemaVersion": 1,
  "trackId": "visuals",
  "clipId": "tabletop-arm",
  "upperTarget": "upper",
  "lowerTarget": "lower",
  "root": [0, 1.4, 0],
  "lengths": [0.36, 0.32],
  "pole": [0, 1, -1],
  "rigAgreement": "authored-two-link-plus-x-fixed-unit-parent-v1",
  "waypoints": [
    { "time": 0, "position": [0.25, 1.05, 0] },
    { "time": 1.2, "position": [0.55, 1.2, 0] },
    { "time": 1.6, "position": [0.55, 1.2, 0] },
    { "time": 2.8, "position": [0.25, 1.05, 0] }
  ]
}
```

```sh
aivee timeline plan-reach timeline.json reach-request.json ./project
```

Waypoints must cover the occurrence's source interval, including its
`compositionTimeOffsetSeconds`. Between distinct points the planner uses the
minimum-jerk curve; equal adjacent points hold. The planner evaluates project
frame times at the timeline's rational frame rate and each waypoint boundary,
then checks reachability, quaternion continuity, fixed link lengths, wrist
error, and rejected samples. It rejects singular or unreachable targets,
invalid pole projections, ambiguous declarations, and existing upper/lower
quaternion curves unless the request explicitly sets `replaceExisting: true`.
The 1000-sample bound keeps generated channels within the existing keyframe
limits.

The result contains exactly two existing `set-scene-keyframes` operations and
an opt-in `previewTimelineEdit(..., { projectPath, includePlan: true })` review
plan. Inspect the diagnostics and authored rig, then apply the returned
`preview.reviewPlan` with `timeline apply-plan` to retain revision checks,
history, undo, and redo. The planner does not edit the timeline and does not
provide general physics or collision detection; any contact check belongs to a
separately declared authored fixture or scene-specific test.

The JavaScript API is `planSceneReach(timeline, request, { projectPath })`.

### Deterministic rig motion planning

`timeline plan-motion` compiles a bounded motion request into ordinary
`set-scene-keyframes` operations and a revision-bound edit review. It does not
change the project. V1 requires a declared rig with a position and quaternion
root plus left and right fixed positive-X two-link leg chains. Joint offsets
define segment lengths; rest quaternions define the initial bent stance. Requests
use absolute, zero-based, half-open project-frame intervals. The planner supports
`idle`, alternating `walk` and `run`, root `turn`, eased quaternion
`pose`/`gesture`, and constrained two-link `reach`/`hold` actions. Run includes
a bounded airborne envelope. Reach and hold use an explicit fixed target pose;
they do not infer animated prop transforms during planning. Use
`timeline plan-reach` for a standalone wrist waypoint edit.

```json
{
  "schemaVersion": 1,
  "trackId": "visuals",
  "clipId": "courier-shot",
  "root": "root",
  "floorY": 0,
  "legs": [
    { "id": "left", "upper": "leftThigh", "lower": "leftShin", "end": "leftFoot", "heel": "leftHeel", "toe": "leftToe", "pole": [0, 0, 1] },
    { "id": "right", "upper": "rightThigh", "lower": "rightShin", "end": "rightFoot", "heel": "rightHeel", "toe": "rightToe", "pole": [0, 0, -1] }
  ],
  "actions": [
    { "type": "idle", "startFrame": 0, "endFrameExclusive": 12 },
    { "type": "walk", "startFrame": 12, "endFrameExclusive": 60, "steps": 4, "stride": 0.16, "lift": 0.06, "firstFoot": "left" },
    { "type": "turn", "startFrame": 60, "endFrameExclusive": 84, "yawDegrees": 30, "firstFoot": "right" }
  ]
}
```

Reach and hold target points and orientations are in world space. The named
target object and local point are used by the generated `sceneContacts` proof
request. Keep the explicit target pose in sync with the authored static prop.
`releaseFrames` eases the hand back to its authored rest pose after a hold.
Run `aivee timeline plan-motion timeline.json motion.json ./project`, inspect
the forward-kinematics diagnostics and generated `sceneContacts` request, then
apply `preview.reviewPlan` with `timeline apply-plan`. Existing curves on owned
channels require `replaceExisting: true`. Limits are 32 actions, 300 project
frame samples, and 32 generated contact intervals. The planner rejects
unreachable frames and reports supplied joint limits. `sceneContacts` is a
separate rendered check; a valid analytic plan does not prove visual contact.
Motion keys are portable and editable through the existing timeline workflow.
Moving targets need deterministic sampled poses in a future request version;
v1 accepts explicit fixed target poses only.

The JavaScript API is `planSceneMotion(timeline, request, { projectPath })`.
It reports `rigHierarchyVerified: false` because a JSON descriptor cannot prove
the runtime Object3D hierarchy, parent transforms, or unit scale.

### Semantic shot and narration cue anchors

`timeline resolve-cues` maps explicit markers, caption word timings, supplied
word transcripts, or source-media timestamps to the first visible project
frame. `timeline plan-cues` can move selected existing scene keyframes to those
resolved times and returns the ordinary revision-bound edit review plan. Both
commands are read-only until you explicitly apply that plan.

```sh
aivee timeline resolve-cues timeline.json cues/reveal.json ./project
aivee timeline plan-cues timeline.json cues/reveal.json ./project > cue-plan.json
# Extract cue-plan.json's preview.reviewPlan as review-plan.json, then apply it.
aivee timeline apply-plan timeline.json review-plan.json
```

Requests are project-local JSON. A cue selects an exact marker or an exact
normalized word sequence in one caption or registered audio occurrence. For
audio, identify the asset digest and selected stream; transcript words also
need a project-relative transcript path and its SHA-256. Repeated phrases need
an explicit one-based `occurrence`. The resolver does not transcribe, align,
or infer that supplied words match recorded speech. Caption word timings are
clip-local; transcript times are source-media-local. For forward constant-rate
audio, source time maps as `clip.timelineStart + (sourceSeconds - sourceIn) /
playbackRate`. Reverse playback, speed ramps, nonzero audio stream start
offsets, hidden or muted sources, and words outside the trimmed media range are
rejected.

```json
{
  "schemaVersion": 1,
  "shots": [{ "id": "reveal", "startMarkerId": "reveal-in", "endMarkerId": "reveal-out" }],
  "cues": [{
    "id": "door-line",
    "source": { "kind": "caption", "trackId": "captions", "clipId": "line-1" },
    "phrase": ["open", "the", "door"],
    "edge": "start"
  }],
  "bindings": [{
    "trackId": "visuals", "clipId": "hallway", "target": "camera",
    "property": "path", "keyIndex": 1, "cueId": "door-line", "offsetFrames": 0
  }]
}
```

The resolver preserves continuous seconds and quantizes with a ceiling to the
first visible frame, so ordinary rounding cannot move a cue earlier. A target
key becomes scene source time after applying the occurrence start and
composition offset. Shot intervals use existing marker IDs and half-open frame
ranges. Key value, cut flag, and neighboring channel structure remain part of
the binding identity while the selected key time may change. Review and apply
the returned `preview.reviewPlan`, then resolve again after edits to narration,
transcript, or markers. The CLI prints the full cue plan to stdout; save its
nested `preview.reviewPlan` object as the file supplied to `timeline apply-plan`.
Applying a plan rechecks the cue request, transcript, and audio file hashes under the timeline history lock; changed inputs require
a new plan. The planner rejects colliding keys, a moved camera path's required
zero-time key, and targets outside the scene occurrence.

A cue on the project-end marker is returned as an exclusive boundary with
`drawable: false`; it can close a shot but cannot select a rendered frame or
bind a scene key.

Use cue proof frame suggestions with `qa proof` and inspect frames around both
the cue and any authored camera cut. Frame Proof verifies visual timing and
full/range pixel consistency; it removes audio tracks and cannot establish
audible synchronization. Check a mixed rendered preview separately when the
audio alignment itself matters. A synthetic pulse fixture can test timestamp
mapping but is not evidence of spoken-word alignment. Limits are 64 shots,
128 cues, 256 bindings, 32 phrase tokens, 10,000 transcript words, and 2 MiB
per timing document. The JavaScript APIs are `resolveTimelineCues` and
`planTimelineCues`.

### Semantic scene contact QA

`aivee qa proof` accepts an optional `sceneContacts` object in its existing
external options JSON. It observes actual named `Object3D` landmarks and the
camera after each native Three.js draw for one scene occurrence. A plant holds
each point at its interval-start world position; a grip follows a target point
and can independently check target-relative orientation. The geometry pass
checks every frame in each half-open contact interval and retains its report
with the selected PNG proofs.

```json
{
  "frames": [4, 8, 10, 11, 12],
  "replayFrames": [11, 8, 4, 8],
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

```sh
aivee qa proof ./project ./timeline.json ./evidence ./contact-options.json
```

Use exact, unique authored `Object3D.name` values in the selected occurrence;
landmark points are local coordinates. The report distinguishes a threshold
failure from incomplete measurement and carries source times, camera matrices,
world error, same-camera screen drift, orientation, visibility reasons and
decoded pixel proof links. A camera move by itself does not count as contact
slip. Optional named opaque mesh blockers use a bounded ray test. Frustum and
ray results do not establish decoded-pixel visibility. This is authored
landmark QA, not general collision, mesh-penetration detection or IK. See the
[frame proof guide](frame-proof.md) for passing and deliberately failing
examples and evidence interpretation.


The software WebGL smoke compares corresponding decoded 320×180 full and
range frames within a mean RGB difference of 2 levels on the 0–255 scale and
within 1 pixel of landmark movement. Analytic landmark checks allow 1.5 pixels,
and decoded audio duration allows 50 milliseconds of codec padding. These are
fixture tolerances for lossy output on a single capture host.

For output-pixel subject checks, add a `sceneSubjects` object to the same
external `qa proof` options file. Declare named scene landmarks and output
regions, then supply explicit byte-range RGB masks for visibility, silhouette
aspect, or framing checks. `luminance` and `luminance-ratio` checks use
linearized sRGB pixels. The proof decodes each selected full PNG once and
checks its raw RGBA hash against the existing still hash before evaluation.
Review the measurements and contact sheet against the actual output; masks
are artist-authored evidence and cannot identify arbitrary faces or
same-colored occluders. `expectedEvidenceSha256` rejects a stale recorded
proof identity. The complete contract and example are in
[`frame-proof.md`](frame-proof.md#decoded-scene-subject-checks).

### Portable GLB models

Register a binary glTF 2.0 asset and inspect its verified metadata offline.

```sh
aivee asset register ./project ./actor.glb actor-model
aivee asset inspect ./project actor-model
```

The JavaScript equivalents are `registerMediaAsset` or `registerMediaAssetAsync` and
`inspectModelAsset(projectPath, assetId)`. The catalog stores `model3d`, a
project-relative path, byte length and SHA-256. Inspection reads the file as data
and returns counts, bounded node, mesh, skin, material and animation lists,
animation durations, and embedded image dependencies. Each list reports whether
it was truncated. Model assets are used through scene bindings.

Add these fields to the occurrence's `scene3d` object alongside `source`.

```json
{
  "assets": { "actor": { "assetId": "actor-model" } },
  "animations": [
    {
      "id": "motion",
      "target": "actor",
      "clip": "Walk",
      "startSeconds": 0.5,
      "sourceOffsetSeconds": 0,
      "rate": 1,
      "loop": "repeat"
    }
  ]
}
```

In `createScene({ scene, loadModel, ...context })`, call
`scene.add(loadModel('actor'))` to attach the ready Three.js group. AIVEE loads
and owns the model's resources for this occurrence. Release separately authored
resources in `dispose()`. The engine seeks the model before calling your
`renderAt`. Before the binding's start, it restores the model's original pose.
At or after the start, it evaluates `sourceOffsetSeconds + (sourceTimeSeconds -
startSeconds) * rate`. `repeat` wraps that value by the embedded clip duration
and `hold` clamps it to the end. Starts and offsets use clip source time, which
is preserved by timeline ranges. Each binding may select one uniquely named
animation with a positive duration and playback rate.

Use `set-scene-binding` with `trackId`, `clipId` and `bindingId` in a timeline
edit or preview. For a model binding, `bindingId` is the alias passed to
`loadModel` and the payload is `assetId`. For an animation binding, `bindingId`
is the animation entry's `id` and the payload is `animation` with `target`,
`clip`, `startSeconds`, `sourceOffsetSeconds`, `rate` and `loop`. Pass `null`
as the payload to remove the binding. Pass `{ projectPath }` to the JavaScript
edit and preview APIs. Templates preserve aliases and remap project asset IDs
for each occurrence, including nested compositions. Package save and open
verify declared model hashes. Use `asset relink` to replace a registered model
and update its revision. Rendering still requires the applicable scene source
digests through `trustedSceneDigests`.

GLB v1 accepts one embedded BIN buffer, the default scene's core geometry and
materials, optional embedded PNG or JPEG textures, and the
`KHR_materials_unlit` extension. URIs, compressed geometry or texture
extensions, and animated PNG are rejected. Interleaved vertex data must include
complete r180 stride rows. Sparse accessors use packed scalar or vector data.
Morph targets support position deltas and optional
normal deltas. Skinned and rigid nodes require separate mesh definitions.
Animation inspection flags clips that target nodes outside the
default scene or animate weights above a descendant morph mesh.

Validation caps each file at 32 MiB, JSON at 1 MiB with depth 48, texture edges
at 4096 pixels, and estimated expanded data at 128 MiB per model. The estimate
includes buffer view copies, accessors, textures and expanded geometry.
A capture allows at most 128 MiB of distinct GLB files and 256 MiB across its
model bindings including each instance's expanded data. Each scene occurrence
supports 16 model bindings. The per-file limits include 4096 buffer views and
accessors, 512 nodes and mesh primitives, 256 meshes and materials, 128 joints
per skin, 32 skins, 32 images, 64 textures and animations, and 1024 animation
channels. Inspection lists return at most 32 entries, with names capped at
128 characters. Model errors report a stable `MODEL_…` code and an asset ID.
