export const FRAME_PROOF_BROWSER_ENV = Object.freeze(['HYPERFRAMES_BROWSER_PATH', 'PRODUCER_HEADLESS_SHELL_PATH']);

export const FRAME_PROOF_LIMITS = Object.freeze({
  maxFramesPerRevision: 300,
  maxCapturePixelsPerRevision: 250_000_000,
  maxSelectedFrames: 16,
  maxReplayRequestsPerRevision: 24,
  timeoutSeconds: 300,
});
