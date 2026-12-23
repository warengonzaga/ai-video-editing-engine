import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateUsageUsd, readUsage, reserveRequestUsd } from '../src/benchmark/usage.mjs';

const config = {
  maxInputTokensPerRequest: 40_000,
  maxOutputTokens: 1_800,
  ratesUsdPerMillionTokens: { input: 0.1, cachedInput: 0.01, output: 0.5 },
};

test('benchmark provider usage preserves usage and separates cached input', () => {
  const usage = readUsage({
    usage: { input_tokens: 1000, output_tokens: 200, input_tokens_details: { cached_tokens: 400 } },
  });
  assert.equal(usage.inputTokens, 1000);
  assert.equal(usage.cachedInputTokens, 400);
  assert.deepEqual(usage.raw, { input_tokens: 1000, output_tokens: 200, input_tokens_details: { cached_tokens: 400 } });
  assert.ok(Math.abs(estimateUsageUsd(usage, config) - 0.000164) < 1e-10);
});

test('benchmark provider usage rejects missing or invalid usage', () => {
  assert.throws(() => readUsage({}), /omitted integer/);
  assert.throws(
    () => readUsage({ usage: { input_tokens: 10, output_tokens: 1, input_tokens_details: { cached_tokens: 11 } } }),
    /invalid cached/,
  );
});

test('benchmark usage reserves configured worst case per request', () => {
  assert.ok(Math.abs(reserveRequestUsd(config) - 0.0049) < 1e-10);
});
