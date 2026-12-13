import { validateVisualMask } from './mask.mjs';

const MAX_REGION_EFFECTS = 16;

export function validateRegionEffects(track, clip, asset) {
  if (clip.regionEffects === undefined) return;
  if (track.kind !== 'video') throw new TypeError(`Clip ${clip.id} regionEffects are supported only on video tracks.`);
  if (asset?.type === 'image') throw new TypeError(`Clip ${clip.id} regionEffects require a video asset.`);
  if (
    !Array.isArray(clip.regionEffects) ||
    clip.regionEffects.length === 0 ||
    clip.regionEffects.length > MAX_REGION_EFFECTS
  )
    throw new TypeError(`Clip ${clip.id} regionEffects must contain 1 to ${MAX_REGION_EFFECTS} effects.`);

  for (const [index, effect] of clip.regionEffects.entries()) {
    const label = `Clip ${clip.id} region effect ${index + 1}`;
    if (!effect || typeof effect !== 'object' || Array.isArray(effect))
      throw new TypeError(`${label} must be an object.`);
    const fields =
      effect.type === 'blur'
        ? ['type', 'mask', 'blurPixels']
        : effect.type === 'pixelate'
          ? ['type', 'mask', 'blockSizePixels']
          : undefined;
    if (!fields) throw new TypeError(`${label} type must be blur or pixelate.`);
    if (Object.keys(effect).some((field) => !fields.includes(field)))
      throw new TypeError(`${label} contains unsupported fields for ${effect.type}.`);
    validateVisualMask(effect.mask, `${label} mask`);
    if (
      effect.type === 'blur' &&
      (!Number.isFinite(effect.blurPixels) || effect.blurPixels <= 0 || effect.blurPixels > 100)
    ) {
      throw new TypeError(`${label} blurPixels must be greater than 0 and no more than 100.`);
    }
    if (
      effect.type === 'pixelate' &&
      (!Number.isSafeInteger(effect.blockSizePixels) || effect.blockSizePixels < 2 || effect.blockSizePixels > 128)
    ) {
      throw new TypeError(`${label} blockSizePixels must be an integer from 2 to 128.`);
    }
  }
  return clip.regionEffects;
}
