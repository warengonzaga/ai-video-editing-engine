#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const parent = dirname(root);
const outBase = join(root, 'runs');
const projectRoot = join(root, 'aivee', 'video-projects', 'baseline');
const baselineTimelinePath = join(root, 'baselines', 'aivee-timeline.json');
const cli = '<published-aivee-cli-path>';
const guiBaseline = join(root, 'kdenlive', 'baseline.kdenlive');
const stage = '<isolated-xvfb-stage>';
const model = 'gpt-6-luna';
const effort = 'low';
const endpoint = 'https://api.openai.com/v1/responses';
const key = process.env.BENCHMARK_OPENAI_API_KEY;
const capUsd = 2;
const priorEstimateUsd = 0.00273145;
const prices = { input: 0.10, cachedInput: 0.01, output: 0.50 };
const maxInputTokensPerRequest = 50_000;
const maxOutputTokens = 1_500;
const maxRequestsTotal = 100;
const perRequestWorstCaseUsd = (maxInputTokensPerRequest * prices.input + maxOutputTokens * prices.output) / 1_000_000;
const worstCaseTotalUsd = priorEstimateUsd + maxRequestsTotal * perRequestWorstCaseUsd;
const runId = `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`;
const outDir = join(outBase, runId);
const system = 'You are editing the same synthetic vertical reel with the supplied local editor tools. The complete current timeline state is provided on every turn; do not inspect it again. Make only the requested change, preserve source start at zero and keep video and source audio synchronized. Validate and render after each user request. If FFprobe reports a duration more than 0.1 seconds away from the requested duration, continue editing through the provided tools and render again until it matches; do not stop with a mismatch. Use only the provided tools; never access the network, secrets, shell, DOM, or hidden editor/project internals. Report completion only after the rendered output confirms the requested duration and both streams.';
const tasks = [
  'Task 1 only: This synthetic vertical reel is about 8 seconds long. Shorten it to exactly 4.0 seconds from the beginning, preserving the existing video and its source audio in sync. Do not perform the later 3-second revision yet. Save the project state and render this 4-second revision.',
  'Task 2, after the 4-second revision is complete: Shorten the current edit from 4.0 seconds to exactly 3.0 seconds from the same beginning. Remove everything after 3.0 seconds from both linked video and audio. Do not add or duplicate clips. Keep source audio synchronized. Save and render the revised 3-second output, then correct it if the measured render is still around 4 seconds.',
];

const ensure = (ok, message) => { if (!ok) throw new Error(message); };
const sha = (b) => createHash('sha256').update(b).digest('hex');
const safeWrite = (path, data) => writeFileSync(path, data, { mode: 0o600 });
const runProc = (file, args, options = {}) => {
  const result = spawnSync(file, args, { encoding: 'utf8', maxBuffer: 2_000_000, timeout: options.timeout ?? 180_000, env: options.env ?? process.env });
  if (result.error || result.status !== 0) throw new Error(`Local tool failed (${result.status ?? 'spawn'}); details suppressed from model request.`);
  return result.stdout ?? '';
};
const ffprobe = (file) => {
  const text = runProc('/usr/bin/ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,r_frame_rate', '-of', 'json', file], { timeout: 30_000 });
  const raw = JSON.parse(text);
  return { durationSeconds: Number(raw.format?.duration ?? 0), streams: raw.streams ?? [] };
};
const capture = (path) => {
  const env = { ...process.env, DISPLAY: ':98', XAUTHORITY: `${stage}/xauth` };
  runProc('/usr/bin/import', ['-window', 'root', path], { env, timeout: 15_000 });
  const bytes = readFileSync(path);
  ensure(bytes.length > 0 && bytes.length <= 2_000_000, 'Screenshot outside byte bound.');
  return bytes;
};
const xdo = (args) => runProc(`${stage}/root/usr/bin/xdotool`, args, {
  env: { ...process.env, DISPLAY: ':98', XAUTHORITY: `${stage}/xauth`, LD_LIBRARY_PATH: `${stage}/root/usr/lib/x86_64-linux-gnu` },
  timeout: 10_000,
});
const wait = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

const timelinePath = join(projectRoot, 'timeline.json');
const originalTimeline = readFileSync(baselineTimelinePath, 'utf8');
const baselineDuration = JSON.parse(originalTimeline).project.durationSeconds;
const kdenliveProbe = ffprobe(join(root, 'kdenlive', 'baseline-render.mp4'));
const sourcePath = join(parent, 'aivee-project', 'assets', 'camera.mp4');
const sourceHash = sha(readFileSync(sourcePath));

if (process.argv.includes('--dry-run')) {
  process.stdout.write(JSON.stringify({
    mode: 'preflight-only; no API requests', model, effort, endpoint,
    secretPlaceholderPresent: Boolean(key), requestCountCeiling: maxRequestsTotal,
    perRequestInputTokenCeiling: maxInputTokensPerRequest, maxOutputTokens,
    worstCaseTotalUsdIncludingPriorStudy: worstCaseTotalUsd, capUsd,
    baseline: { aiveeDurationSeconds: baselineDuration, kdenliveRenderedDurationSeconds: kdenliveProbe.durationSeconds, sourceSha256: sourceHash },
    tasks,
  }, null, 2) + '\n');
  process.exit(0);
}

ensure(process.argv.includes('--run'), 'Pass --dry-run or --run.');
ensure(Boolean(key), 'Configured HTTP-secret placeholder unavailable; no request sent.');
ensure(worstCaseTotalUsd < capUsd, 'Worst-case reserve is not strictly below the authorized cap.');
ensure(existsSync(guiBaseline), 'Missing native Kdenlive baseline.');
ensure(existsSync(projectRoot) && existsSync(timelinePath), 'Missing AIVEE baseline project/timeline.');
mkdirSync(outDir, { recursive: true, mode: 0o700 });
const eventsPath = join(outDir, 'events.jsonl');
let requestCount = 0;
let reservedUsd = priorEstimateUsd;
let estimatedBilledUsd = 0;
const apiRecords = [];
const actionRecords = [];
const qaRecords = [];

const recordEvent = (record) => safeWrite(eventsPath, `${readFileSync(eventsPath, 'utf8') ?? ''}${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`);
safeWrite(eventsPath, '');

const toolsAivee = [
  { type: 'function', name: 'edit_current', description: 'Edit the current AIVEE 0.5.0 timeline. For this task, apply a synchronized source trim of this linked video/audio pair using the provided exact sourceOut. This adapter applies the same trim to video-main/camera-main and audio-main/camera-audio using the published CLI trim operation, then sets the project duration to the new ending using the published CLI set-project-state operation. sourceIn is zero.', parameters: { type: 'object', properties: { operation: { type: 'object', properties: { type: { type: 'string', enum: ['trim-linked-pair'] }, sourceIn: { type: 'number', enum: [0] }, sourceOut: { type: 'number', enum: [4, 3] } }, required: ['type', 'sourceIn', 'sourceOut'], additionalProperties: false } }, required: ['operation'], additionalProperties: false } },
  { type: 'function', name: 'validate_current', description: 'Validate the current state with the published AIVEE CLI.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
  { type: 'function', name: 'save_current', description: 'Persist the current timeline revision in the AIVEE project.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
  { type: 'function', name: 'render_revision', description: 'Render the current AIVEE timeline and return independent ffprobe metadata.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
];
const toolsGui = [
  { type: 'function', name: 'gui_action', description: 'Operate the visible Kdenlive window only. Supported actions: screenshot, click, drag, key, type_text. Coordinates use the 1920x1080 screenshot. No shell, DOM, or project-file operations.', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['screenshot', 'click', 'drag', 'key', 'type_text'] }, x: { type: 'integer' }, y: { type: 'integer' }, button: { type: 'string', enum: ['left', 'middle', 'right'] }, fromX: { type: 'integer' }, fromY: { type: 'integer' }, toX: { type: 'integer' }, toY: { type: 'integer' }, key: { type: 'string' }, text: { type: 'string' } }, required: ['action'], additionalProperties: false } },
  { type: 'function', name: 'save_current', description: 'Save the current Kdenlive revision using the visible editor shortcut.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
  { type: 'function', name: 'render_revision', description: 'Render the current Kdenlive project through the visible Render Project dialog and return independent ffprobe metadata.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
];

const localExec = (args, timeout = 120_000) => runProc(process.execPath, [cli, ...args], {
  timeout,
  env: { ...process.env, HYPERFRAMES_CACHE_DIR: join(root, 'cache'), HYPERFRAMES_BROWSER_PATH: '/usr/bin/chromium' },
});

async function postModel(arm, taskIndex, taskText, state, priorSummary, imageBytes, toolDefs, previousResponseId = null, functionResults = []) {
  if (requestCount >= maxRequestsTotal) throw new Error('Request-count ceiling reached before request.');
  const reserve = perRequestWorstCaseUsd;
  if (reservedUsd + reserve >= capUsd) throw new Error('Worst-case request reserve would reach the cap; stopped before request.');
  requestCount++;
  reservedUsd += reserve;
  const userMessage = { role: 'user', content: `${taskText}\n\nCurrent state summary: ${priorSummary || 'No tool action has been performed in this task.'}\n\nState evidence: ${state}` };
  const input = previousResponseId
    ? [...functionResults, userMessage]
    : [
      { role: 'system', content: `${system}\nArm: ${arm}. Model: ${model}; reasoning effort: ${effort}.` },
      userMessage,
    ];
  let screenshot = null;
  if (imageBytes) {
    screenshot = { path: imageBytes.path, sha256: sha(imageBytes.bytes), bytes: imageBytes.bytes.length };
    userMessage.content = [
      { type: 'input_text', text: userMessage.content },
      { type: 'input_image', image_url: `data:image/png;base64,${imageBytes.bytes.toString('base64')}`, detail: 'high' },
    ];
  }
  const body = { model, reasoning: { effort }, max_output_tokens: maxOutputTokens, input, tools: toolDefs, tool_choice: 'auto', ...(previousResponseId ? { previous_response_id: previousResponseId } : {}) };
  const requestBytes = Buffer.byteLength(JSON.stringify(body));
  ensure(requestBytes < 3_000_000, 'Request body exceeds local safety bound.');
  const started = Date.now();
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120_000),
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    const failure = { arm, task: taskIndex + 1, requestIndex: requestCount, failed: true, reason: 'network-or-redirect-error', requestBytes, screenshot };
    apiRecords.push(failure); recordEvent({ type: 'api-failure', ...failure });
    saveResults();
    throw new Error('Stopped on one network/redirect failure. No automatic retry; details suppressed.');
  }
  if (!response.ok) {
    const failure = { arm, task: taskIndex + 1, requestIndex: requestCount, failed: true, status: response.status, requestBytes, screenshot };
    apiRecords.push(failure); recordEvent({ type: 'api-failure', ...failure });
    saveResults();
    throw new Error(`Stopped on HTTP ${response.status}. Body intentionally not read or logged.`);
  }
  let raw;
  try { raw = await response.json(); } catch {
    const failure = { arm, task: taskIndex + 1, requestIndex: requestCount, failed: true, status: response.status, reason: 'invalid-json', requestBytes, screenshot };
    apiRecords.push(failure); recordEvent({ type: 'api-failure', ...failure }); saveResults();
    throw new Error('Stopped on invalid JSON response; response body suppressed.');
  }
  const usage = raw.usage ?? {};
  const inTokens = Number.isInteger(usage.input_tokens) ? usage.input_tokens : null;
  const outTokens = Number.isInteger(usage.output_tokens) ? usage.output_tokens : null;
  const cached = Number.isInteger(usage.input_tokens_details?.cached_tokens) ? usage.input_tokens_details.cached_tokens : 0;
  if (inTokens === null || outTokens === null || inTokens > maxInputTokensPerRequest || outTokens > maxOutputTokens || cached < 0 || cached > inTokens) {
    const failure = { arm, task: taskIndex + 1, requestIndex: requestCount, failed: true, status: response.status, reason: 'usage-outside-reserved-envelope', requestBytes, screenshot };
    apiRecords.push(failure); recordEvent({ type: 'api-failure', ...failure }); saveResults();
    throw new Error('Provider usage was invalid or outside the reserved envelope. Stopped without retry.');
  }
  const cost = ((inTokens - cached) * prices.input + cached * prices.cachedInput + outTokens * prices.output) / 1_000_000;
  estimatedBilledUsd += cost;
  const output = raw.output ?? [];
  const record = { arm, task: taskIndex + 1, requestIndex: requestCount, status: response.status, returnedModel: raw.model ?? null, elapsedMs: Date.now() - started, requestBytes, screenshot, usage: { inputTokens: inTokens, cachedInputTokens: cached, outputTokens: outTokens }, rateCostUsd: cost, output };
  apiRecords.push(record); recordEvent({ type: 'api-response', ...record }); saveResults();
  return { raw, output };
}

function saveResults() {
  safeWrite(join(outDir, 'results.json'), JSON.stringify({
    schemaVersion: 1, runId, model, effort, endpoint, taskCount: tasks.length,
    maxRequestsTotal, maxInputTokensPerRequest, maxOutputTokens, pricesUsdPerMillionTokens: prices,
    priorStudyEstimateUsd: priorEstimateUsd, reservedWorstCaseUsd: reservedUsd, actualRateEstimateUsd: estimatedBilledUsd,
    capUsd, apiRecords, actionRecords, qaRecords,
  }, null, 2) + '\n');
}

function timelineSummary(path) {
  const timeline = JSON.parse(readFileSync(path, 'utf8'));
  return { project: timeline.project, tracks: timeline.tracks.map((track) => ({ id: track.id, kind: track.kind, volume: track.volume, clips: track.clips })) };
}

function runAiveeTool(name, args, taskIndex) {
  const path = timelinePath;
  if (name === 'inspect_current') {
    const cliOutput = localExec(['timeline', 'inspect', path], 30_000);
    return { cliOutput, timeline: timelineSummary(path) };
  }
  if (name === 'edit_current') {
    ensure(args && args.operation && typeof args.operation === 'object', 'Missing operation.');
    const operation = args.operation;
    const supported = new Set(['trim', 'ripple-delete-range', 'move', 'set-volume', 'set-overlay-properties', 'add-clip', 'remove-clip', 'move-track', 'split']);
    if (operation.type === 'trim-linked-pair') {
      ensure(Number.isFinite(operation.sourceIn) && Number.isFinite(operation.sourceOut) && operation.sourceIn === 0 && operation.sourceOut > operation.sourceIn, 'Linked trim must use a positive range starting at zero.');
      const timeline = JSON.parse(readFileSync(path, 'utf8'));
      const video = timeline.tracks.find((track) => track.id === 'video-main')?.clips.find((clip) => clip.id === 'camera-main');
      const audio = timeline.tracks.find((track) => track.id === 'audio-main')?.clips.find((clip) => clip.id === 'camera-audio');
      ensure(video && audio && video.assetId === audio.assetId && video.sourceIn === audio.sourceIn && video.sourceOut === audio.sourceOut, 'Linked AIVEE video/audio baseline no longer matches.');
      ensure(operation.sourceOut <= video.sourceOut, 'Requested trim extends beyond the current source range.');
      const results = [];
      for (const [trackId, clipId] of [['video-main', 'camera-main'], ['audio-main', 'camera-audio']]) {
        const op = { type: 'trim', trackId, clipId, sourceIn: operation.sourceIn, sourceOut: operation.sourceOut };
        const suffix = `${actionRecords.length + 1}-${trackId}`;
        const opPath = join(outDir, `aivee-task-${taskIndex + 1}-op-${suffix}.json`);
        const nextPath = join(outDir, `aivee-task-${taskIndex + 1}-next-${suffix}.json`);
        safeWrite(opPath, JSON.stringify(op));
        const cliOutput = localExec(['timeline', 'edit', path, opPath, nextPath], 30_000);
        copyFileSync(nextPath, path);
        results.push({ trackId, clipId, cliOutput: cliOutput.slice(-500) });
      }
      const statePath = join(outDir, `aivee-task-${taskIndex + 1}-project-state.json`);
      const stateNextPath = join(outDir, `aivee-task-${taskIndex + 1}-project-state-next.json`);
      safeWrite(statePath, JSON.stringify({ type: 'set-project-state', state: { durationSeconds: operation.sourceOut - operation.sourceIn } }));
      const stateCliOutput = localExec(['timeline', 'edit', path, statePath, stateNextPath], 30_000);
      copyFileSync(stateNextPath, path);
      results.push({ operation: 'set-project-state', cliOutput: stateCliOutput.slice(-500) });
      return { appliedCliOperations: results, timeline: timelineSummary(path) };
    }
    ensure(supported.has(operation.type), 'Operation is outside benchmark allowlist.');
    const opPath = join(outDir, `aivee-task-${taskIndex + 1}-op-${actionRecords.length + 1}.json`);
    const nextPath = join(outDir, `aivee-task-${taskIndex + 1}-next-${actionRecords.length + 1}.json`);
    safeWrite(opPath, JSON.stringify(operation));
    const cliOutput = localExec(['timeline', 'edit', path, opPath, nextPath], 30_000);
    copyFileSync(nextPath, path);
    return { cliOutput, timeline: timelineSummary(path) };
  }
  if (name === 'validate_current') return { cliOutput: localExec(['timeline', 'validate', path], 30_000), valid: true };
  if (name === 'save_current') { safeWrite(join(outDir, `aivee-task-${taskIndex + 1}-saved.json`), readFileSync(path, 'utf8')); return { saved: true, timeline: timelineSummary(path) }; }
  if (name === 'render_revision') {
    const out = join(outDir, `aivee-task-${taskIndex + 1}.mp4`);
    const start = Date.now();
    const cliOutput = localExec(['timeline', 'render', projectRoot, path, out, 'standard'], 180_000);
    const qa = ffprobe(out);
    const record = { arm: 'aivee', task: taskIndex + 1, path: out, renderElapsedMs: Date.now() - start, cliOutput: cliOutput.slice(-2000), qa };
    qaRecords.push(record); saveResults();
    return { rendered: true, qa };
  }
  throw new Error('Unknown AIVEE tool.');
}

function runGuiTool(name, args, taskIndex) {
  const env = { ...process.env, DISPLAY: ':98', XAUTHORITY: `${stage}/xauth`, LD_LIBRARY_PATH: `${stage}/root/usr/lib/x86_64-linux-gnu` };
  if (name === 'gui_action') {
    const action = args.action;
    if (action === 'screenshot') return { ok: true };
    if (action === 'click') {
      ensure(Number.isInteger(args.x) && Number.isInteger(args.y) && args.x >= 0 && args.x < 1920 && args.y >= 0 && args.y < 1080, 'Click outside screenshot bounds.');
      const button = { left: '1', middle: '2', right: '3' }[args.button ?? 'left']; ensure(button, 'Invalid button.');
      xdo(['mousemove', String(args.x), String(args.y), 'click', button]);
    } else if (action === 'drag') {
      for (const n of ['fromX', 'fromY', 'toX', 'toY']) ensure(Number.isInteger(args[n]) && args[n] >= 0 && args[n] < (n.endsWith('X') ? 1920 : 1080), 'Drag outside screenshot bounds.');
      const button = { left: '1', middle: '2', right: '3' }[args.button ?? 'left']; ensure(button, 'Invalid button.');
      xdo(['mousemove', String(args.fromX), String(args.fromY), 'mousedown', button, 'mousemove', '--sync', String(args.toX), String(args.toY), 'mouseup', button]);
    } else if (action === 'key') {
      const aliases = { 'CTRL+A': 'Control_L+a', 'CTRL+Z': 'Control_L+z', 'CTRL+Y': 'Control_L+y' };
      const allowed = new Set(['Home', 'End', 'Left', 'Right', 'Up', 'Down', 'Delete', 'BackSpace', 'Return', 'Escape', 'Tab', 'space', 'Control_L+s', 'Control_L+z', 'Control_L+y', 'Control_L+a', 'Control_L+Return', 'Control_L+Shift_L+s', 'CTRL+A', 'CTRL+Z', 'CTRL+Y']);
      ensure(allowed.has(args.key), 'Key is outside allowlist.'); xdo(['key', aliases[args.key] ?? args.key]);
    } else if (action === 'type_text') {
      ensure(typeof args.text === 'string' && args.text.length <= 240 && !/[\r\n\0]/.test(args.text), 'Typed text outside bounds.');
      xdo(['type', '--clearmodifiers', args.text]);
    } else throw new Error('GUI action outside allowlist.');
    const screenPath = join(outDir, `gui-task-${taskIndex + 1}-screen-${actionRecords.length + 1}.png`);
    const bytes = capture(screenPath);
    return { ok: true, action, screenshotPath: screenPath, screenshotSha256: sha(bytes), screenshotBytes: bytes.length, _imageBytes: bytes, _imagePath: screenPath };
  }
  if (name === 'save_current') { xdo(['key', 'Control_L+s']); return { saved: true }; }
  if (name === 'render_revision') {
    const out = join(outDir, `gui-task-${taskIndex + 1}-render-${actionRecords.length + 1}.mp4`);
    const start = Date.now();
    // Open Render through Kdenlive's visible Project menu. The keyboard binding
    // can be intercepted by timeline marker editing when that pane has focus.
    xdo(['mousemove', '160', '14', 'click', '1']);
    waitBlocking(250);
    xdo(['mousemove', '160', '395', 'click', '1']);
    waitBlocking(1200);
    // Kdenlive 24.12 opens on Job Queue in this workspace. Switch to its visible
    // Render Project tab, set the output path, queue the render, then start it.
    xdo(['mousemove', '602', '149', 'click', '1']);
    waitBlocking(300);
    xdo(['mousemove', '804', '186', 'click', '1']); xdo(['key', 'Control_L+a']); xdo(['type', '--clearmodifiers', out]);
    xdo(['mousemove', '602', '665', 'click', '1']);
    waitBlocking(500);
    xdo(['mousemove', '689', '665', 'click', '1']);
    const deadline = Date.now() + 90_000;
    let lastSize = -1; let stable = 0;
    while (Date.now() < deadline) {
      if (existsSync(out)) {
        const size = readFileSync(out).length;
        if (size > 0 && size === lastSize) stable++; else stable = 0;
        lastSize = size;
        if (stable >= 2) break;
      }
      waitBlocking(1000);
    }
    ensure(existsSync(out) && lastSize > 0 && stable >= 2, 'Visible Kdenlive render did not complete within bound.');
    waitBlocking(1000);
    const qa = ffprobe(out);
    xdo(['mousemove', '981', '665', 'click', '1']);
    waitBlocking(500);
    const screenPath = join(outDir, `gui-task-${taskIndex + 1}-rendered.png`);
    const bytes = capture(screenPath);
    const record = { arm: 'kdenlive', task: taskIndex + 1, path: out, renderElapsedMs: Date.now() - start, qa, screenshotPath: screenPath, screenshotSha256: sha(bytes) };
    qaRecords.push(record); saveResults();
    return { rendered: true, qa, screenshotPath: screenPath, screenshotSha256: sha(bytes), screenshotBytes: bytes.length, _imageBytes: bytes, _imagePath: screenPath };
  }
  throw new Error('Unknown GUI tool.');
}
function waitBlocking(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) { /* bounded local UI wait */ }
}

async function runArm(arm, selectedTaskIndexes = [0, 1]) {
  const guiDefs = toolsGui;
  for (const taskIndex of selectedTaskIndexes) {
    const defs = arm === 'aivee' ? toolsAivee.map((tool) => tool.name === 'edit_current' ? { ...tool, parameters: { ...tool.parameters, properties: { ...tool.parameters.properties, operation: { ...tool.parameters.properties.operation, properties: { ...tool.parameters.properties.operation.properties, sourceOut: { type: 'number', enum: [taskIndex === 0 ? 4 : 3] } } } } } } : tool) : guiDefs;
    let finalText = '';
    let priorToolResult = '';
    let previousResponseId = null;
    let functionResults = [];
    for (let turn = 0; turn < 20; turn++) {
      let stateText = '';
      let image = null;
      if (arm === 'aivee') {
        stateText = JSON.stringify(timelineSummary(timelinePath));
      } else {
        const screenPath = join(outDir, `gui-task-${taskIndex + 1}-request-${turn + 1}.png`);
        const bytes = capture(screenPath);
        image = { path: screenPath, bytes };
        stateText = 'Current visible Kdenlive screenshot is attached. Use only that screenshot to decide UI actions.';
      }
      const requestPrompt = `${tasks[taskIndex]}${priorToolResult ? `\n\nMost recent tool result: ${priorToolResult}` : ''}`;
      const { raw, output } = await postModel(arm, taskIndex, requestPrompt, stateText, priorToolResult, image, defs, previousResponseId, functionResults);
      previousResponseId = raw.id;
      const calls = output.filter((item) => item.type === 'function_call');
      const textOutput = output.filter((item) => item.type === 'message').flatMap((item) => item.content ?? []).filter((item) => item.type === 'output_text').map((item) => item.text).join('\n');
      if (!calls.length) {
        const lastQa = [...qaRecords].reverse().find((item) => item.arm === arm && item.task === taskIndex + 1);
        const target = taskIndex === 0 ? 4 : 3;
        if (arm === 'kdenlive' && lastQa && Math.abs(lastQa.qa.durationSeconds - target) > 0.1 && turn < 19) {
          const delta = lastQa.qa.durationSeconds - target;
          priorToolResult = `The latest visible-UI render is ${lastQa.qa.durationSeconds.toFixed(3)} seconds, but the requested duration is ${target}.000 seconds. Remove about ${delta.toFixed(3)} seconds from the end of both linked video and audio while keeping the start at zero; use an accurate clip duration/end edit, then save and render again. Do not finish until FFprobe confirms the target.`;
          functionResults = [];
          continue;
        }
        finalText = textOutput; break;
      }
      ensure(calls.length <= 3, 'Too many simultaneous tool calls; stopped before executing any in batch.');
      const results = [];
      functionResults = [];
      for (const call of calls) {
        let args;
        try { args = JSON.parse(call.arguments || '{}'); } catch { throw new Error('Invalid tool arguments from model.'); }
        const started = Date.now();
        const result = arm === 'aivee' ? runAiveeTool(call.name, args, taskIndex) : runGuiTool(call.name, args, taskIndex);
        const imageBytes = result._imageBytes;
        const sanitized = { ...result }; delete sanitized._imageBytes; delete sanitized._imagePath;
        const actionRecord = { arm, task: taskIndex + 1, name: call.name, args, result: sanitized, elapsedMs: Date.now() - started };
        actionRecords.push(actionRecord); recordEvent({ type: 'tool-action', ...actionRecord });
        results.push(actionRecord);
        if (imageBytes) priorToolResult = `${call.name} completed successfully; a fresh Kdenlive screenshot is attached in the next request.`;
        else priorToolResult = JSON.stringify(sanitized).slice(0, 5000);
        functionResults.push({ type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(sanitized) });
      }
    }
    ensure(finalText, 'Agent did not return a final completion message within the turn bound.');
    safeWrite(join(outDir, `${arm}-task-${taskIndex + 1}-final.txt`), finalText);
  }
}

function taskResultSummary() {
  return qaRecords.map((item) => ({ arm: item.arm, task: item.task, renderElapsedMs: item.renderElapsedMs, path: item.path, durationSeconds: item.qa.durationSeconds, streams: item.qa.streams.map((s) => ({ codec_type: s.codec_type, codec_name: s.codec_name, width: s.width, height: s.height, r_frame_rate: s.r_frame_rate })) }));
}

safeWrite(join(outDir, 'study.json'), JSON.stringify({ schemaVersion: 1, runId, model, reasoningEffort: effort, tasks, system, pricesUsdPerMillionTokens: prices, priorStudyEstimateUsd: priorEstimateUsd, maxRequestsTotal, maxInputTokensPerRequest, maxOutputTokens, screenshotDetail: 'high', fixtureSource: sourcePath, fixtureSourceSha256: sourceHash, baseline: { aiveeDurationSeconds: baselineDuration, kdenliveRenderedDurationSeconds: kdenliveProbe.durationSeconds, kdenliveProject: guiBaseline } }, null, 2) + '\n');

function restoreAiveeBaseline() {
  copyFileSync(join(root, 'aivee', 'video-projects', 'baseline', 'timeline.json'), join(outDir, 'aivee-before.json'));
  safeWrite(timelinePath, originalTimeline);
}

try {
  const guiRevisionOnly = process.argv.includes('--gui-revision-only');
  const guiTask1Only = process.argv.includes('--gui-task1-only');
  if (!guiRevisionOnly && !guiTask1Only) {
    restoreAiveeBaseline();
    await runArm('aivee');
    // The visible Kdenlive project is the frozen baseline from which the GUI arm starts.
    await runArm('kdenlive');
  } else {
    // Resume only after an independently rendered 4-second GUI result.
    await runArm('kdenlive', guiRevisionOnly ? [1] : [0]);
  }
  safeWrite(join(outDir, 'summary.json'), JSON.stringify({ status: 'completed', requestCount, reservedWorstCaseUsd: reservedUsd, estimatedBilledUsd, includingPriorEstimateUsd: priorEstimateUsd + estimatedBilledUsd, tasks: tasks.length, qa: taskResultSummary() }, null, 2) + '\n');
  process.stdout.write(`Study complete. Artifacts: ${outDir}\n`);
} catch (error) {
  safeWrite(join(outDir, 'summary.json'), JSON.stringify({ status: 'stopped', requestCount, reservedWorstCaseUsd: reservedUsd, estimatedBilledUsd, includingPriorEstimateUsd: priorEstimateUsd + estimatedBilledUsd, error: String(error.message).slice(0, 200), qa: taskResultSummary() }, null, 2) + '\n');
  process.stderr.write(`Study stopped after ${requestCount} requests; artifact directory: ${outDir}; reason: ${String(error.message).slice(0, 200)}\n`);
  process.exitCode = 1;
}
