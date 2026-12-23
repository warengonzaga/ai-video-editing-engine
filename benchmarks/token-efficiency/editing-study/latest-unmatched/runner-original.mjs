#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { estimateTextInputUpperBound, persistBeforeUsageGuard, reserveUpperBoundUsd } from './safe-usage.mjs';
import { evaluateRenderProbe } from './media-qa.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const outBase = join(root, 'runs');
const fixtureRoot = resolve(process.env.AIVEE_EDITING_FIXTURE ?? join(root, 'parity-fixture-final2'));
const projectRoot = join(fixtureRoot, 'aivee', 'video-projects', 'parity-fixture');
const baselineTimelinePath = join(projectRoot, 'timeline.json');
const cli = resolve(process.env.AIVEE_PUBLISHED_CLI ?? join(root, 'published-aivee-0.5.0/package/src/cli.mjs'));
const guiBaseline = join(fixtureRoot, 'kdenlive', 'baseline.kdenlive');
const stage = resolve(process.env.AIVEE_XVFB_STAGE ?? join(root, 'xvfb-isolated'));
const model = 'gpt-6-luna';
const effort = 'low';
const endpoint = 'https://api.openai.com/v1/responses';
const key = process.env.BENCHMARK_OPENAI_API_KEY;
const capUsd = 5;
const operatingCeilingUsd = 4;
const unknownUsageReserveUsd = 1;
const priorEstimateUsd = 0.00273145;
const priorMeasuredStudyCostUsd = 0.00933534;
// Published GPT-6 Luna Standard rates. No Fast service tier or regional processing is requested.
// Requests above 272k input tokens use the provider's documented long-context multipliers.
const prices = { input: 0.10, cachedInput: 0.01, output: 0.50, longContextThresholdTokens: 272_000, longContextInputMultiplier: 2, longContextOutputMultiplier: 1.5 };
const contextWindowTokens = 1_050_000;
const maxInputTokensPerRequest = 50_000;
const maxOutputTokens = 2_048;
const maxRequestsTotal = 20;
const maxGuiScreenshots = 16;
const perRequestWorstCaseUsd = reserveUpperBoundUsd(contextWindowTokens, maxOutputTokens, prices);
const priorFailedRequestReserveUsd = perRequestWorstCaseUsd;
const initialReserveUsd = priorEstimateUsd + priorMeasuredStudyCostUsd + unknownUsageReserveUsd + priorFailedRequestReserveUsd;
const maxUnknownResponseReservations = Math.floor((operatingCeilingUsd - initialReserveUsd) / perRequestWorstCaseUsd);
const worstCaseTotalUsd = initialReserveUsd + maxUnknownResponseReservations * perRequestWorstCaseUsd;
const runId = `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`;
const outDir = join(outBase, runId);
const system = 'You are editing the same synthetic vertical reel with the supplied local editor tools. The complete current timeline state is provided on every turn; do not inspect it again. Make only the requested change, preserve source start at zero and keep video and source audio synchronized. Validate and render after each user request. If FFprobe reports a duration more than 0.1 seconds away from the requested duration, continue editing through the provided tools and render again until it matches; do not stop with a mismatch. Use only the provided tools; never access the network, secrets, shell, DOM, or hidden editor/project internals. If a benign save or backup-information dialog appears, dismiss it using its visible control; do not dismiss error dialogs. Report completion only after the rendered output confirms the requested duration and both streams.';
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
  const text = runProc('/usr/bin/ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,r_frame_rate,nb_read_frames,sample_rate,channels,start_time,duration', '-of', 'json', file], { timeout: 30_000 });
  const raw = JSON.parse(text);
  return { durationSeconds: Number(raw.format?.duration ?? 0), streams: raw.streams ?? [] };
};
const outputQa = (file, target) => {
  const probe = ffprobe(file);
  const structural = evaluateRenderProbe(probe, target);
  const sourceContent = JSON.parse(runProc('/usr/bin/python3', [join(root, 'verify-edit-output.py'), sourcePath, file, String(target)], { timeout: 90_000 }));
  return {
    probe,
    check: { passed: structural.passed && sourceContent.passed, errors: [...structural.errors, ...sourceContent.errors] },
    sourceContent,
  };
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
const kdenliveProbe = ffprobe(join(fixtureRoot, 'kdenlive', 'baseline.mp4'));
const sourcePath = join(fixtureRoot, 'assets', 'camera.mp4');
const sourceHash = sha(readFileSync(sourcePath));

if (process.argv.includes('--dry-run')) {
  process.stdout.write(JSON.stringify({
    mode: 'preflight-only; no API requests', model, effort, endpoint,
    secretPlaceholderPresent: Boolean(key), requestCountCeiling: maxRequestsTotal,
    contextWindowReservationTokens: contextWindowTokens, textInputTokenCeiling: maxInputTokensPerRequest,
    maxOutputTokens, maxGuiScreenshots,
    perRequestWholeContextWorstCaseUsd: perRequestWorstCaseUsd,
    worstCaseTotalUsdIfResponsesRemainUnknown: worstCaseTotalUsd, maxUnknownResponseReservations, operatingCeilingUsd, unknownUsageReserveUsd, priorFailedRequestReserveUsd, priorMeasuredStudyCostUsd, capUsd,
    baseline: { aiveeDurationSeconds: baselineDuration, kdenliveRenderedDurationSeconds: kdenliveProbe.durationSeconds, sourceSha256: sourceHash },
    tasks,
  }, null, 2) + '\n');
  process.exit(0);
}

ensure(process.argv.includes('--run'), 'Pass --dry-run or --run.');
ensure(Boolean(key), 'Configured HTTP-secret placeholder unavailable; no request sent.');
ensure(worstCaseTotalUsd < operatingCeilingUsd, 'Worst-case reserve is not strictly below the $4 operating ceiling after holding back $1.');
ensure(existsSync(guiBaseline), 'Missing native Kdenlive baseline.');
ensure(existsSync(projectRoot) && existsSync(timelinePath), 'Missing AIVEE baseline project/timeline.');
mkdirSync(outDir, { recursive: true, mode: 0o700 });
const eventsPath = join(outDir, 'events.jsonl');
let requestCount = 0;
let screenshotCount = 0;
let reservedUsd = priorEstimateUsd + priorMeasuredStudyCostUsd + priorFailedRequestReserveUsd + unknownUsageReserveUsd;
let estimatedBilledUsd = 0;
let taskContextBytes = 0;
let taskPriorOutputTokens = 0;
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
  { type: 'function', name: 'gui_action', description: 'Make one visible Kdenlive UI action. A fresh screenshot is attached after each action, so there is no screenshot action. Use click (x,y,button), drag (fromX,fromY,toX,toY,button), key (key), or type_text (text). Coordinates are bounded to the 1920x1080 screenshot; typed strings are at most 240 characters. No shell, DOM, or project-file operations.', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['click', 'drag', 'key', 'type_text'] }, x: { type: 'integer', minimum: 0, maximum: 1919 }, y: { type: 'integer', minimum: 0, maximum: 1079 }, button: { type: 'string', enum: ['left', 'middle', 'right'] }, fromX: { type: 'integer', minimum: 0, maximum: 1919 }, fromY: { type: 'integer', minimum: 0, maximum: 1079 }, toX: { type: 'integer', minimum: 0, maximum: 1919 }, toY: { type: 'integer', minimum: 0, maximum: 1079 }, key: { type: 'string', enum: ['Home', 'End', 'Left', 'Right', 'Up', 'Down', 'Delete', 'BackSpace', 'Return', 'Escape', 'Tab', 'space', 'Control_L+s', 'Control_L+z', 'Control_L+y', 'Control_L+a', 'Control_L+Shift_L+s', 'CTRL+A', 'CTRL+Z', 'CTRL+Y'] }, text: { type: 'string', maxLength: 240 } }, required: ['action'], additionalProperties: false } },
  { type: 'function', name: 'save_current', description: 'Save the current Kdenlive revision using the visible editor shortcut.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
  { type: 'function', name: 'render_revision', description: 'Render the current Kdenlive project through the visible Render Project dialog and return independent ffprobe metadata.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
];

const localExec = (args, timeout = 120_000) => runProc(process.execPath, [cli, ...args], {
  timeout,
  env: { ...process.env, HYPERFRAMES_CACHE_DIR: join(root, 'cache'), HYPERFRAMES_BROWSER_PATH: '/usr/bin/chromium' },
});

async function postModel(arm, taskIndex, taskText, state, priorSummary, imageBytes, toolDefs, previousResponseId = null, functionResults = []) {
  if (requestCount >= maxRequestsTotal) throw new Error('Request-count ceiling reached before request.');
  if (imageBytes && screenshotCount >= maxGuiScreenshots) throw new Error('Screenshot request ceiling reached before request.');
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
  let requestBytes = Buffer.byteLength(JSON.stringify(body));
  const inputTokensUpperBound = contextWindowTokens;
  if (!imageBytes) {
    const bound = estimateTextInputUpperBound(body, taskContextBytes, taskPriorOutputTokens);
    requestBytes = bound.requestBytes;
    ensure(bound.inputTokensUpperBound <= maxInputTokensPerRequest, 'Cumulative text context reached the local text bound; stopped before request.');
    taskContextBytes = bound.nextAccumulatedRequestBytes;
  }
  const reserve = perRequestWorstCaseUsd;
  ensure(reservedUsd + reserve < operatingCeilingUsd, 'Conservative reservation would reach the $4 operating ceiling; $1 remains held for the unknown response.');
  requestCount++;
  if (imageBytes) screenshotCount++;
  reservedUsd += reserve;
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
  let raw;
  try { raw = await response.json(); } catch {
    const failure = { arm, task: taskIndex + 1, requestIndex: requestCount, status: response.status, failed: true, reason: 'invalid-json', requestBytes, screenshot, usage: null, rateCostUsd: null };
    apiRecords.push(failure); recordEvent({ type: 'api-failure', ...failure }); saveResults();
    throw new Error('Stopped on invalid JSON response; response body suppressed.');
  }
  const persisted = persistBeforeUsageGuard({
    raw, status: response.status, arm, task: taskIndex + 1, requestIndex: requestCount,
    elapsedMs: Date.now() - started, requestBytes, screenshot,
    reservedInputTokens: inputTokensUpperBound, reservedOutputTokens: maxOutputTokens, prices,
    persist: (record) => {
      apiRecords.push(record);
      if (record.rateCostUsd !== null) estimatedBilledUsd += record.rateCostUsd;
      if (record.rateCostUsd !== null && record.usageWithinReservation) reservedUsd += record.rateCostUsd - perRequestWorstCaseUsd;
      if (record.usage) taskPriorOutputTokens += record.usage.outputTokens;
      recordEvent({ type: response.ok ? 'api-response' : 'api-http-error', ...record });
      saveResults();
    },
  });
  ensure(response.ok, `Stopped on HTTP ${response.status}; parsed usage, if any, was persisted without response text.`);
  ensure(persisted.usage !== null, 'Provider usage missing or invalid; recorded as unknown and stopped without retry.');
  ensure(persisted.withinEnvelope, 'Provider usage exceeded the preflight envelope; exact usage was persisted and no retry was made.');
  const output = Array.isArray(raw.output) ? raw.output : [];
  return { raw, output };
}

function saveResults() {
  safeWrite(join(outDir, 'results.json'), JSON.stringify({
    schemaVersion: 1, runId, model, effort, endpoint, taskCount: tasks.length,
    maxRequestsTotal, contextWindowTokens, maxInputTokensPerRequest, maxOutputTokens, maxGuiScreenshots, pricesUsdPerMillionTokens: prices,
    priorStudyEstimateUsd: priorEstimateUsd, priorMeasuredStudyCostUsd, priorFailedRequestReserveUsd, unknownUsageReserveUsd, reservedWorstCaseUsd: reservedUsd, actualRateEstimateUsd: estimatedBilledUsd,
    operatingCeilingUsd, capUsd, apiRecords, actionRecords, qaRecords,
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
    const target = taskIndex === 0 ? 4 : 3;
    const qa = outputQa(out, target);
    const record = { arm: 'aivee', task: taskIndex + 1, path: out, renderElapsedMs: Date.now() - start, qa: qa.probe, qaCheck: qa.check, sourceContentQa: qa.sourceContent };
    qaRecords.push(record); saveResults();
    return { rendered: true, qa: qa.probe, qaCheck: qa.check, sourceContentQa: qa.sourceContent };
  }
  throw new Error('Unknown AIVEE tool.');
}

function runGuiTool(name, args, taskIndex) {
  const env = { ...process.env, DISPLAY: ':98', XAUTHORITY: `${stage}/xauth`, LD_LIBRARY_PATH: `${stage}/root/usr/lib/x86_64-linux-gnu` };
  if (name === 'gui_action') {
    const action = args.action;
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
      const allowed = new Set(['Home', 'End', 'Left', 'Right', 'Up', 'Down', 'Delete', 'BackSpace', 'Return', 'Escape', 'Tab', 'space', 'Control_L+s', 'Control_L+z', 'Control_L+y', 'Control_L+a', 'Control_L+Shift_L+s', 'CTRL+A', 'CTRL+Z', 'CTRL+Y']);
      ensure(allowed.has(args.key), 'Key is outside allowlist.'); xdo(['key', aliases[args.key] ?? args.key]);
    } else if (action === 'type_text') {
      ensure(typeof args.text === 'string' && args.text.length <= 240 && !/[\r\n\0]/.test(args.text), 'Typed text outside bounds.');
      xdo(['type', '--clearmodifiers', args.text]);
    } else throw new Error('GUI action outside allowlist.');
    return { ok: true, action };
  }
  if (name === 'save_current') { xdo(['key', 'Control_L+s']); waitBlocking(900); return { saved: true }; }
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
    const target = taskIndex === 0 ? 4 : 3;
    const qa = outputQa(out, target);
    xdo(['mousemove', '981', '665', 'click', '1']);
    waitBlocking(500);
    const screenPath = join(outDir, `gui-task-${taskIndex + 1}-rendered.png`);
    const bytes = capture(screenPath);
    const record = { arm: 'kdenlive', task: taskIndex + 1, path: out, renderElapsedMs: Date.now() - start, qa: qa.probe, qaCheck: qa.check, sourceContentQa: qa.sourceContent, screenshotPath: screenPath, screenshotSha256: sha(bytes) };
    qaRecords.push(record); saveResults();
    return { rendered: true, qa: qa.probe, qaCheck: qa.check, sourceContentQa: qa.sourceContent, screenshotPath: screenPath, screenshotSha256: sha(bytes), screenshotBytes: bytes.length, _imageBytes: bytes, _imagePath: screenPath };
  }
  throw new Error('Unknown GUI tool.');
}

function normalizeGuiAction(args) {
  const button = args.button ?? 'left';
  if (args.action === 'click') return { action: 'click', x: args.x, y: args.y, button };
  if (args.action === 'drag') return { action: 'drag', fromX: args.fromX, fromY: args.fromY, toX: args.toX, toY: args.toY, button };
  if (args.action === 'key') return { action: 'key', key: args.key };
  if (args.action === 'type_text') return { action: 'type_text', text: args.text };
  throw new Error('GUI action outside allowlist.');
}
function waitBlocking(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) { /* bounded local UI wait */ }
}

async function runArm(arm, selectedTaskIndexes = [0, 1]) {
  const guiDefs = toolsGui;
  for (const taskIndex of selectedTaskIndexes) {
    taskContextBytes = 0;
    taskPriorOutputTokens = 0;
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
        if ((!lastQa || !lastQa.qaCheck.passed) && turn < 19) {
          const actual = lastQa ? `${lastQa.qa.durationSeconds.toFixed(3)} s; QA flags: ${lastQa.qaCheck.errors.join(', ') || 'none'}` : 'no render has been QA checked';
          priorToolResult = `Independent FFprobe QA: ${actual}. Required target: ${target}.000 s, ${target * 30} video frames, 1080x1920 at 30 fps, and 48 kHz source audio. Continue with visible/local editor tools, save, and render again. Do not report completion until the independent check passes.`;
          functionResults = [];
          continue;
        }
        ensure(lastQa?.qaCheck.passed, 'No independently passing render exists; stopped before accepting model completion.');
        finalText = textOutput; break;
      }
      ensure(calls.length <= (arm === 'kdenlive' ? 1 : 3), 'Too many simultaneous tool calls; stopped before executing any in batch.');
      const results = [];
      functionResults = [];
      for (const call of calls) {
        let args;
        try { args = JSON.parse(call.arguments || '{}'); } catch { throw new Error('Invalid tool arguments from model.'); }
        if (arm === 'kdenlive' && call.name === 'gui_action') args = normalizeGuiAction(args);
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
  return qaRecords.map((item) => ({ arm: item.arm, task: item.task, renderElapsedMs: item.renderElapsedMs, path: item.path, durationSeconds: item.qa.durationSeconds, qaPassed: item.qaCheck.passed, qaErrors: item.qaCheck.errors, sourceContentQa: item.sourceContentQa, streams: item.qa.streams.map((s) => ({ codec_type: s.codec_type, codec_name: s.codec_name, width: s.width, height: s.height, r_frame_rate: s.r_frame_rate, nb_read_frames: s.nb_read_frames, sample_rate: s.sample_rate, start_time: s.start_time, duration: s.duration })) }));
}

  safeWrite(join(outDir, 'study.json'), JSON.stringify({ schemaVersion: 1, runId, model, reasoningEffort: effort, tasks: [tasks[0]], system, pricesUsdPerMillionTokens: prices, priorStudyEstimateUsd: priorEstimateUsd, priorMeasuredStudyCostUsd, priorFailedRequestReserveUsd, unknownUsageReserveUsd, capUsd, operatingCeilingUsd, maxRequestsTotal, contextWindowTokens, maxInputTokensPerRequest, maxOutputTokens, maxGuiScreenshots, screenshotDetail: 'high', fixtureSource: sourcePath, fixtureSourceSha256: sourceHash, baseline: { aiveeDurationSeconds: baselineDuration, kdenliveRenderedDurationSeconds: kdenliveProbe.durationSeconds, kdenliveProject: guiBaseline } }, null, 2) + '\n');

function restoreAiveeBaseline() {
  copyFileSync(join(root, 'aivee', 'video-projects', 'baseline', 'timeline.json'), join(outDir, 'aivee-before.json'));
  safeWrite(timelinePath, originalTimeline);
}

try {
  const guiRevisionOnly = process.argv.includes('--gui-revision-only');
  const guiTask1Only = process.argv.includes('--gui-task1-only');
  if (!guiRevisionOnly && !guiTask1Only) {
    restoreAiveeBaseline();
    await runArm('aivee', [0]);
    // The visible Kdenlive project is the frozen baseline from which the GUI arm starts.
    await runArm('kdenlive', [0]);
  } else {
    // Resume only after an independently rendered 4-second GUI result.
    await runArm('kdenlive', guiRevisionOnly ? [1] : [0]);
  }
  safeWrite(join(outDir, 'summary.json'), JSON.stringify({ status: 'completed', requestCount, screenshotCount, priorUnreconciledEstimateUsd: priorEstimateUsd, priorMeasuredStudyCostUsd, priorFailedRequestReserveUsd, unknownPriorUsageReserveUsd: unknownUsageReserveUsd, knownPlusUnresolvedUpperBoundUsd: reservedUsd, newlyMeasuredRateCostUsd: estimatedBilledUsd, knownPlusNewEstimateUsd: priorEstimateUsd + priorMeasuredStudyCostUsd + estimatedBilledUsd, tasks: 1, qa: taskResultSummary() }, null, 2) + '\n');
  process.stdout.write(`Study complete. Artifacts: ${outDir}\n`);
} catch (error) {
  safeWrite(join(outDir, 'summary.json'), JSON.stringify({ status: 'stopped', requestCount, screenshotCount, priorUnreconciledEstimateUsd: priorEstimateUsd, priorMeasuredStudyCostUsd, priorFailedRequestReserveUsd, unknownPriorUsageReserveUsd: unknownUsageReserveUsd, knownPlusUnresolvedUpperBoundUsd: reservedUsd, newlyMeasuredRateCostUsd: estimatedBilledUsd, knownPlusNewEstimateUsd: priorEstimateUsd + priorMeasuredStudyCostUsd + estimatedBilledUsd, error: String(error.message).slice(0, 200), qa: taskResultSummary() }, null, 2) + '\n');
  process.stderr.write(`Study stopped after ${requestCount} requests; artifact directory: ${outDir}; reason: ${String(error.message).slice(0, 200)}\n`);
  process.exitCode = 1;
}