export const CANVAS_LAYOUT_STATIC_RULES = Object.freeze(['grid', 'align', 'distribution']);
export const CANVAS_LAYOUT_PREFLIGHT_RULES = Object.freeze(['bounds', 'overlap', 'spacing', 'short-lived', 'motion']);

export const CANVAS_LAYOUT_LIMITS = Object.freeze({
  maxProjectFramesPerConstraint: 18_000,
  maxPreflightClipFrameSamples: 18_000,
  minShortLivedThresholdFrames: 2,
  maxShortLivedThresholdFrames: 120,
});
