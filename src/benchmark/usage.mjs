export function readUsage(response) {
  const usage = response?.usage;
  if (!usage || !Number.isSafeInteger(usage.input_tokens) || !Number.isSafeInteger(usage.output_tokens)) {
    throw new Error('Provider response omitted integer input_tokens/output_tokens; refusing to estimate usage.');
  }
  const cached = usage.input_tokens_details?.cached_tokens;
  if (cached !== undefined && (!Number.isSafeInteger(cached) || cached < 0 || cached > usage.input_tokens)) {
    throw new Error('Provider returned invalid cached input token usage.');
  }
  return {
    inputTokens: usage.input_tokens,
    cachedInputTokens: cached ?? null,
    outputTokens: usage.output_tokens,
    raw: usage,
  };
}

export function reserveRequestUsd(config) {
  const rates = config.ratesUsdPerMillionTokens;
  return (config.maxInputTokensPerRequest * rates.input + config.maxOutputTokens * rates.output) / 1_000_000;
}

export function estimateUsageUsd(usage, config) {
  const cached = usage.cachedInputTokens ?? 0;
  const uncached = usage.inputTokens - cached;
  const rates = config.ratesUsdPerMillionTokens;
  return (uncached * rates.input + cached * rates.cachedInput + usage.outputTokens * rates.output) / 1_000_000;
}
