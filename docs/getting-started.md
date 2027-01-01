---
navTitle: Getting started
order: 1
---
# Getting started

AIVEE runs locally. The published command uses Node.js 22.19 or newer. Install
FFmpeg-full and `ffprobe` for media work; rendering also needs the browser
runtime supported by the pinned HyperFrames version. Run `aivee doctor` to
check the tools available on your machine.

## Install the CLI

```sh
npm install --global aivee
aivee doctor
aivee capabilities
```

The engine itself does not require a hosted service or an API key. Optional
transcription providers or consuming applications may have separate runtime
requirements or fees.

## Create a project

```sh
aivee project create my-video --preset vertical
aivee timeline inspect video-projects/my-video/timeline.json
```

Projects use an editable `timeline.json`. Register source media, make targeted
timeline edits, preview the affected range, and render the complete project
after review. See the [editing workflow](usage.md#editing-workflow).

## Use the JavaScript API

```js
import { createVideoProject, getEngineCapabilities } from 'aivee';

const projectPath = createVideoProject(process.cwd(), 'my-video', {
  preset: 'vertical',
  fps: 30,
  durationSeconds: 15,
});
console.log(projectPath, getEngineCapabilities().schemaVersion);
```

Repository development uses Bun 1.4.4. Run `bun install --frozen-lockfile`,
`bun run check`, and `bun test`; the [render smoke command](usage.md#editing-workflow)
adds the browser-based scene and composition fixtures.

For the complete offline agent manual, run `aivee guide`. It prints the
version-matched manual bundled with the installed package and does not modify
agent or Studio instructions.
