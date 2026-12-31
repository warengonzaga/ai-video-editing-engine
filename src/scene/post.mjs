/** @typedef {{ schemaVersion: 1, depthOfField?: { focusDistance: 'camera' | number, aperture: number, maxRadiusPx: number }, contactShading?: { intensity: number, radiusPx: number, maxDistance: number }, bloom?: { threshold: number, intensity: number, radiusPx: number }, shafts?: { sourceWorld: [number, number, number], color: string, intensity: number, length: number } }} ScenePostSettings */

const ROOT_KEYS = new Set(['schemaVersion', 'depthOfField', 'contactShading', 'bloom', 'shafts']);

function record(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}

function strictObject(value, fields, label) {
  if (!record(value)) throw new TypeError(`${label} must be an object.`);
  for (const field of Object.keys(value))
    if (!fields.has(field)) throw new TypeError(`${label} has unknown field ${JSON.stringify(field)}.`);
}

function bounded(value, min, max, label) {
  if (!Number.isFinite(value) || value < min || value > max)
    throw new TypeError(`${label} must be finite and between ${min} and ${max}.`);
}

/** Validate and normalize the occurrence-local post-processing settings. */
export function validateScenePost(post, label = 'scene3d.post') {
  strictObject(post, ROOT_KEYS, label);
  if (post.schemaVersion !== 1) throw new TypeError(`${label}.schemaVersion must be 1.`);
  const normalized = { schemaVersion: 1 };
  if (post.depthOfField !== undefined) {
    const effect = post.depthOfField;
    strictObject(effect, new Set(['focusDistance', 'aperture', 'maxRadiusPx']), `${label}.depthOfField`);
    if (effect.focusDistance !== 'camera' && (!Number.isFinite(effect.focusDistance) || effect.focusDistance <= 0))
      throw new TypeError(`${label}.depthOfField.focusDistance must be "camera" or a positive distance.`);
    bounded(effect.aperture, 0, 1, `${label}.depthOfField.aperture`);
    bounded(effect.maxRadiusPx, 0, 12, `${label}.depthOfField.maxRadiusPx`);
    normalized.depthOfField = { ...effect };
  }
  if (post.contactShading !== undefined) {
    const effect = post.contactShading;
    strictObject(effect, new Set(['intensity', 'radiusPx', 'maxDistance']), `${label}.contactShading`);
    bounded(effect.intensity, 0, 0.6, `${label}.contactShading.intensity`);
    bounded(effect.radiusPx, 1, 12, `${label}.contactShading.radiusPx`);
    bounded(effect.maxDistance, Number.MIN_VALUE, 10, `${label}.contactShading.maxDistance`);
    normalized.contactShading = { ...effect };
  }
  if (post.bloom !== undefined) {
    const effect = post.bloom;
    strictObject(effect, new Set(['threshold', 'intensity', 'radiusPx']), `${label}.bloom`);
    bounded(effect.threshold, 0, 1, `${label}.bloom.threshold`);
    bounded(effect.intensity, 0, 0.5, `${label}.bloom.intensity`);
    bounded(effect.radiusPx, 1, 12, `${label}.bloom.radiusPx`);
    normalized.bloom = { ...effect };
  }
  if (post.shafts !== undefined) {
    const effect = post.shafts;
    strictObject(effect, new Set(['sourceWorld', 'color', 'intensity', 'length']), `${label}.shafts`);
    if (
      !Array.isArray(effect.sourceWorld) ||
      effect.sourceWorld.length !== 3 ||
      !Number.isFinite(effect.sourceWorld[0]) ||
      !Number.isFinite(effect.sourceWorld[1]) ||
      !Number.isFinite(effect.sourceWorld[2])
    )
      throw new TypeError(`${label}.shafts.sourceWorld must contain three finite world coordinates.`);
    if (typeof effect.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(effect.color))
      throw new TypeError(`${label}.shafts.color must be a six-digit sRGB hex color.`);
    bounded(effect.intensity, 0, 0.3, `${label}.shafts.intensity`);
    bounded(effect.length, 0, 1, `${label}.shafts.length`);
    normalized.shafts = { ...effect, sourceWorld: [...effect.sourceWorld] };
  }
  return normalized;
}

/** Return whether the settings require the post-processing renderer. */
export function scenePostEnabled(settings) {
  return Boolean(
    settings &&
      (((settings.depthOfField?.aperture ?? 0) > 0 && (settings.depthOfField?.maxRadiusPx ?? 0) > 0) ||
        (settings.contactShading?.intensity ?? 0) > 0 ||
        (settings.bloom?.intensity ?? 0) > 0 ||
        ((settings.shafts?.intensity ?? 0) > 0 && (settings.shafts?.length ?? 0) > 0)),
  );
}

export const SCENE_POST_LIMITS = Object.freeze({
  depthOfFieldMaxRadiusPx: 12,
  contactShadingIntensity: 0.6,
  contactShadingMaxRadiusPx: 12,
  contactShadingMaxDistance: 10,
  bloomIntensity: 0.5,
  bloomMaxRadiusPx: 12,
  shaftsIntensity: 0.3,
  maxTargetPixels: 16_000_000,
});
