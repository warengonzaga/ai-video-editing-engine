# AIVEE

<p align="center">
  <img src="assets/brand/aivee-readme-banner.svg" alt="AIVEE — local-first video editing engine for AI agents and apps" width="100%">
</p>

**A local-first video editing engine for AI agents and applications.**
Inspect and edit a structured timeline through the CLI or JavaScript API, then
preview and render with the native engine.

## Quick start

Install the published CLI with Node.js 22.19 or newer, FFmpeg, and ffprobe:

```sh
npm install --global aivee
aivee doctor
aivee project create my-video --preset vertical
aivee guide
```

The bundled guide prints offline and does not install a skill or change agent
instructions. For repository development, use Bun 1.4.4. See the
[AIVEE documentation](https://waren.build/ai-video-editing-engine/docs/)
for installation, editing, preview, rendering, animation, the CLI and API.

## What it does

- Builds reviewable, editable timelines with media, captions, effects and audio.
- Renders local projects and offers bounded previews and frame-level QA.
- Supports native Three.js scenes, constrained authored-rig motion, camera
  paths, depth effects and deterministic sampling.

Native scenes require trusted project-local code and a compatible Chromium
WebGL2 runtime. Motion tools are constrained to declared rigs; AIVEE does not
provide general physics, arbitrary skeletal retargeting or collision solving.
The engine does not include speech recognition. External model or API fees may
apply to consuming applications.

## Development

```sh
bun install --frozen-lockfile
bun run check
bun test
bun run test:render-smoke
```

Open defects and proposals in [GitHub Issues](https://github.com/warengonzaga/ai-video-editing-engine/issues).

## License

[MIT](LICENSE). Third-party dependencies retain their respective licenses.
