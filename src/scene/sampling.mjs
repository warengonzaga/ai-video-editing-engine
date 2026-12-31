/** @typedef {{ schemaVersion: 1, temporalSamples: 1 | 3 | 5, shutterDegrees: number, spatialScale: 1 | 2, cutTimesSeconds?: number[] }} SceneSamplingSettings */

const KEYS = new Set(['schemaVersion', 'temporalSamples', 'shutterDegrees', 'spatialScale', 'cutTimesSeconds']);

/** Validate bounded deterministic per-occurrence scene sampling settings. */
export function validateSceneSampling(settings, label = 'scene3d.sampling') {
  if (
    !settings ||
    typeof settings !== 'object' ||
    Array.isArray(settings) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(settings))
  )
    throw new TypeError(`${label} must be an object.`);
  for (const key of Object.keys(settings))
    if (!KEYS.has(key)) throw new TypeError(`${label} has unknown field ${JSON.stringify(key)}.`);
  if (settings.schemaVersion !== 1) throw new TypeError(`${label}.schemaVersion must be 1.`);
  if (![1, 3, 5].includes(settings.temporalSamples))
    throw new TypeError(`${label}.temporalSamples must be 1, 3, or 5.`);
  if (!Number.isFinite(settings.shutterDegrees) || settings.shutterDegrees < 0 || settings.shutterDegrees > 360)
    throw new TypeError(`${label}.shutterDegrees must be finite and between 0 and 360.`);
  if ((settings.temporalSamples === 1) !== (settings.shutterDegrees === 0))
    throw new TypeError(`${label} requires zero shutter for one sample and positive shutter otherwise.`);
  if (![1, 2].includes(settings.spatialScale)) throw new TypeError(`${label}.spatialScale must be 1 or 2.`);
  if (settings.temporalSamples * settings.spatialScale ** 2 > 12)
    throw new TypeError(`${label} exceeds the 12-sample temporal/spatial budget.`);
  if (settings.cutTimesSeconds !== undefined) {
    if (!Array.isArray(settings.cutTimesSeconds) || settings.cutTimesSeconds.length > SCENE_SAMPLING_LIMITS.maxCuts)
      throw new TypeError(`${label}.cutTimesSeconds must contain at most ${SCENE_SAMPLING_LIMITS.maxCuts} cut times.`);
    let previous = -1;
    for (const time of settings.cutTimesSeconds) {
      if (!Number.isFinite(time) || time < 0 || time <= previous)
        throw new TypeError(`${label}.cutTimesSeconds must be sorted, unique, finite, and non-negative.`);
      previous = time;
    }
  }
  return {
    schemaVersion: 1,
    temporalSamples: settings.temporalSamples,
    shutterDegrees: settings.shutterDegrees,
    spatialScale: settings.spatialScale,
    ...(settings.cutTimesSeconds?.length ? { cutTimesSeconds: [...settings.cutTimesSeconds] } : {}),
  };
}

/** Return whether sampling changes the direct one-draw, one-resolution path. */
export function sceneSamplingEnabled(settings) {
  return Boolean(settings && (settings.temporalSamples > 1 || settings.spatialScale > 1));
}

/** Return deterministic, cut-bounded source times, with the exact center evaluated last. */
export function sceneSampleTimes(sourceTime, timelineStart, sourceOffset, durationSeconds, fps, settings, cuts = []) {
  if (!settings || (settings.temporalSamples <= 1 && settings.spatialScale <= 1)) return [sourceTime];
  const frameDuration = fps.denominator / fps.numerator;
  const projectTime = sourceTime - sourceOffset + timelineStart;
  const nearestFrame = Math.round(projectTime / frameDuration);
  const snappedProjectTime =
    Math.abs(projectTime - nearestFrame * frameDuration) <= 1e-6 ? nearestFrame * frameDuration : projectTime;
  const nominal = sourceOffset + snappedProjectTime - timelineStart;
  const boundaries = [
    sourceOffset,
    ...(cuts ?? []),
    ...(settings.cutTimesSeconds ?? []),
    sourceOffset + durationSeconds,
  ]
    .filter((time) => time >= sourceOffset && time <= sourceOffset + durationSeconds)
    .sort((a, b) => a - b);
  let shotStart = sourceOffset;
  let shotEnd = sourceOffset + durationSeconds;
  for (const boundary of boundaries) {
    if (boundary <= nominal + 1e-9) shotStart = Math.max(shotStart, boundary);
    else {
      shotEnd = Math.min(shotEnd, boundary);
      break;
    }
  }
  const half = Math.min((frameDuration * settings.shutterDegrees) / 720, nominal - shotStart, shotEnd - nominal);
  if (half <= 1e-12) return [nominal];
  const count = settings.temporalSamples;
  const offsets = Array.from({ length: count }, (_, index) => index);
  const center = Math.floor(count / 2);
  offsets.splice(center, 1);
  offsets.push(center);
  return offsets.map((index) => nominal + half * ((2 * index + 1) / count - 1));
}

export const SCENE_SAMPLING_LIMITS = Object.freeze({
  temporalSamples: Object.freeze([1, 3, 5]),
  spatialScale: Object.freeze([1, 2]),
  maxCuts: 64,
  maxAttachmentBytes: 256 * 1024 * 1024,
  maxPostTargetPixels: 16_000_000,
});
