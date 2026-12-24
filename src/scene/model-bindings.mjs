import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { modelError, readProjectModel, validateModelRecord } from './glb.mjs';

const MAX_BINDINGS = 16;
const MAX_CAPTURE_MODEL_BYTES = 128 * 1024 * 1024;
const MAX_CAPTURE_DECODED_BYTES = 256 * 1024 * 1024;
const identifier = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const bindingName = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

function record(value) {
  return value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

export function validateSceneModels({ assets, animations }, label) {
  if (assets !== undefined) {
    if (!record(assets) || Object.keys(assets).length > MAX_BINDINGS)
      throw new TypeError(`${label} scene3d assets must contain at most ${MAX_BINDINGS} bindings.`);
    for (const [name, binding] of Object.entries(assets)) {
      if (
        !bindingName.test(name) ||
        !record(binding) ||
        Object.keys(binding).length !== 1 ||
        typeof binding.assetId !== 'string' ||
        !/^[a-z][a-z0-9-]*$/.test(binding.assetId)
      )
        throw new TypeError(`${label} has an invalid model binding ${JSON.stringify(name)}.`);
    }
  }
  if (animations === undefined) return;
  if (!Array.isArray(animations) || animations.length > MAX_BINDINGS)
    throw new TypeError(`${label} scene3d animations must contain at most ${MAX_BINDINGS} bindings.`);
  const ids = new Set();
  const targets = new Set();
  for (const item of animations) {
    if (
      !record(item) ||
      Object.keys(item).some(
        (key) => !['id', 'target', 'clip', 'startSeconds', 'sourceOffsetSeconds', 'rate', 'loop'].includes(key),
      ) ||
      typeof item.id !== 'string' ||
      item.id.length > 80 ||
      !identifier.test(item.id) ||
      ids.has(item.id) ||
      typeof item.target !== 'string' ||
      !assets ||
      !Object.hasOwn(assets, item.target) ||
      targets.has(item.target) ||
      typeof item.clip !== 'string' ||
      !item.clip.trim() ||
      item.clip.length > 128 ||
      !Number.isFinite(item.startSeconds) ||
      item.startSeconds < 0 ||
      !Number.isFinite(item.sourceOffsetSeconds) ||
      item.sourceOffsetSeconds < 0 ||
      !Number.isFinite(item.rate) ||
      item.rate <= 0 ||
      !['repeat', 'hold'].includes(item.loop)
    )
      throw new TypeError(`${label} has an invalid or duplicate scene animation binding ${JSON.stringify(item?.id)}.`);
    ids.add(item.id);
    targets.add(item.target);
  }
}

export function validateModelAnimations(scene, models, label) {
  for (const animation of scene.animations ?? []) {
    const { assetId } = scene.assets[animation.target];
    const clips = models.get(assetId).animations.filter(({ name }) => name === animation.clip);
    if (clips.length !== 1)
      throw modelError(
        'MODEL_ANIMATION_NAME',
        assetId,
        `${label} binding ${animation.id} requires one embedded animation named ${JSON.stringify(animation.clip)} (found ${clips.length})`,
      );
    if (clips[0].unsupportedReason)
      throw modelError(
        'MODEL_ANIMATION_TARGET',
        assetId,
        `${label} binding ${animation.id} ${clips[0].unsupportedReason}`,
      );
    if (clips[0].durationSeconds <= 0 || animation.sourceOffsetSeconds > clips[0].durationSeconds)
      throw modelError(
        'MODEL_ANIMATION_OFFSET',
        assetId,
        `${label} binding ${animation.id} has an offset outside a positive clip duration`,
      );
  }
}

export function portableModelRecords(root, timeline, included) {
  const path = join(root, 'assets', 'manifest.json');
  const models = Array.isArray(timeline?.assets) ? timeline.assets.filter((asset) => asset?.type === 'model3d') : [];
  const extras = [];
  if (existsSync(path) && !lstatSync(path).isSymbolicLink() && !lstatSync(dirname(path)).isSymbolicLink()) {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > 16 * 1024 * 1024)
      throw new Error('Asset catalog must be a regular JSON file no larger than 16 MiB.');
    const catalog = JSON.parse(readFileSync(path, 'utf8'));
    const registered = Array.isArray(catalog?.assets) ? catalog.assets : [];
    for (const asset of registered) {
      if (asset?.type !== 'model3d') continue;
      validateModelRecord(asset);
      if (included && !included.has('assets/manifest.json'))
        throw modelError(
          'MODEL_SOURCE_NOT_INCLUDED',
          asset.id,
          'its asset catalog is missing from the portable project',
        );
      const current = models.find(({ id }) => id === asset.id);
      if (!current) extras.push(asset);
      else if (current.path !== asset.path || current.sha256 !== asset.sha256 || current.sizeBytes !== asset.sizeBytes)
        throw modelError('MODEL_INTEGRITY', asset.id, 'has conflicting timeline and catalog records');
    }
  }
  for (const asset of models) validateModelRecord(asset);
  return [...models, ...extras];
}

export function readTimelineModels(
  projectPath,
  timeline,
  includedPaths,
  { capture = false, boundOnly = capture } = {},
) {
  const models = new Map();
  const included = includedPaths === undefined ? undefined : new Set(includedPaths);
  const occurrences = timeline.tracks.flatMap((track) =>
    track.clips
      .filter(({ scene3d }) => scene3d?.assets)
      .map((clip) => ({ scene: clip.scene3d, label: `${track.id}/${clip.id}` })),
  );
  const used = new Map();
  for (const { scene } of occurrences) {
    for (const { assetId } of Object.values(scene.assets)) used.set(assetId, (used.get(assetId) ?? 0) + 1);
  }
  let captureBytes = 0;
  let decodedBytes = 0;
  for (const asset of timeline.assets) {
    if (asset.type !== 'model3d' || (boundOnly && !used.has(asset.id))) continue;
    if (capture) {
      captureBytes += asset.sizeBytes;
      if (captureBytes > MAX_CAPTURE_MODEL_BYTES)
        throw modelError('MODEL_LIMIT', asset.id, 'exceeds the 128 MiB total capture model budget');
    }
    const { bytes, ...info } = readProjectModel(projectPath, asset, included);
    if (capture) {
      decodedBytes += used.get(asset.id) * (asset.sizeBytes + info.decodedBytes);
      if (decodedBytes > MAX_CAPTURE_DECODED_BYTES)
        throw modelError('MODEL_LIMIT', asset.id, 'exceeds the 256 MiB total model instance budget');
    }
    models.set(asset.id, capture ? { ...info, bytes } : info);
  }
  for (const { scene, label } of occurrences) {
    for (const { assetId } of Object.values(scene.assets)) {
      if (!models.has(assetId))
        throw modelError('MODEL_BINDING_ASSET', assetId, `${label} requires a registered model3d asset`);
    }
    validateModelAnimations(scene, models, label);
  }
  return models;
}

export function rebaseSceneModels(assets, assetMap) {
  return Object.fromEntries(
    Object.entries(assets).map(([name, { assetId }]) => [name, { assetId: assetMap.get(assetId).id }]),
  );
}
