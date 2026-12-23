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
