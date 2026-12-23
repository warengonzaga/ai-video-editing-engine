import assert from 'node:assert/strict';
import test from 'node:test';
import { localGuiOrigin, redactScreenshotOutput, responseLog } from '../src/benchmark/logging.mjs';

test('accepts only local GUI adapter origins', () => {
  assert.equal(localGuiOrigin('http://127.0.0.1:4317'), 'http://127.0.0.1:4317');
  assert.equal(localGuiOrigin('http://localhost:4317/'), 'http://localhost:4317');
  assert.equal(localGuiOrigin('http://[::1]:4317'), 'http://[::1]:4317');
  assert.throws(() => localGuiOrigin('https://example.com'), /local HTTP origin/);
  assert.throws(() => localGuiOrigin('http://user:pass@127.0.0.1:4317'), /without credentials/);
  assert.throws(() => localGuiOrigin('http://127.0.0.1:4317/remote'), /without credentials or a path/);
});

test('model response event contains allowlisted metadata, not text or reasoning', () => {
  const log = responseLog(
    {
      model: 'test-model',
      output: [
        { type: 'reasoning', encrypted_content: 'private reasoning' },
        { type: 'message', content: [{ type: 'output_text', text: 'private response' }] },
        { type: 'function_call', name: 'gui_action', arguments: '{"action":"click"}' },
      ],
    },
    200,
    12,
    { inputTokens: 30, cachedInputTokens: 10, outputTokens: 5 },
  );
  assert.deepEqual(log, {
    type: 'model-response',
    status: 200,
    model: 'test-model',
    elapsedMs: 12,
    usage: { inputTokens: 30, cachedInputTokens: 10, outputTokens: 5 },
    usageUnknown: false,
    functionCallNames: ['gui_action'],
    textOutputPresent: true,
  });
  assert.equal(JSON.stringify(log).includes('private'), false);
  assert.equal(JSON.stringify(log).includes('encrypted_content'), false);
});

test('screenshot event records digest and size without the image payload', () => {
  const image = `data:image/png;base64,${Buffer.from('fake screenshot bytes').toString('base64')}`;
  const result = redactScreenshotOutput({ ok: true, value: { screenshot: image, state: 'ready' } });
  assert.deepEqual(result.screenshot, {
    omitted: true,
    bytes: 21,
    sha256: 'b4a541ec9bec1873d302d095c23af185605307e40ce11ee39a3f36282f371b74',
  });
  assert.equal(result.output.value.screenshot, '[image omitted]');
  assert.equal(JSON.stringify(result.output).includes(image), false);
});
