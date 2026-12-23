const MAX_JSON_OVERHEAD_TOKENS = 4096;

export function readSafeUsage(raw) {
  const usage = raw?.usage;
  if (!usage || !Number.isSafeInteger(usage.input_tokens) || !Number.isSafeInteger(usage.output_tokens)) return null;
  const cached = usage.input_tokens_details?.cached_tokens ?? 0;
  if (!Number.isSafeInteger(cached) || usage.input_tokens < 0 || usage.output_tokens < 0 || cached < 0 || cached > usage.input_tokens) return null;
  return { inputTokens: usage.input_tokens, cachedInputTokens: cached, outputTokens: usage.output_tokens };
}

export function estimateTextInputUpperBound(body, accumulatedRequestBytes = 0, priorOutputTokens = 0) {
  const stack = [body?.input];
  while (stack.length) {
    const value = stack.pop();
    if (Array.isArray(value)) {
      for (const item of value) stack.push(item);
    } else if (value && typeof value === 'object') {
      if (value.type === 'input_image' || value.type === 'input_audio' || value.type === 'audio' || value.type === 'image') {
        throw new Error('No validated model-specific media-token upper bound; request stopped before network access.');
      }
      for (const item of Object.values(value)) stack.push(item);
    }
  }
  const requestBytes = Buffer.byteLength(JSON.stringify(body));
  return {
    requestBytes,
    inputTokensUpperBound: accumulatedRequestBytes + requestBytes + priorOutputTokens + MAX_JSON_OVERHEAD_TOKENS,
    nextAccumulatedRequestBytes: accumulatedRequestBytes + requestBytes,
  };
}

export function reserveUpperBoundUsd(inputTokens, maxOutputTokens, prices) {
  const long = inputTokens > (prices.longContextThresholdTokens ?? Number.POSITIVE_INFINITY);
  const inputMultiplier = long ? (prices.longContextInputMultiplier ?? 1) : 1;
  const outputMultiplier = long ? (prices.longContextOutputMultiplier ?? 1) : 1;
  return (inputTokens * prices.input * inputMultiplier + maxOutputTokens * prices.output * outputMultiplier) / 1_000_000;
}

export function sanitizeResponseRecord({ raw, status, arm, task, requestIndex, elapsedMs, requestBytes, screenshot, reservedInputTokens, reservedOutputTokens, prices }) {
  const usage = readSafeUsage(raw);
  const long = usage ? usage.inputTokens > (prices.longContextThresholdTokens ?? Number.POSITIVE_INFINITY) : false;
  const inputMultiplier = long ? (prices.longContextInputMultiplier ?? 1) : 1;
  const outputMultiplier = long ? (prices.longContextOutputMultiplier ?? 1) : 1;
  const costUsd = usage
    ? (((usage.inputTokens - usage.cachedInputTokens) * prices.input + usage.cachedInputTokens * prices.cachedInput) * inputMultiplier + usage.outputTokens * prices.output * outputMultiplier) / 1_000_000
    : null;
  const calls = Array.isArray(raw?.output)
    ? raw.output.filter((item) => item?.type === 'function_call').map((item) => ({
      name: typeof item.name === 'string' ? item.name : null,
      arguments: typeof item.arguments === 'string' ? item.arguments : '',
    }))
    : [];
  return {
    record: {
      arm, task, requestIndex, status,
      returnedModel: typeof raw?.model === 'string' ? raw.model : null,
      elapsedMs, requestBytes, screenshot,
      usage,
      rateCostUsd: costUsd,
      reservedInputTokens,
      reservedOutputTokens,
      usageWithinReservation: Boolean(usage && usage.inputTokens <= reservedInputTokens && usage.outputTokens <= reservedOutputTokens),
      selectedFunctionCalls: calls,
    },
    usage,
  };
}

export function persistBeforeUsageGuard(options) {
  const result = sanitizeResponseRecord(options);
  options.persist(result.record);
  return { ...result, withinEnvelope: Boolean(result.usage && result.usage.inputTokens <= options.reservedInputTokens && result.usage.outputTokens <= options.reservedOutputTokens) };
}