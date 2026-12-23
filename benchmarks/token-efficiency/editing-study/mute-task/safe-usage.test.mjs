import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateTextInputUpperBound, persistBeforeUsageGuard, readSafeUsage, reserveUpperBoundUsd } from './safe-usage.mjs';
import { evaluateRenderProbe } from './media-qa.mjs';

test('sanitizes provider usage without retaining unrelated response fields', () => {
  assert.deepEqual(readSafeUsage({ usage: { input_tokens: 900, output_tokens: 20, input_tokens_details: { cached_tokens: 400 } }, secretEcho: 'discard me' }), {
    inputTokens: 900, cachedInputTokens: 400, outputTokens: 20,
  });
  assert.equal(readSafeUsage({ usage: { input_tokens: 10, output_tokens: 1, input_tokens_details: { cached_tokens: 11 } } }), null);
  assert.equal(readSafeUsage({ usage: { input_tokens: -1, output_tokens: 1 } }), null);
});

test('persists exact usage before marking an over-reservation response', () => {
  let persisted;
  const response = { id: 'discarded', usage: { input_tokens: 50_001, output_tokens: 1, input_tokens_details: { cached_tokens: 0 } }, output: [
    { type: 'reasoning', encrypted_content: 'must never persist' },
    { type: 'function_call', name: 'gui_action', arguments: '{"action":"click"}' },
  ] };
  const result = persistBeforeUsageGuard({
    raw: response, status: 200, arm: 'gui', task: 1, requestIndex: 7, elapsedMs: 321,
    requestBytes: 9000, screenshot: { sha256: 'safe-hash', bytes: 1200 }, reservedInputTokens: 50_000, reservedOutputTokens: 1500,
    prices: { input: 0.10, cachedInput: 0.01, output: 0.50 },
    persist: (record) => { persisted = record; },
  });
  assert.equal(result.withinEnvelope, false);
  assert.deepEqual(persisted.usage, { inputTokens: 50_001, cachedInputTokens: 0, outputTokens: 1 });
  assert.equal(persisted.usageWithinReservation, false);
  assert.deepEqual(persisted.selectedFunctionCalls, [{ name: 'gui_action', arguments: '{"action":"click"}' }]);
  assert.equal(JSON.stringify(persisted).includes('encrypted_content'), false);
  assert.equal(JSON.stringify(persisted).includes('discarded'), false);
});

test('records missing usage as unknown and never fabricates zero usage', () => {
  let persisted;
  const result = persistBeforeUsageGuard({
    raw: { output: [] }, status: 200, arm: 'aivee', task: 1, requestIndex: 2, elapsedMs: 5,
    requestBytes: 100, screenshot: null, reservedInputTokens: 1000, reservedOutputTokens: 1500,
    prices: { input: 0.10, cachedInput: 0.01, output: 0.50 },
    persist: (record) => { persisted = record; },
  });
  assert.equal(result.withinEnvelope, false);
  assert.equal(persisted.usage, null);
  assert.equal(persisted.rateCostUsd, null);
});

test('persists responses that exceed the enforced output ceiling before stopping', () => {
  let persisted;
  const result = persistBeforeUsageGuard({
    raw: { usage: { input_tokens: 200, output_tokens: 1501 }, output: [] }, status: 200,
    arm: 'aivee', task: 1, requestIndex: 3, elapsedMs: 12, requestBytes: 500,
    screenshot: null, reservedInputTokens: 5000, reservedOutputTokens: 1500,
    prices: { input: 0.10, cachedInput: 0.01, output: 0.50 },
    persist: (record) => { persisted = record; },
  });
  assert.equal(result.withinEnvelope, false);
  assert.equal(persisted.usage.outputTokens, 1501);
  assert.equal(persisted.usageWithinReservation, false);
});

test('uses a conservative text byte bound and fails closed on image inputs', () => {
  const body = { model: 'test', input: [{ role: 'user', content: 'Taglish text ✓' }], tools: [] };
  const estimate = estimateTextInputUpperBound(body);
  assert.ok(estimate.inputTokensUpperBound >= estimate.requestBytes + 4096);
  assert.equal(estimateTextInputUpperBound(body, 100, 150).inputTokensUpperBound, estimate.requestBytes + 4346);
  assert.throws(() => estimateTextInputUpperBound({ input: [{ content: [{ type: 'input_image', image_url: 'data:image/png;base64,abc' }] }] }), /No validated model-specific media-token upper bound/);
  assert.throws(() => estimateTextInputUpperBound({ input: [{ content: [{ type: 'input_audio', audio: 'abc' }] }] }), /No validated model-specific media-token upper bound/);
});

test('reserves uncached input and enforced maximum output at configured rates', () => {
  assert.equal(reserveUpperBoundUsd(10_000, 1_500, { input: 0.10, output: 0.50 }), 0.00175);
});

test('reserves the entire published Luna context plus max output at long-context rates', () => {
  const prices = { input: 0.10, cachedInput: 0.01, output: 0.50, longContextThresholdTokens: 272_000, longContextInputMultiplier: 2, longContextOutputMultiplier: 1.5 };
  const perRequest = reserveUpperBoundUsd(1_050_000, 2_048, prices);
  assert.equal(perRequest, 0.211536);
  assert.ok(1 + 0.00273145 + 0.00933534 + perRequest + 13 * perRequest < 4);
  assert.ok(1 + 0.00273145 + 0.00933534 + perRequest + 14 * perRequest >= 4);
});

test('actual usage costing applies long-context multipliers before response guard', () => {
  let persisted;
  const result = persistBeforeUsageGuard({
    raw: { usage: { input_tokens: 300_000, output_tokens: 1_000, input_tokens_details: { cached_tokens: 100_000 } } },
    status: 200, arm: 'gui', task: 1, requestIndex: 1, elapsedMs: 5, requestBytes: 2000,
    screenshot: { bytes: 1000, sha256: 'safe' }, reservedInputTokens: 1_050_000, reservedOutputTokens: 2_048,
    prices: { input: 0.10, cachedInput: 0.01, output: 0.50, longContextThresholdTokens: 272_000, longContextInputMultiplier: 2, longContextOutputMultiplier: 1.5 },
    persist: (record) => { persisted = record; },
  });
  assert.equal(result.withinEnvelope, true);
  assert.equal(persisted.rateCostUsd, 0.04275);
  assert.equal(persisted.usageWithinReservation, true);
});

test('independent render QA accepts exact 30 fps video plus 48 kHz audio', () => {
  const qa = evaluateRenderProbe({ durationSeconds: 4, streams: [
    { codec_type: 'video', width: 1080, height: 1920, r_frame_rate: '30/1', nb_read_frames: '120' },
    { codec_type: 'audio', sample_rate: '48000', duration: '4.000' },
  ] }, 4);
  assert.deepEqual(qa.errors, []);
  assert.equal(qa.passed, true);
});

test('independent render QA detects short output, missing audio and frame-count drift', () => {
  const qa = evaluateRenderProbe({ durationSeconds: 3.37, streams: [
    { codec_type: 'video', width: 1080, height: 1920, r_frame_rate: '30/1', nb_read_frames: '101' },
  ] }, 3);
  assert.equal(qa.passed, false);
  assert.deepEqual(qa.errors, ['video-frame-count', 'missing-audio', 'container-duration']);
});