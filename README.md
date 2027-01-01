# AIVEE

<p align="center">
  <img src="https://ghrb.waren.build/render/banner?header=%21%5Bicon%20src%3D%22https%3A%2F%2Fraw.githubusercontent.com%2Fwarengonzaga%2Fai-video-editing-engine%2Fc243dba3ab326d6ff641b744b8dbf95b91474443%2Fassets%2Fbrand%2Faivee-icon-dark-256.png%22%20w%3D%22125%25%22%5D%20AIVEE&amp;subheader=AI%20Video%20Editing%20Engine%20for%20AI%20workflows&amp;bg=0D1117-1B2B4B&amp;color=F0F6FC&amp;subheadercolor=C7D2E5&amp;headerfont=Inter&amp;subheaderfont=Inter" alt="AIVEE — AI Video Editing Engine for AI workflows">
</p>

**Turn your AI agent into your video editor.**

**Command and preview. Your AI handles the editing.** Through the CLI or JavaScript API, compatible agents can create, inspect, and edit timelines in code, cut and composite clips, animate layers, mix audio, add captions, and render video locally without a timeline GUI.

AIVEE is a free, open-source (MIT) video editing engine you can embed in apps, studios such as [Explainer Studio](https://github.com/warengonzaga/explainer-studio), and agent skills. Built with ChatGPT and Codex. External model and API fees may apply.

## See the work

Inspect code-readable timeline edits to see what the agent changed, then review
rendered previews to see the result. AIVEE makes agent work visible without
needing animated cursors or an elaborate GUI.

## ✨ Features

- **Reviewable timeline edits** let agents inspect a bounded frame window or a specific clip, preview a structured diff, and apply a reviewed plan tied to the timeline revision. Editable tracks support transitions, 2D keyframes, masks, regional effects, and timed captions.
- **SDR color grading** applies to video and still clips. Use per-clip settings or reusable presets for exposure, white balance, lift/gamma/gain, color curves, selective hue, and project-local 3D `.cube` LUTs.
- **Native 3D scenes** render trusted, project-local Three.js code alongside 2D layers. Reuse declared articulated rigs and appearance presets, plan bounded idle, walk, run, turn, reach, hold, pose, and gesture edits, and author smooth camera paths. Optional depth-aware post effects, deterministic shutter sampling, and seeded procedural materials and particles use the same Three.js renderer. These tools do not provide general skeletal retargeting, arbitrary IK, physics, or collision handling. Capture requires WebGL2 in a compatible Chromium runtime.
- **Executable project templates:** export a checksummed, versioned project package with typed input slots, then inspect, validate, and instantiate an independent editable project. See the [template workflow](docs/usage.md#reuse-an-editable-project-as-a-template) for the format, render settings, and reproducibility limits.
- **Template composition:** compose reusable templates into one frame-aligned editable project and re-exportable template. Sections retain source files, editable tracks, clips, effects and slots; composition never executes template source.
- **Portable projects:** save an editable project and its source files to a versioned `.aivee` archive, then reopen a separate writable copy and continue editing. This is project save/open, not template instantiation.
- **Media workflow:** register and verify assets, create proxies and previews, inspect scenes, and plan reviewable B-roll edits.
- **Studio workspaces:** initialize per-Studio libraries and create editable projects under a shared, user-selected AIVEE root.
- **Audio and transcripts:** retime word-level transcripts, trim voiceover-only audio with optional join fades, place timed sound effects on a source, mix and master audio, apply fades and ducking, and export subtitle files. Semantic cue anchors can map explicit markers, caption word timings, supplied word transcripts, or audio source timestamps to scene keyframes; AIVEE does not transcribe or align speech.
- **Full and range renders** support timed captions and audio diagnostics. Export MP4, WebM, MOV, GIF, or PNG sequences. Async file renders can reuse completed capture after an interrupted final encode. Opt-in incremental PNG capture is limited to certified static Engine text and falls back for unsupported content; bounded warm preview sessions reuse supported static states in process memory.
- **Render QA** measures delivered audio loudness and true peak, checks frame-region flicker and safe zones, validates selected layout constraints at project frames, and captures reproducible frame proofs with decoded-pixel, scene-contact, camera-motion, and declared-subject measurements plus independent range replays. Subject checks measure configured pixel regions; they are not automatic face or object recognition. See the [frame proof and QA guide](docs/frame-proof.md).
- **Interchange and animation:** optional OpenTimelineIO support, generic timed image layers, and keyframes. Avatar art and speech-driven character animation are owned by consuming studios such as [Explainer Studio](https://github.com/warengonzaga/explainer-studio).
- **AI-ready interfaces:** use the same versioned timeline through the CLI or JavaScript API; proposed content cuts remain reviewable before application.

## 🖥️ Platform Support

Windows and Linux are supported. Windows has a local test and render-smoke
baseline. The earlier Debian Bookworm Docker baseline passed its 137-test
suite, full render smoke, and production dependency audit with Node.js 22,
FFmpeg, and the HyperFrames headless browser. Container rendering used software
graphics. Repository development uses Bun. The published `aivee` command
requires Node.js 22.19.0 or newer, matching the pinned HyperFrames runtime.

Native macOS verification passed on released AIVEE v0.5.0, commit
`bcd30f68ab00f129660c39788725e1a314d9bf18`, on one Apple Silicon M4 system
running macOS 27.0.1 (26A434). The run used FFmpeg-full and ffprobe 9.1 with
the `rubberband` filter. This verifies that specific Apple Silicon/macOS
configuration. See the [recorded evidence and contributor checklist](https://github.com/warengonzaga/ai-video-editing-engine/blob/dev/docs/handoff.md#native-macos-verification).

## 🚀 Getting Started

### Requirements

- Bun 1.4.4 for repository development (`packageManager` in `package.json`)
- Node.js 22.19.0 or newer to run the published CLI
- FFmpeg-full and ffprobe, with the FFmpeg `rubberband` filter available
- HyperFrames browser runtime for rendering
- Python and OpenTimelineIO only for timeline interchange

### Install and check the local toolchain

```sh
bun install
bun run doctor
bun src/cli.mjs capabilities
```

Create a project and list the supported canvas presets:

```sh
bun run new-video -- vertical-video 1080x1920 30 15
bun src/cli.mjs presets list
```

Install the released CLI from npm:

```sh
npm install --global aivee
aivee doctor
```

The published `bin` stays on the Node shebang (`#!/usr/bin/env node`). npm
installs invoke that file with Node, so people who install `aivee` from npm do
not need Bun. Repository scripts run the same file with Bun.

The CLI command is `aivee`. The release workflow publishes the unscoped npm
package `aivee` and the owner-scoped GitHub Packages package
`@warengonzaga/aivee`. npm publishing uses trusted publishing through GitHub
Actions OIDC, so no `NPM_TOKEN` secret is needed. Package artifacts are also
published for pull requests, `dev` pushes, and manual workflow runs. See the
[release guide](docs/releasing.md) for the one-time setup.

## 📖 Usage

Run `aivee guide` to print the bundled, version-matched Agent Skills manual
offline. It only reads and prints the manual; it does not install a skill or
change any Studio or agent instructions. Start with the [Video Editing Usage
Guide](docs/usage.md) for project creation, media registration, editing
operations, rendering, transcripts, and OpenTimelineIO interchange.

Related references:

- [Aspect ratio presets](docs/aspect-ratio-presets.md)
- [Architecture and API boundaries](docs/architecture.md)
- [Native scene, GLB, and keyframe workflows](docs/usage.md#native-threejs-scenes)
- [Benchmark evidence](benchmarks/token-efficiency/README.md). The reported token differences cover a synthetic context lookup and one matched mute task. A repeated, end-to-end editing comparison is still open in [#69](https://github.com/warengonzaga/ai-video-editing-engine/issues/69).

## 🧪 Development and Validation

Run the automated checks from the repository root:

```sh
bun test
bun run check
bun run test:render-smoke
bun audit --omit=dev
```

`bun test` runs the existing `node:test` files. Bun 1.4 implements the test
APIs this suite uses, including `t.skip()`, `t.after()`, and the `{ skip }`
option, so the tests stay on `node:test` and `node:assert/strict`.

`bun run check` runs Biome and Markdown lint. Run `bun run lint:markdown` to
check the documentation by itself. `bun run lint` reports Biome lint findings,
and `bun run format` writes formatting changes. Biome covers
`src/`, `test/`, `scripts/`, and `package.json`.

Build Flow runs on pull requests targeting `dev` or `main`, pushes to `dev` or
`main`, and manual dispatch. Pull requests use the `node-bun` profile: Bun
installs dependencies, Biome checks the tree, and `bun test` runs with FFmpeg
installed. That CI job is the test gate before merge. Package artifacts publish
on pull requests, `dev` pushes, and manual runs. The separate
platform-validation workflow is manual-trigger only; use its selector for
Linux, Windows, macOS, or the full matrix. Native macOS evidence and its limits
are in the [handoff on GitHub](https://github.com/warengonzaga/ai-video-editing-engine/blob/dev/docs/handoff.md#native-macos-verification).

## 🤝 Contributing

Use short-lived feature branches from `dev` and open pull requests targeting
`dev`. Install dependencies with Bun, and run `bun run check` and `bun test`
before opening a pull request. Follow the repository's Clean Commit format and
keep changes focused. Do not create a `dev`-to-`main` pull request without a
release decision.

## 🐛 Issues & Support

Report defects, request capabilities, or track platform validation through
[GitHub Issues](https://github.com/warengonzaga/ai-video-editing-engine/issues).
See [issue #55](https://github.com/warengonzaga/ai-video-editing-engine/issues/55)
for the native Intel Mac verification checklist.

## 📄 License

AIVEE (AI Video Editing Engine) is licensed under the [MIT License](LICENSE). Third-party
dependencies retain their respective licenses.

## 👥 Authors & Contributors

Created and maintained by [Waren Gonzaga](https://github.com/warengonzaga) and
contributors.
