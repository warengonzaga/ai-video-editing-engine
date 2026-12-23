# AIVEE context pilot — raw evidence

## Scope and safety

This is the exact text evidence for a narrow synthetic code-versus-rendered-frame context pilot. It contains no private media bytes, credential values, request/response header captures, or raw API headers. The reproduction runner source references the configured managed secret only at runtime; the secret value is absent.

## Run facts

- Published CLI: `aivee@0.5.0` (npm tarball integrity `sha512-q2QrOG4kuFw0HIYHBL2UcQ6XzRtl9LDz2IAKfQ/nC2caOT6hgHC83wDcOfn+EcRhGOzYflrPgmE3cjedSxAZcg==`).

- Project: 8 seconds, 1080×1920, 30 fps; four overlay samples at 0.75, 2.75, 4.75, and 6.75 seconds.

- Confirmatory result: code 1,143 input / 0 cached / 639 output tokens and 12/12 exact; four frames 30,030 input / 30,021 cached / 285 output and 12/12 exact. Rate-derived cost estimates: `$0.00043380` and `$0.00044361`.

- Complete accounting across calibration plus confirmation: 12 request attempts, 12 HTTP 200, one truncated JSON response at the initial 250-token cap, no automatic retries, 62,346 input tokens, 50,035 cached input, 2,000 output, total rate-derived cost estimate `$0.00273145`. No further calls were made.

## Exact common prompt

System instruction:

```text
Answer only from the supplied evidence. Do not infer text that is not visible or specified. Return valid JSON only.
```

Question:

```text
For each supplied sample timestamp, report the dominant centered white title overlay. Ignore the small black timecode box at the upper-left of the video. Preserve exact case, spaces, punctuation, and digits. Also report the overlay center vertical region as upper, middle, or lower. If no title is present, use null for text and region. Return {"samples":[{"time_seconds":number,"text":string|null,"vertical_region":"upper"|"middle"|"lower"|null]} with one item per sample in supplied order.
```

## Exact compact timeline context passed to the code arm

```json
{
  "project": {
    "width": 1080,
    "height": 1920,
    "fps": 30,
    "durationSeconds": 8
  },
  "overlayTrack": [
    {
      "startSeconds": 0,
      "durationSeconds": 1.5,
      "text": "Route 04 / EAST",
      "x": 0.08,
      "y": 0.28,
      "width": 0.84,
      "height": 0.18
    },
    {
      "startSeconds": 2,
      "durationSeconds": 1.5,
      "text": "Gate B12 / 07:40",
      "x": 0.08,
      "y": 0.28,
      "width": 0.84,
      "height": 0.18
    },
    {
      "startSeconds": 4,
      "durationSeconds": 1.5,
      "text": "Lot C-09 / 1250",
      "x": 0.08,
      "y": 0.28,
      "width": 0.84,
      "height": 0.18
    },
    {
      "startSeconds": 6,
      "durationSeconds": 1.5,
      "text": "TOTAL $42.80",
      "x": 0.08,
      "y": 0.28,
      "width": 0.84,
      "height": 0.18
    }
  ]
}
```

## Study manifest and reference key (`study.json`)

```json
{
  "schemaVersion": 1,
  "fixture": "synthetic AIVEE project rendered to 8-second 1080x1920 30fps MP4",
  "render": "../video-projects/paired-context-pilot/renders/context.mp4",
  "frames": [
    {"timeSeconds": 0.75, "path": "frames/east.jpg"},
    {"timeSeconds": 2.75, "path": "frames/gate.jpg"},
    {"timeSeconds": 4.75, "path": "frames/lot.jpg"},
    {"timeSeconds": 6.75, "path": "frames/total.jpg"}
  ],
  "answerKey": [
    {"text": "Route 04 / EAST", "verticalRegion": "middle"},
    {"text": "Gate B12 / 07:40", "verticalRegion": "middle"},
    {"text": "Lot C-09 / 1250", "verticalRegion": "middle"},
    {"text": "TOTAL $42.80", "verticalRegion": "middle"}
  ]
}

```

## Exact AIVEE project timeline (`timeline.json`)

```json
{
  "schemaVersion": 1,
  "project": {
    "id": "paired-context-pilot",
    "width": 1080,
    "height": 1920,
    "fps": 30,
    "durationSeconds": 8,
    "sourceFit": "contain",
    "backgroundColor": "#10141c"
  },
  "assets": [
    {
      "id": "camera",
      "path": "assets/camera.mp4",
      "type": "video",
      "sizeBytes": 14643716,
      "sha256": "acd5b5f19f635f104d75a563a20d41987685a7242588c6497b0314cadd525015",
      "durationSeconds": 12,
      "width": 1080,
      "height": 1920,
      "frameRate": 30,
      "nominalFrameRate": 30,
      "hasAudio": true,
      "formatName": "mov,mp4,m4a,3gp,3g2,mj2",
      "videoStreams": [
        {
          "index": 0,
          "streamIndex": 0,
          "codec": "h264",
          "width": 1080,
          "height": 1920,
          "pixelFormat": "yuv420p",
          "frameRate": 30,
          "timeBase": "1/15360",
          "startSeconds": 0,
          "durationSeconds": 12
        }
      ],
      "audioStreams": [
        {
          "index": 0,
          "streamIndex": 1,
          "codec": "aac",
          "channels": 1,
          "channelLayout": "mono",
          "sampleRate": 48000,
          "startSeconds": 0,
          "durationSeconds": 12,
          "timeBase": "1/48000",
          "language": "und",
          "title": null
        }
      ],
      "videoCodec": "h264",
      "audioCodec": "aac",
      "streamTiming": {
        "containerStartSeconds": 0,
        "videoStartSeconds": 0,
        "videoDurationSeconds": 12,
        "audioStartSeconds": 0,
        "audioDurationSeconds": 12,
        "videoTimeBase": "1/15360",
        "audioTimeBase": "1/48000"
      }
    },
    {
      "id": "music",
      "path": "assets/music.wav",
      "type": "audio",
      "sizeBytes": 1152078,
      "sha256": "a2212ebcb968041305e129237417be1cb97ac3e6dd8da43f8bcbd75fedf13ebf",
      "durationSeconds": 12,
      "width": null,
      "height": null,
      "frameRate": null,
      "nominalFrameRate": null,
      "hasAudio": true,
      "formatName": "wav",
      "videoStreams": [],
      "audioStreams": [
        {
          "index": 0,
          "streamIndex": 0,
          "codec": "pcm_s16le",
          "channels": 1,
          "channelLayout": null,
          "sampleRate": 48000,
          "startSeconds": null,
          "durationSeconds": 12,
          "timeBase": "1/48000",
          "language": null,
          "title": null
        }
      ],
      "videoCodec": null,
      "audioCodec": "pcm_s16le",
      "streamTiming": {
        "containerStartSeconds": null,
        "videoStartSeconds": null,
        "videoDurationSeconds": null,
        "audioStartSeconds": null,
        "audioDurationSeconds": 12,
        "videoTimeBase": null,
        "audioTimeBase": "1/48000"
      }
    }
  ],
  "markers": [],
  "tracks": [
    {
      "id": "video-main",
      "kind": "video",
      "order": 0,
      "clips": [
        {
          "id": "camera-main",
          "assetId": "camera",
          "sourceIn": 0,
          "sourceOut": 8,
          "timelineStart": 0,
          "durationSeconds": 8
        }
      ]
    },
    {
      "id": "audio-main",
      "kind": "audio",
      "order": 1,
      "clips": [
        {
          "id": "music-bed",
          "assetId": "music",
          "sourceIn": 0,
          "sourceOut": 8,
          "timelineStart": 0,
          "durationSeconds": 8
        }
      ]
    },
    {
      "id": "overlay-main",
      "kind": "overlay",
      "order": 2,
      "clips": [
        {
          "id": "overlay-east",
          "timelineStart": 0,
          "durationSeconds": 1.5,
          "text": "Route 04 / EAST",
          "x": 0.08,
          "y": 0.28,
          "width": 0.84,
          "height": 0.18,
          "fontFamily": "Arial",
          "fontSize": 64,
          "color": "#ffffff"
        },
        {
          "id": "overlay-gate",
          "timelineStart": 2,
          "durationSeconds": 1.5,
          "text": "Gate B12 / 07:40",
          "x": 0.08,
          "y": 0.28,
          "width": 0.84,
          "height": 0.18,
          "fontFamily": "Arial",
          "fontSize": 64,
          "color": "#ffffff"
        },
        {
          "id": "overlay-lot",
          "timelineStart": 4,
          "durationSeconds": 1.5,
          "text": "Lot C-09 / 1250",
          "x": 0.08,
          "y": 0.28,
          "width": 0.84,
          "height": 0.18,
          "fontFamily": "Arial",
          "fontSize": 64,
          "color": "#ffffff"
        },
        {
          "id": "overlay-total",
          "timelineStart": 6,
          "durationSeconds": 1.5,
          "text": "TOTAL $42.80",
          "x": 0.08,
          "y": 0.28,
          "width": 0.84,
          "height": 0.18,
          "fontFamily": "Arial",
          "fontSize": 64,
          "color": "#ffffff"
        }
      ]
    }
  ]
}

```

## Project metadata (`meta.json`)

```json
{
  "schemaVersion": 1,
  "id": "paired-context-pilot",
  "name": "paired-context-pilot",
  "width": 1080,
  "height": 1920,
  "fps": 30,
  "durationSeconds": 8,
  "sourceFit": "contain",
  "backgroundColor": "#10141c"
}

```

## Reproduction commands

The published package was unpacked from the npm tarball, its declared runtime dependencies were installed with lifecycle scripts disabled, and its CLI was used to create/register/render the project. Start from a folder containing `assets/camera.mp4` and `assets/music.wav` whose SHA-256 values are listed below; write the exact `timeline.json` above into the project after registering both assets.

```bash
node src/cli.mjs project create paired-context-pilot 1080x1920 30 8
node src/cli.mjs asset register video-projects/paired-context-pilot assets/camera.mp4 camera
node src/cli.mjs asset register video-projects/paired-context-pilot assets/music.wav music
node src/cli.mjs timeline validate video-projects/paired-context-pilot/timeline.json
HYPERFRAMES_BROWSER_PATH=/usr/bin/chromium HYPERFRAMES_CACHE_DIR=/workspace/aivee-benchmark-study/hyperframes-cache node src/cli.mjs timeline render video-projects/paired-context-pilot video-projects/paired-context-pilot/timeline.json video-projects/paired-context-pilot/renders/context.mp4 standard
ffmpeg -hide_banner -loglevel error -ss 0.75 -i video-projects/paired-context-pilot/renders/context.mp4 -frames:v 1 -q:v 2 frames/east.jpg
ffmpeg -hide_banner -loglevel error -ss 2.75 -i video-projects/paired-context-pilot/renders/context.mp4 -frames:v 1 -q:v 2 frames/gate.jpg
ffmpeg -hide_banner -loglevel error -ss 4.75 -i video-projects/paired-context-pilot/renders/context.mp4 -frames:v 1 -q:v 2 frames/lot.jpg
ffmpeg -hide_banner -loglevel error -ss 6.75 -i video-projects/paired-context-pilot/renders/context.mp4 -frames:v 1 -q:v 2 frames/total.jpg
NODE_USE_ENV_PROXY=1 node context-study/run.mjs
```

This records the commands and timeline needed to reconstruct the project. The source camera/audio files are synthetic fixtures; only hashes are included here, not media bytes.

## Media and artifact hashes

```text
camera.mp4  acd5b5f19f635f104d75a563a20d41987685a7242588c6497b0314cadd525015
music.wav   a2212ebcb968041305e129237417be1cb97ac3e6dd8da43f8bcbd75fedf13ebf
render.mp4  bb94440068f78ed728595b4e36469f282ff04c20b7f1dd2cad68957283651051
ZIP         7de4198389b3c2d1e82a9956044e273db34b9ee6a5198e6294f1310f58f5b384
frames:
0.75s frames/east.jpg: 00f5c55f4d259708dc96fba1e04fce3c7ee34e79c919cb50c66d491e0fe73b51 (131210 bytes)
2.75s frames/gate.jpg: 4a7ec9c1528f3dcf89f333cacc8ada943fa7d49927d713be69001df108218daa (136277 bytes)
4.75s frames/lot.jpg: ee222f431356c16104791a3dcb96587ace9a24b4c2c1f3647cb8128813a9ae4c (134750 bytes)
6.75s frames/total.jpg: a382141607c2d017b58db8c4add891d280821a7277921b36ee70bfea95c75632 (137862 bytes)
```

## Reproduction runner (`run.mjs`)

````javascript
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(root, '../video-projects/paired-context-pilot');
const study = JSON.parse(readFileSync(join(root, 'study.json'), 'utf8'));
const timeline = JSON.parse(readFileSync(join(projectRoot, 'timeline.json'), 'utf8'));
const model = 'gpt-6-luna';
const effort = 'low';
const repeats = 3;
const maxOutputTokens = 800;
const maxInputTokensPerRequest = 40000;
const prices = { input: 0.10, cachedInput: 0.01, output: 0.50 };
const maxSpendUsd = 2;
const endpoint = 'https://api.openai.com/v1/responses';
const key = process.env.BENCHMARK_OPENAI_API_KEY;
const outPath = join(root, 'results-confirmatory.json');
const frames = study.frames.map((frame) => {
  const file = resolve(root, frame.path);
  const bytes = readFileSync(file);
  return { time: frame.timeSeconds, file, sha256: createHash('sha256').update(bytes).digest('hex'), bytes, data: bytes.toString('base64') };
});

const clipSubset = timeline.tracks.find((track) => track.id === 'overlay-main').clips.map((clip) => ({
  startSeconds: clip.timelineStart,
  durationSeconds: clip.durationSeconds,
  text: clip.text,
  x: clip.x,
  y: clip.y,
  width: clip.width,
  height: clip.height,
}));
const codeEvidence = {
  project: { width: timeline.project.width, height: timeline.project.height, fps: timeline.project.fps, durationSeconds: timeline.project.durationSeconds },
  overlayTrack: clipSubset,
};
const system = 'Answer only from the supplied evidence. Do not infer text that is not visible or specified. Return valid JSON only.';
const question = 'For each supplied sample timestamp, report the dominant centered white title overlay. Ignore the small black timecode box at the upper-left of the video. Preserve exact case, spaces, punctuation, and digits. Also report the overlay center vertical region as upper, middle, or lower. If no title is present, use null for text and region. Return {"samples":[{"time_seconds":number,"text":string|null,"vertical_region":"upper"|"middle"|"lower"|null]} with one item per sample in supplied order.';
function evidenceMessages(arm) {
  if (arm === 'code') {
    const content = `Evidence: editable timeline code\n${JSON.stringify(codeEvidence)}\nSample timestamps (seconds): ${frames.map((frame) => frame.time).join(', ')}`;
    return [{ role: 'user', content }, { role: 'user', content: question }];
  }
  const content = [{ type: 'input_text', text: `Evidence: rendered video frames from the same 8-second render. Sample timestamps in seconds, in order: ${frames.map((frame) => frame.time).join(', ')}.` }];
  for (const frame of frames) {
    content.push({ type: 'input_text', text: `Sample at ${frame.time} seconds.` });
    content.push({ type: 'input_image', image_url: `data:image/jpeg;base64,${frame.data}`, detail: 'high' });
  }
  return [{ role: 'user', content }, { role: 'user', content: question }];
}
function extractText(raw) {
  if (typeof raw.output_text === 'string') return raw.output_text;
  return (raw.output ?? []).flatMap((item) => item.content ?? []).filter((item) => item.type === 'output_text').map((item) => item.text).join('\n');
}
function score(parsed) {
  if (!parsed || !Array.isArray(parsed.samples)) return { parseable: false, exact: 0, textExact: 0, regionExact: 0, total: frames.length };
  const details = frames.map((frame, index) => {
    const actual = parsed.samples[index];
    const expected = study.answerKey[index];
    const textCorrect = actual?.time_seconds === frame.time && actual?.text === expected.text;
    const regionCorrect = actual?.time_seconds === frame.time && actual?.vertical_region === expected.verticalRegion;
    return { timeSeconds: frame.time, textCorrect, regionCorrect, exactBothCorrect: textCorrect && regionCorrect };
  });
  return {
    parseable: parsed.samples.length === frames.length,
    exact: details.filter((item) => item.exactBothCorrect).length,
    textExact: details.filter((item) => item.textCorrect).length,
    regionExact: details.filter((item) => item.regionCorrect).length,
    total: frames.length,
    details,
  };
}
const perCallReservationUsd = (maxInputTokensPerRequest * prices.input + maxOutputTokens * prices.output) / 1_000_000;
const requestCount = repeats * 2;
const calibrationActualEstimateUsd = 0.00185404;
const totalReserveUsd = calibrationActualEstimateUsd + requestCount * perCallReservationUsd;
const base = {
  schemaVersion: 1,
  model,
  reasoningEffort: effort,
  repeats,
  requestCount,
  pricesUsdPerMillionTokens: prices,
  maxInputTokensPerRequest,
  maxOutputTokens,
  perCallReservationUsd,
  totalReserveUsd,
  calibrationActualEstimateUsd,
  maxSpendUsd,
  prompt: { system, question },
  frames: frames.map((frame) => ({ timeSeconds: frame.time, path: frame.file.replace(root + '/', ''), sha256: frame.sha256, bytes: frame.bytes.length })),
};
if (totalReserveUsd >= maxSpendUsd) throw new Error('Worst-case reserve is not strictly below the authorized cap.');
if (process.argv.includes('--dry-run')) {
  process.stdout.write(JSON.stringify({ ...base, keyPlaceholderPresent: Boolean(key), codeEvidenceBytes: Buffer.byteLength(JSON.stringify(codeEvidence)) }, null, 2) + '\n');
  process.exit(0);
}
if (!key) throw new Error('Configured network-secret placeholder is unavailable.');

const results = [];
let chargedEstimateUsd = 0;
for (let repeat = 1; repeat <= repeats; repeat++) {
  for (const arm of ['code', 'frames']) {
    if (results.length >= requestCount) throw new Error('Hard request count guard reached.');
    const started = Date.now();
    const input = [{ role: 'system', content: system }, ...evidenceMessages(arm)];
    let response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, reasoning: { effort }, max_output_tokens: maxOutputTokens, input }),
      });
    } catch {
      results.push({ repeat, arm, failed: true, reason: 'network-or-redirect-error' });
      writeFileSync(outPath, JSON.stringify({ ...base, results, chargedEstimateUsd }, null, 2) + '\n', { mode: 0o600 });
      throw new Error('Stopped on network or redirect error; one request attempt, no retry, sensitive details suppressed.');
    }
    if (!response.ok) {
      results.push({ repeat, arm, status: response.status, failed: true });
      writeFileSync(outPath, JSON.stringify({ ...base, results, stoppedAt: { repeat, arm, status: response.status }, chargedEstimateUsd }, null, 2) + '\n', { mode: 0o600 });
      throw new Error(`Stopped on first non-2xx HTTP status ${response.status}; body intentionally not read or logged.`);
    }
    let raw;
    try { raw = await response.json(); } catch {
      results.push({ repeat, arm, status: response.status, failed: true, reason: 'invalid-json-response' });
      writeFileSync(outPath, JSON.stringify({ ...base, results, chargedEstimateUsd }, null, 2) + '\n', { mode: 0o600 });
      throw new Error('Stopped on invalid response JSON; response body intentionally suppressed.');
    }
    const usage = raw.usage ?? {};
    const inputTokens = Number.isInteger(usage.input_tokens) ? usage.input_tokens : null;
    const outputTokens = Number.isInteger(usage.output_tokens) ? usage.output_tokens : null;
    const cachedInputTokens = Number.isInteger(usage.input_tokens_details?.cached_tokens) ? usage.input_tokens_details.cached_tokens : null;
    if (inputTokens === null || outputTokens === null || inputTokens > maxInputTokensPerRequest || outputTokens > maxOutputTokens || (cachedInputTokens !== null && (cachedInputTokens < 0 || cachedInputTokens > inputTokens))) {
      results.push({ repeat, arm, status: response.status, failed: true, reason: 'invalid-or-over-envelope-usage' });
      writeFileSync(outPath, JSON.stringify({ ...base, results, chargedEstimateUsd }, null, 2) + '\n', { mode: 0o600 });
      throw new Error('Stopped: provider usage was invalid or exceeded the reserved envelope.');
    }
    const cached = cachedInputTokens ?? 0;
    const rateCostUsd = ((inputTokens - cached) * prices.input + cached * prices.cachedInput + outputTokens * prices.output) / 1_000_000;
    chargedEstimateUsd += rateCostUsd;
    const outputText = extractText(raw);
    let parsed = null;
    try { parsed = JSON.parse(outputText); } catch {}
    results.push({
      repeat,
      arm,
      status: response.status,
      returnedModel: raw.model ?? null,
      elapsedMs: Date.now() - started,
      usage: { inputTokens, cachedInputTokens, outputTokens },
      rateCostUsd,
      responseText: outputText,
      score: score(parsed),
    });
    writeFileSync(outPath, JSON.stringify({ ...base, results, chargedEstimateUsd }, null, 2) + '\n', { mode: 0o600 });
  }
}

````

## Complete confirmatory per-request results (`results-confirmatory.json`)

````json
{
  "schemaVersion": 1,
  "model": "gpt-6-luna",
  "reasoningEffort": "low",
  "repeats": 3,
  "requestCount": 6,
  "pricesUsdPerMillionTokens": {
    "input": 0.1,
    "cachedInput": 0.01,
    "output": 0.5
  },
  "maxInputTokensPerRequest": 40000,
  "maxOutputTokens": 800,
  "perCallReservationUsd": 0.0044,
  "totalReserveUsd": 0.02825404,
  "calibrationActualEstimateUsd": 0.00185404,
  "maxSpendUsd": 2,
  "prompt": {
    "system": "Answer only from the supplied evidence. Do not infer text that is not visible or specified. Return valid JSON only.",
    "question": "For each supplied sample timestamp, report the dominant centered white title overlay. Ignore the small black timecode box at the upper-left of the video. Preserve exact case, spaces, punctuation, and digits. Also report the overlay center vertical region as upper, middle, or lower. If no title is present, use null for text and region. Return {\"samples\":[{\"time_seconds\":number,\"text\":string|null,\"vertical_region\":\"upper\"|\"middle\"|\"lower\"|null]} with one item per sample in supplied order."
  },
  "frames": [
    {
      "timeSeconds": 0.75,
      "path": "frames/east.jpg",
      "sha256": "00f5c55f4d259708dc96fba1e04fce3c7ee34e79c919cb50c66d491e0fe73b51",
      "bytes": 131210
    },
    {
      "timeSeconds": 2.75,
      "path": "frames/gate.jpg",
      "sha256": "4a7ec9c1528f3dcf89f333cacc8ada943fa7d49927d713be69001df108218daa",
      "bytes": 136277
    },
    {
      "timeSeconds": 4.75,
      "path": "frames/lot.jpg",
      "sha256": "ee222f431356c16104791a3dcb96587ace9a24b4c2c1f3647cb8128813a9ae4c",
      "bytes": 134750
    },
    {
      "timeSeconds": 6.75,
      "path": "frames/total.jpg",
      "sha256": "a382141607c2d017b58db8c4add891d280821a7277921b36ee70bfea95c75632",
      "bytes": 137862
    }
  ],
  "results": [
    {
      "repeat": 1,
      "arm": "code",
      "status": 200,
      "returnedModel": "gpt-6-luna",
      "elapsedMs": 2529,
      "usage": {
        "inputTokens": 381,
        "cachedInputTokens": 0,
        "outputTokens": 230
      },
      "rateCostUsd": 0.00015309999999999998,
      "responseText": "{\"samples\":[{\"time_seconds\":0.75,\"text\":\"Route 04 / EAST\",\"vertical_region\":\"middle\"},{\"time_seconds\":2.75,\"text\":\"Gate B12 / 07:40\",\"vertical_region\":\"middle\"},{\"time_seconds\":4.75,\"text\":\"Lot C-09 / 1250\",\"vertical_region\":\"middle\"},{\"time_seconds\":6.75,\"text\":\"TOTAL $42.80\",\"vertical_region\":\"middle\"}]}",
      "score": {
        "parseable": true,
        "exact": 4,
        "textExact": 4,
        "regionExact": 4,
        "total": 4,
        "details": [
          {
            "timeSeconds": 0.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 2.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 4.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 6.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          }
        ]
      }
    },
    {
      "repeat": 1,
      "arm": "frames",
      "status": 200,
      "returnedModel": "gpt-6-luna",
      "elapsedMs": 1714,
      "usage": {
        "inputTokens": 10010,
        "cachedInputTokens": 10007,
        "outputTokens": 95
      },
      "rateCostUsd": 0.00014787,
      "responseText": "{\"samples\":[{\"time_seconds\":0.75,\"text\":\"Route 04 / EAST\",\"vertical_region\":\"middle\"},{\"time_seconds\":2.75,\"text\":\"Gate B12 / 07:40\",\"vertical_region\":\"middle\"},{\"time_seconds\":4.75,\"text\":\"Lot C-09 / 1250\",\"vertical_region\":\"middle\"},{\"time_seconds\":6.75,\"text\":\"TOTAL $42.80\",\"vertical_region\":\"middle\"}]}",
      "score": {
        "parseable": true,
        "exact": 4,
        "textExact": 4,
        "regionExact": 4,
        "total": 4,
        "details": [
          {
            "timeSeconds": 0.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 2.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 4.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 6.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          }
        ]
      }
    },
    {
      "repeat": 2,
      "arm": "code",
      "status": 200,
      "returnedModel": "gpt-6-luna",
      "elapsedMs": 1888,
      "usage": {
        "inputTokens": 381,
        "cachedInputTokens": 0,
        "outputTokens": 234
      },
      "rateCostUsd": 0.0001551,
      "responseText": "{\"samples\":[{\"time_seconds\":0.75,\"text\":\"Route 04 / EAST\",\"vertical_region\":\"middle\"},{\"time_seconds\":2.75,\"text\":\"Gate B12 / 07:40\",\"vertical_region\":\"middle\"},{\"time_seconds\":4.75,\"text\":\"Lot C-09 / 1250\",\"vertical_region\":\"middle\"},{\"time_seconds\":6.75,\"text\":\"TOTAL $42.80\",\"vertical_region\":\"middle\"}]}",
      "score": {
        "parseable": true,
        "exact": 4,
        "textExact": 4,
        "regionExact": 4,
        "total": 4,
        "details": [
          {
            "timeSeconds": 0.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 2.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 4.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 6.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          }
        ]
      }
    },
    {
      "repeat": 2,
      "arm": "frames",
      "status": 200,
      "returnedModel": "gpt-6-luna",
      "elapsedMs": 1578,
      "usage": {
        "inputTokens": 10010,
        "cachedInputTokens": 10007,
        "outputTokens": 95
      },
      "rateCostUsd": 0.00014787,
      "responseText": "{\"samples\":[{\"time_seconds\":0.75,\"text\":\"Route 04 / EAST\",\"vertical_region\":\"middle\"},{\"time_seconds\":2.75,\"text\":\"Gate B12 / 07:40\",\"vertical_region\":\"middle\"},{\"time_seconds\":4.75,\"text\":\"Lot C-09 / 1250\",\"vertical_region\":\"middle\"},{\"time_seconds\":6.75,\"text\":\"TOTAL $42.80\",\"vertical_region\":\"middle\"}]}",
      "score": {
        "parseable": true,
        "exact": 4,
        "textExact": 4,
        "regionExact": 4,
        "total": 4,
        "details": [
          {
            "timeSeconds": 0.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 2.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 4.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 6.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          }
        ]
      }
    },
    {
      "repeat": 3,
      "arm": "code",
      "status": 200,
      "returnedModel": "gpt-6-luna",
      "elapsedMs": 1689,
      "usage": {
        "inputTokens": 381,
        "cachedInputTokens": 0,
        "outputTokens": 175
      },
      "rateCostUsd": 0.0001256,
      "responseText": "{\"samples\":[{\"time_seconds\":0.75,\"text\":\"Route 04 / EAST\",\"vertical_region\":\"middle\"},{\"time_seconds\":2.75,\"text\":\"Gate B12 / 07:40\",\"vertical_region\":\"middle\"},{\"time_seconds\":4.75,\"text\":\"Lot C-09 / 1250\",\"vertical_region\":\"middle\"},{\"time_seconds\":6.75,\"text\":\"TOTAL $42.80\",\"vertical_region\":\"middle\"}]}",
      "score": {
        "parseable": true,
        "exact": 4,
        "textExact": 4,
        "regionExact": 4,
        "total": 4,
        "details": [
          {
            "timeSeconds": 0.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 2.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 4.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 6.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          }
        ]
      }
    },
    {
      "repeat": 3,
      "arm": "frames",
      "status": 200,
      "returnedModel": "gpt-6-luna",
      "elapsedMs": 1376,
      "usage": {
        "inputTokens": 10010,
        "cachedInputTokens": 10007,
        "outputTokens": 95
      },
      "rateCostUsd": 0.00014787,
      "responseText": "{\"samples\":[{\"time_seconds\":0.75,\"text\":\"Route 04 / EAST\",\"vertical_region\":\"middle\"},{\"time_seconds\":2.75,\"text\":\"Gate B12 / 07:40\",\"vertical_region\":\"middle\"},{\"time_seconds\":4.75,\"text\":\"Lot C-09 / 1250\",\"vertical_region\":\"middle\"},{\"time_seconds\":6.75,\"text\":\"TOTAL $42.80\",\"vertical_region\":\"middle\"}]}",
      "score": {
        "parseable": true,
        "exact": 4,
        "textExact": 4,
        "regionExact": 4,
        "total": 4,
        "details": [
          {
            "timeSeconds": 0.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 2.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 4.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 6.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          }
        ]
      }
    }
  ],
  "chargedEstimateUsd": 0.0008774100000000001
}

````

## Complete calibration results, including truncated output (`results-calibration-truncated.json`)

````json
{
  "schemaVersion": 1,
  "model": "gpt-6-luna",
  "reasoningEffort": "low",
  "repeats": 3,
  "requestCount": 6,
  "pricesUsdPerMillionTokens": {
    "input": 0.1,
    "cachedInput": 0.01,
    "output": 0.5
  },
  "maxInputTokensPerRequest": 40000,
  "maxOutputTokens": 250,
  "perCallReservationUsd": 0.004125,
  "totalReserveUsd": 0.02475,
  "maxSpendUsd": 2,
  "prompt": {
    "system": "Answer only from the supplied evidence. Do not infer text that is not visible or specified. Return valid JSON only.",
    "question": "For each supplied sample timestamp, report the dominant centered white title overlay. Ignore the small black timecode box at the upper-left of the video. Preserve exact case, spaces, punctuation, and digits. Also report the overlay center vertical region as upper, middle, or lower. If no title is present, use null for text and region. Return {\"samples\":[{\"time_seconds\":number,\"text\":string|null,\"vertical_region\":\"upper\"|\"middle\"|\"lower\"|null]} with one item per sample in supplied order."
  },
  "frames": [
    {
      "timeSeconds": 0.75,
      "path": "frames/east.jpg",
      "sha256": "00f5c55f4d259708dc96fba1e04fce3c7ee34e79c919cb50c66d491e0fe73b51",
      "bytes": 131210
    },
    {
      "timeSeconds": 2.75,
      "path": "frames/gate.jpg",
      "sha256": "4a7ec9c1528f3dcf89f333cacc8ada943fa7d49927d713be69001df108218daa",
      "bytes": 136277
    },
    {
      "timeSeconds": 4.75,
      "path": "frames/lot.jpg",
      "sha256": "ee222f431356c16104791a3dcb96587ace9a24b4c2c1f3647cb8128813a9ae4c",
      "bytes": 134750
    },
    {
      "timeSeconds": 6.75,
      "path": "frames/total.jpg",
      "sha256": "a382141607c2d017b58db8c4add891d280821a7277921b36ee70bfea95c75632",
      "bytes": 137862
    }
  ],
  "results": [
    {
      "repeat": 1,
      "arm": "code",
      "status": 200,
      "returnedModel": "gpt-6-luna",
      "elapsedMs": 3464,
      "usage": {
        "inputTokens": 381,
        "cachedInputTokens": 0,
        "outputTokens": 250
      },
      "rateCostUsd": 0.0001631,
      "responseText": "{\"samples\":[{\"time_seconds\":0.75,\"text\":\"Route 04 / EAST\",\"",
      "score": {
        "parseable": false,
        "exact": 0,
        "textExact": 0,
        "regionExact": 0,
        "total": 4
      }
    },
    {
      "repeat": 1,
      "arm": "frames",
      "status": 200,
      "returnedModel": "gpt-6-luna",
      "elapsedMs": 2171,
      "usage": {
        "inputTokens": 10010,
        "cachedInputTokens": 0,
        "outputTokens": 95
      },
      "rateCostUsd": 0.0010485,
      "responseText": "{\"samples\":[{\"time_seconds\":0.75,\"text\":\"Route 04 / EAST\",\"vertical_region\":\"middle\"},{\"time_seconds\":2.75,\"text\":\"Gate B12 / 07:40\",\"vertical_region\":\"middle\"},{\"time_seconds\":4.75,\"text\":\"Lot C-09 / 1250\",\"vertical_region\":\"middle\"},{\"time_seconds\":6.75,\"text\":\"TOTAL $42.80\",\"vertical_region\":\"middle\"}]}",
      "score": {
        "parseable": true,
        "exact": 4,
        "textExact": 4,
        "regionExact": 4,
        "total": 4,
        "details": [
          {
            "timeSeconds": 0.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 2.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 4.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 6.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          }
        ]
      }
    },
    {
      "repeat": 2,
      "arm": "code",
      "status": 200,
      "returnedModel": "gpt-6-luna",
      "elapsedMs": 2157,
      "usage": {
        "inputTokens": 381,
        "cachedInputTokens": 0,
        "outputTokens": 236
      },
      "rateCostUsd": 0.0001561,
      "responseText": "{\"samples\":[{\"time_seconds\":0.75,\"text\":\"Route 04 / EAST\",\"vertical_region\":\"middle\"},{\"time_seconds\":2.75,\"text\":\"Gate B12 / 07:40\",\"vertical_region\":\"middle\"},{\"time_seconds\":4.75,\"text\":\"Lot C-09 / 1250\",\"vertical_region\":\"middle\"},{\"time_seconds\":6.75,\"text\":\"TOTAL $42.80\",\"vertical_region\":\"middle\"}]}",
      "score": {
        "parseable": true,
        "exact": 4,
        "textExact": 4,
        "regionExact": 4,
        "total": 4,
        "details": [
          {
            "timeSeconds": 0.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 2.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 4.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 6.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          }
        ]
      }
    },
    {
      "repeat": 2,
      "arm": "frames",
      "status": 200,
      "returnedModel": "gpt-6-luna",
      "elapsedMs": 3381,
      "usage": {
        "inputTokens": 10010,
        "cachedInputTokens": 10007,
        "outputTokens": 95
      },
      "rateCostUsd": 0.00014787,
      "responseText": "{\"samples\":[{\"time_seconds\":0.75,\"text\":\"Route 04 / EAST\",\"vertical_region\":\"middle\"},{\"time_seconds\":2.75,\"text\":\"Gate B12 / 07:40\",\"vertical_region\":\"middle\"},{\"time_seconds\":4.75,\"text\":\"Lot C-09 / 1250\",\"vertical_region\":\"middle\"},{\"time_seconds\":6.75,\"text\":\"TOTAL $42.80\",\"vertical_region\":\"middle\"}]}",
      "score": {
        "parseable": true,
        "exact": 4,
        "textExact": 4,
        "regionExact": 4,
        "total": 4,
        "details": [
          {
            "timeSeconds": 0.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 2.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 4.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 6.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          }
        ]
      }
    },
    {
      "repeat": 3,
      "arm": "code",
      "status": 200,
      "returnedModel": "gpt-6-luna",
      "elapsedMs": 2594,
      "usage": {
        "inputTokens": 381,
        "cachedInputTokens": 0,
        "outputTokens": 224
      },
      "rateCostUsd": 0.0001501,
      "responseText": "{\"samples\":[{\"time_seconds\":0.75,\"text\":\"Route 04 / EAST\",\"vertical_region\":\"middle\"},{\"time_seconds\":2.75,\"text\":\"Gate B12 / 07:40\",\"vertical_region\":\"middle\"},{\"time_seconds\":4.75,\"text\":\"Lot C-09 / 1250\",\"vertical_region\":\"middle\"},{\"time_seconds\":6.75,\"text\":\"TOTAL $42.80\",\"vertical_region\":\"middle\"}]}",
      "score": {
        "parseable": true,
        "exact": 4,
        "textExact": 4,
        "regionExact": 4,
        "total": 4,
        "details": [
          {
            "timeSeconds": 0.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 2.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 4.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 6.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          }
        ]
      }
    },
    {
      "repeat": 3,
      "arm": "frames",
      "status": 200,
      "returnedModel": "gpt-6-luna",
      "elapsedMs": 2495,
      "usage": {
        "inputTokens": 10010,
        "cachedInputTokens": 10007,
        "outputTokens": 176
      },
      "rateCostUsd": 0.00018837000000000001,
      "responseText": "{\"samples\":[{\"time_seconds\":0.75,\"text\":\"Route 04 / EAST\",\"vertical_region\":\"middle\"},{\"time_seconds\":2.75,\"text\":\"Gate B12 / 07:40\",\"vertical_region\":\"middle\"},{\"time_seconds\":4.75,\"text\":\"Lot C-09 / 1250\",\"vertical_region\":\"middle\"},{\"time_seconds\":6.75,\"text\":\"TOTAL $42.80\",\"vertical_region\":\"middle\"}]}",
      "score": {
        "parseable": true,
        "exact": 4,
        "textExact": 4,
        "regionExact": 4,
        "total": 4,
        "details": [
          {
            "timeSeconds": 0.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 2.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 4.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          },
          {
            "timeSeconds": 6.75,
            "textCorrect": true,
            "regionCorrect": true,
            "exactBothCorrect": true
          }
        ]
      }
    }
  ],
  "chargedEstimateUsd": 0.00185404
}

````
