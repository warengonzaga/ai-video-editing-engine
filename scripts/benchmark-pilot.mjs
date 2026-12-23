#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { localGuiOrigin, redactScreenshotOutput, responseLog } from '../src/benchmark/logging.mjs';
import { estimateUsageUsd, readUsage, reserveRequestUsd } from '../src/benchmark/usage.mjs';

const root = process.cwd();
const bench = join(root, 'benchmarks/token-efficiency');
const config = JSON.parse(readFileSync(join(bench, 'pilot.json'), 'utf8'));
const prompts = JSON.parse(readFileSync(join(bench, config.promptsFile), 'utf8'));
const fixture = JSON.parse(readFileSync(join(bench, config.fixtureFile), 'utf8'));
const aiveeBin = process.env.AIVEE_050_BIN;
const apiKey = process.env.BENCHMARK_OPENAI_API_KEY ?? process.env.OPENAI_API_KEY;
const packageMetadataPath = process.env.AIVEE_050_PACKAGE_JSON;
const guiFlagIndex = process.argv.indexOf('--gui-adapter');
const requestedGuiOrigin = guiFlagIndex < 0 ? null : process.argv[guiFlagIndex + 1];

if (
  !process.argv.includes('--pilot') ||
  !apiKey ||
  !aiveeBin ||
  !packageMetadataPath ||
  !requestedGuiOrigin ||
  requestedGuiOrigin.startsWith('--')
) {
  throw new Error(
    'Pilot requires --pilot, BENCHMARK_OPENAI_API_KEY or OPENAI_API_KEY, AIVEE_050_BIN, AIVEE_050_PACKAGE_JSON, and --gui-adapter <origin>.',
  );
}
const guiOrigin = localGuiOrigin(requestedGuiOrigin);
const installedAivee = JSON.parse(readFileSync(packageMetadataPath, 'utf8'));
if (installedAivee.name !== 'aivee' || installedAivee.version !== config.publishedAiveeVersion) {
  throw new Error(
    `Expected published aivee@${config.publishedAiveeVersion}; found ${installedAivee.name}@${installedAivee.version}.`,
  );
}
if (config.maxSpendUsd > 2 || config.maxRequestsPerArm * reserveRequestUsd(config) * 2 >= config.maxSpendUsd) {
  throw new Error('Configured worst-case reservation does not fit strictly below the USD 2 cap.');
}
if (!existsSync(join(bench, 'baseline.kdenlive'))) {
  throw new Error('Missing frozen native baseline.kdenlive; refusing an unmatched GUI run.');
}

const runId = `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`;
const outDir = join(bench, 'runs', runId);
mkdirSync(outDir, { recursive: true });
const eventsPath = join(outDir, 'events.jsonl');
const sanitizeLocalPaths = (value) => {
  if (typeof value === 'string') return value.replaceAll(outDir, '<run-dir>').replaceAll(root, '<workspace>');
  if (Array.isArray(value)) return value.map(sanitizeLocalPaths);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitizeLocalPaths(item)]));
  return value;
};
const event = (value) =>
  writeFileSync(eventsPath, `${JSON.stringify({ at: new Date().toISOString(), ...value })}\n`, {
    flag: 'a',
    mode: 0o600,
  });
const system =
  'You are a careful video editor. Use only supplied project state and the user request. Inspect before editing, make the smallest targeted change, validate it, and preserve unrelated state. For GUI, use visible UI actions only. Report completion only after verification.';
const toolsFor = (arm) =>
  arm === 'aivee'
    ? [
        {
          type: 'function',
          name: 'inspect_timeline',
          description: 'Read current timeline JSON state.',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
        {
          type: 'function',
          name: 'edit_timeline',
          description: 'Apply one AIVEE v0.5.0 timeline operation.',
          parameters: {
            type: 'object',
            properties: { operation: { type: 'object' } },
            required: ['operation'],
            additionalProperties: false,
          },
        },
        {
          type: 'function',
          name: 'validate_timeline',
          description: 'Validate the current timeline using the published AIVEE CLI.',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      ]
    : [
        {
          type: 'function',
          name: 'gui_action',
          description:
            'Perform one visible Kdenlive interaction and return its real result and screenshot if available.',
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['inspect', 'screenshot', 'click', 'type', 'key', 'scroll', 'render'] },
              args: { type: 'object' },
            },
            required: ['action'],
            additionalProperties: false,
          },
        },
        {
          type: 'function',
          name: 'gui_state',
          description: 'Return normalized current state observed in the real GUI.',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      ];
const post = async (path, body) => {
  const started = performance.now();
  let response;
  try {
    response = await fetch(`${guiOrigin}${path}`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    event({
      type: 'gui-adapter-failure',
      path,
      reason: 'network-or-redirect-error',
      elapsedMs: performance.now() - started,
    });
    throw new Error('GUI adapter request failed; details omitted.');
  }
  if (!response.ok) {
    event({
      type: 'gui-adapter-failure',
      path,
      status: response.status,
      reason: 'http-error',
      elapsedMs: performance.now() - started,
    });
    throw new Error(`GUI adapter HTTP ${response.status}; response body omitted.`);
  }
  try {
    return { value: await response.json(), elapsedMs: performance.now() - started };
  } catch {
    event({
      type: 'gui-adapter-failure',
      path,
      status: response.status,
      reason: 'invalid-json',
      elapsedMs: performance.now() - started,
    });
    throw new Error('GUI adapter returned invalid JSON; body omitted.');
  }
};
const callAivee = (args) => {
  const r = spawnSync(aiveeBin, args, { cwd: root, encoding: 'utf8', timeout: 30_000, maxBuffer: 1_000_000 });
  if (r.error || r.status !== 0) throw new Error(`AIVEE CLI failed (${r.status ?? r.error?.message}): ${r.stderr}`);
  return { stdout: r.stdout, stderr: r.stderr };
};
const budget = { reservedUsd: 0, rateEstimateUsd: 0, requests: 0 };
const api = async (input, tools) => {
  if (++budget.requests > config.maxRequestsPerArm * 2) throw new Error('Total request count exceeded hard ceiling.');
  const reserve = reserveRequestUsd(config);
  if (budget.reservedUsd + reserve > config.maxSpendUsd)
    throw new Error('Worst-case budget reservation would exceed USD 2; stopped before request.');
  budget.reservedUsd += reserve;
  const started = performance.now();
  let response;
  try {
    response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      redirect: 'error',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: config.model,
        reasoning: { effort: config.reasoningEffort },
        max_output_tokens: config.maxOutputTokens,
        input,
        tools,
      }),
    });
  } catch {
    event({
      type: 'model-request-failure',
      reason: 'network-or-redirect-error',
      reservationUsd: reserve,
      elapsedMs: performance.now() - started,
    });
    throw new Error('Responses API request failed; details omitted and reservation retained.');
  }
  let raw;
  try {
    raw = await response.json();
  } catch {
    event({
      type: 'model-response',
      status: response.status,
      elapsedMs: performance.now() - started,
      usage: null,
      usageUnknown: true,
    });
    throw new Error(`Responses API HTTP ${response.status}; invalid JSON body omitted.`);
  }
  let usage = null;
  try {
    usage = readUsage(raw);
  } catch {
    event(responseLog(raw, response.status, performance.now() - started, null));
    throw new Error(`Responses API HTTP ${response.status}; provider usage unavailable and body omitted.`);
  }
  event(responseLog(raw, response.status, performance.now() - started, usage));
  budget.rateEstimateUsd += estimateUsageUsd(usage, config);
  if (!response.ok) {
    const requestId = response.headers.get('x-request-id');
    throw new Error(
      `Responses API HTTP ${response.status}; request_id=${requestId ?? 'unavailable'}; response body omitted.`,
    );
  }
  if (usage.inputTokens > config.maxInputTokensPerRequest || usage.outputTokens > config.maxOutputTokens)
    throw new Error('Provider usage exceeded reserved request envelope.');
  return raw;
};

const session = await post('/v1/session', {
  action: 'start',
  baseline: resolve(bench, 'baseline.kdenlive'),
  width: 1080,
  height: 1920,
  fps: 30,
});
if (!session.value.sessionId || session.value.editor !== 'Kdenlive')
  throw new Error('Real Kdenlive GUI adapter did not confirm a live session.');
event({ type: 'gui-session', editor: session.value.editor });
const arms = ['aivee', 'gui'];
// Record the random ordering seed; no output from one arm is shared with the other.
const order = Number.parseInt(runId.replace(/\D/g, '').slice(-1), 10) % 2 ? arms : arms.toReversed();
const results = [];
try {
  for (const arm of order) {
    const state = structuredClone(fixture);
    let timelinePath = join(outDir, `${arm}-timeline.json`);
    writeFileSync(timelinePath, JSON.stringify(state, null, 2));
    callAivee(['timeline', 'validate', timelinePath]);
    const armStart = performance.now();
    const input = [
      { role: 'system', content: `${system}\nArm: ${arm}. Same task manifest and model parameters as the other arm.` },
    ];
    let calls = 0;
    for (const item of prompts) {
      input.push({ role: 'user', content: item.prompt });
      let done = false;
      while (!done) {
        if (++calls > config.maxRequestsPerArm) throw new Error(`${arm} exceeded request limit.`);
        const response = await api(input, toolsFor(arm));
        input.push(...(response.output ?? []));
        const toolCalls = (response.output ?? []).filter((x) => x.type === 'function_call');
        if (!toolCalls.length) {
          done = true;
          break;
        }
        for (const call of toolCalls) {
          const args = JSON.parse(call.arguments || '{}');
          let output;
          if (arm === 'aivee') {
            if (call.name === 'inspect_timeline')
              output = {
                inspection: callAivee(['timeline', 'inspect', timelinePath]),
                timeline: JSON.parse(readFileSync(timelinePath, 'utf8')),
              };
            else if (call.name === 'validate_timeline') output = callAivee(['timeline', 'validate', timelinePath]);
            else if (call.name === 'edit_timeline') {
              const operationPath = join(outDir, `${arm}-operation-${calls}.json`);
              const nextPath = join(outDir, `${arm}-timeline-${calls}.json`);
              writeFileSync(operationPath, JSON.stringify(args.operation));
              callAivee(['timeline', 'edit', timelinePath, operationPath, nextPath]);
              timelinePath = nextPath;
              output = { timeline: JSON.parse(readFileSync(timelinePath, 'utf8')) };
            } else throw new Error(`Unknown AIVEE tool: ${call.name}`);
          } else if (call.name === 'gui_state')
            output = await post('/v1/session', { action: 'state', sessionId: session.value.sessionId });
          else if (call.name === 'gui_action')
            output = await post('/v1/action', { sessionId: session.value.sessionId, ...args });
          else throw new Error(`Unknown GUI tool: ${call.name}`);
          const screenshot = output?.value?.screenshot ?? output?.screenshot;
          const safeOutput = redactScreenshotOutput(output);
          event({
            type: 'tool',
            arm,
            task: item.id,
            name: call.name,
            args: sanitizeLocalPaths(args),
            output: sanitizeLocalPaths(safeOutput.output),
            screenshot: safeOutput.screenshot,
          });
          input.push({
            type: 'function_call_output',
            call_id: call.call_id,
            output: JSON.stringify(safeOutput.output),
          });
          if (typeof screenshot === 'string' && screenshot.startsWith('data:image/')) {
            input.push({
              role: 'user',
              content: [
                {
                  type: 'input_text',
                  text: `Real Kdenlive screenshot returned by ${call.name}; use it as visual context.`,
                },
                { type: 'input_image', image_url: screenshot, detail: 'high' },
              ],
            });
          }
        }
      }
      const qa =
        arm === 'aivee'
          ? JSON.parse(readFileSync(timelinePath, 'utf8'))
          : (await post('/v1/session', { action: 'state', sessionId: session.value.sessionId })).value.timeline;
      writeFileSync(join(outDir, `${arm}-${item.id}-qa.json`), JSON.stringify(qa, null, 2));
    }
    results.push({
      arm,
      elapsedMs: performance.now() - armStart,
      requests: calls,
      timelinePath: relative(root, timelinePath),
    });
  }
} finally {
  await post('/v1/session', { action: 'close', sessionId: session.value.sessionId }).catch(() => {});
}
const record = {
  schemaVersion: 1,
  runId,
  armOrder: order,
  model: config.model,
  reasoningEffort: config.reasoningEffort,
  maxOutputTokens: config.maxOutputTokens,
  arms: results,
  budget,
  actualProviderBillingUsd: null,
  status: 'captured-needs-independent-equivalence-review',
};
writeFileSync(join(outDir, 'run.json'), JSON.stringify(record, null, 2));
process.stdout.write(
  `Pilot artifacts saved: ${outDir}\nNo equivalence or savings claim was made. Review QA artifacts before interpreting the run.\n`,
);
