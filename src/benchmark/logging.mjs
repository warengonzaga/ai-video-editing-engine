import { createHash } from 'node:crypto';

export function localGuiOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('GUI adapter must be a local HTTP origin.');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('GUI adapter must be a local HTTP origin without credentials or a path.');
  }
  return url.origin;
}

export function responseLog(raw, status, elapsedMs, usage) {
  const output = Array.isArray(raw?.output) ? raw.output : [];
  return {
    type: 'model-response',
    status,
    model: typeof raw?.model === 'string' ? raw.model : null,
    elapsedMs,
    usage: usage
      ? {
          inputTokens: usage.inputTokens,
          cachedInputTokens: usage.cachedInputTokens,
          outputTokens: usage.outputTokens,
        }
      : null,
    usageUnknown: !usage,
    functionCallNames: output
      .filter((item) => item?.type === 'function_call')
      .map((item) => (typeof item.name === 'string' ? item.name : null)),
    textOutputPresent: output.some((item) => item?.type === 'message'),
  };
}

export function redactScreenshotOutput(output) {
  const image = output?.value?.screenshot ?? output?.screenshot;
  if (typeof image !== 'string') return { output, screenshot: null };

  let screenshot = { omitted: true };
  const match = image.match(/^data:image\/[^;,]+;base64,([A-Za-z0-9+/]+=*)$/);
  if (match) {
    const bytes = Buffer.from(match[1], 'base64');
    screenshot = {
      omitted: true,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  }

  return {
    output: {
      ...output,
      ...(output.value && typeof output.value === 'object'
        ? {
            value: {
              ...output.value,
              ...(typeof output.value.screenshot === 'string' ? { screenshot: '[image omitted]' } : {}),
            },
          }
        : {}),
      ...(typeof output.screenshot === 'string' ? { screenshot: '[image omitted]' } : {}),
    },
    screenshot,
  };
}
