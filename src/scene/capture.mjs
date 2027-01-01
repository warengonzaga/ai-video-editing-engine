import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeFrameRate } from '../media/frame-rate.mjs';
import { probeWebgl, registerScenes } from './browser.mjs';
import { createSceneControls } from './browser-controls.mjs';
import { createBrowserModels } from './browser-models.mjs';
import { createScenePost } from './browser-post.mjs';
import { createSceneProcedural } from './browser-procedural.mjs';
import { createBrowserRig } from './browser-rig.mjs';
import { createSceneSampling } from './browser-sampling.mjs';
import { sampleCameraPath } from './camera-path.mjs';
import { sampleSceneChannel } from './controls.mjs';
import { readTimelineModels } from './model-bindings.mjs';
import { scenePostEnabled } from './post.mjs';
import { resolveSceneRig } from './rig.mjs';
import { sceneSampleTimes, sceneSamplingEnabled } from './sampling.mjs';
import { readTimelineScenes, resolveSceneParameters, sceneError, threeRuntime } from './sources.mjs';

export function readTrustedScenes(root, timeline, trustedSceneDigests) {
  if (
    trustedSceneDigests !== undefined &&
    (!Array.isArray(trustedSceneDigests) ||
      trustedSceneDigests.some((digest) => typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)))
  ) {
    throw new TypeError('trustedSceneDigests must be an array of scene digests from scene inspect.');
  }
  const scenes = readTimelineScenes(root, timeline, undefined, { includeBytes: true });
  for (const { source, sourceDigest } of scenes.values()) {
    if (!trustedSceneDigests?.includes(sourceDigest))
      throw sceneError(
        'SCENE_TRUST_REQUIRED',
        `Review ${source} and supply its current sourceDigest (${sourceDigest}).`,
      );
  }
  return { scenes, models: readTimelineModels(root, timeline, undefined, { capture: true }), timeline };
}

const browserBootstrap = registerScenes.toString();
const modelBootstrap = createBrowserModels.toString();
const controlsBootstrap = createSceneControls.toString();
const rigBootstrap = createBrowserRig.toString();
const postBootstrap = createScenePost.toString();
const samplingBootstrap = createSceneSampling.toString();
const sampleTimesBootstrap = sceneSampleTimes.toString();
const proceduralBootstrap = createSceneProcedural.toString();
const samplerBootstrap = sampleSceneChannel.toString();
const cameraPathSamplerBootstrap = sampleCameraPath.toString();
const adapterSha256 = createHash('sha256')
  .update(browserBootstrap)
  .update(probeWebgl.toString())
  .update(controlsBootstrap)
  .update(rigBootstrap)
  .update(postBootstrap)
  .update(samplingBootstrap)
  .update(sampleTimesBootstrap)
  .update(proceduralBootstrap)
  .update(samplerBootstrap)
  .update(cameraPathSamplerBootstrap)
  .digest('hex');
const loaderSha256 = threeRuntime.gltfLoader.sha256;

export function sceneCaptureRevision({ scenes, models, timeline }, { includeGpu = true } = {}) {
  if (scenes.size === 0) return undefined;
  const overrides = timeline.tracks.flatMap(({ id: trackId, clips }) =>
    clips.filter(({ scene3d }) => scene3d).map(({ id, scene3d }) => [trackId, id, scene3d]),
  );
  return {
    bundle: threeRuntime.sha256,
    adapter: adapterSha256,
    overridesSha256: createHash('sha256').update(JSON.stringify(overrides)).digest('hex'),
    ...(models.size
      ? {
          modelLoader: loaderSha256,
          modelAdapter: createHash('sha256').update(modelBootstrap).digest('hex'),
          models: [...models].map(([id, { sha256 }]) => ({ id, sha256 })),
        }
      : {}),
    sources: [...scenes.values()].map(({ source, sourceDigest }) => ({ source, sourceDigest })),
    ...(includeGpu ? { gpu: process.env.PRODUCER_BROWSER_GPU_MODE ?? 'software' } : {}),
  };
}

export function readSceneReviewState(root, timeline) {
  const scenes = readTimelineScenes(root, timeline);
  if (!scenes.size) return { scenes };
  const models = readTimelineModels(root, timeline, undefined, { boundOnly: true });
  return { scenes, revision: sceneCaptureRevision({ scenes, models, timeline }, { includeGpu: false }) };
}

export function fingerprintSceneRevision(root, timeline) {
  const { revision } = readSceneReviewState(root, timeline);
  return createHash('sha256')
    .update(JSON.stringify(revision ?? null))
    .digest('hex');
}

export function createSceneCapture(root, scenes, models = new Map()) {
  const bundle = readFileSync(new URL('./vendor/three-r180.js', import.meta.url));
  if (createHash('sha256').update(bundle).digest('hex') !== threeRuntime.sha256)
    throw sceneError('SCENE_RUNTIME_MISMATCH', 'Bundled Three.js failed its integrity check.');
  const loader = models.size ? readFileSync(new URL('./vendor/gltf-loader-r180.js', import.meta.url)) : undefined;
  if (loader && createHash('sha256').update(loader).digest('hex') !== loaderSha256)
    throw sceneError('SCENE_RUNTIME_MISMATCH', 'Bundled GLTFLoader failed its integrity check.');
  const captureId = `aivee-capture.tmp-${randomUUID()}`;
  const bundlePath = `${captureId}-three.js`;
  const loaderPath = `${captureId}-gltf.js`;
  const modelIndices = new Map([...models.keys()].map((id, index) => [id, index]));
  const entry = `${captureId}.html`;
  const modules = [...scenes.values()];
  const moduleIndices = new Map(modules.map(({ source }, index) => [source, index]));
  const instances = [];
  const written = [];
  return {
    entry,
    bundleTag:
      `<script src="${bundlePath}" data-aivee-three="${threeRuntime.revision}"></script>` +
      (loader ? `<script src="${loaderPath}"></script>` : ''),
    addInstance(track, clip, original) {
      const module = moduleIndices.get(clip.scene3d.source);
      const id = `aivee-scene_${track.id}_${clip.id}`;
      const transitions = {};
      const fadeIn =
        original.transitionIn?.type === 'fade' ? original.transitionIn.durationSeconds : original.fadeInSeconds;
      const fadeOut =
        original.transitionOut?.type === 'fade' ? original.transitionOut.durationSeconds : original.fadeOutSeconds;
      if (fadeIn || fadeOut) transitions['--aivee-scene-opacity'] = { inSeconds: fadeIn, outSeconds: fadeOut };
      const wipeIn = original.transitionIn?.type === 'wipe' ? original.transitionIn : undefined;
      const wipeOut = original.transitionOut?.type === 'wipe' ? original.transitionOut : undefined;
      if (wipeIn || wipeOut)
        transitions['--engine-transition-progress'] = {
          inSeconds: wipeIn?.durationSeconds,
          outSeconds: wipeOut?.durationSeconds,
        };
      const { assets, animations = [], keyframes, post, sampling } = clip.scene3d;
      const { parameters, controls } = modules[module].descriptor;
      instances.push({
        id,
        trackId: track.id,
        clipId: clip.id,
        module,
        parameters: resolveSceneParameters(parameters, clip.scene3d.parameters),
        rig: modules[module].rig
          ? resolveSceneRig(
              modules[module].rig,
              modules[module].descriptor,
              resolveSceneParameters(parameters, clip.scene3d.parameters),
            )
          : undefined,
        controls,
        keyframes,
        post: scenePostEnabled(post) ? post : undefined,
        sampling: sceneSamplingEnabled(sampling) ? sampling : undefined,
        cameraCuts: (keyframes?.camera?.path ?? []).filter(({ cut }) => cut === true).map(({ time }) => time),
        ...(assets && Object.keys(assets).length
          ? {
              bindings: Object.fromEntries(
                Object.entries(assets).map(([name, { assetId }]) => [
                  name,
                  { index: modelIndices.get(assetId), assetId },
                ]),
              ),
              animations: animations.map((animation) => ({
                ...animation,
                index: models
                  .get(assets[animation.target].assetId)
                  .animations.findIndex(({ name }) => name === animation.clip),
              })),
            }
          : {}),
        transitions,
        durationSeconds: original.durationSeconds,
        timelineStart: original.timelineStart,
        animationSourceOffset: original.compositionTimeOffsetSeconds ?? 0,
      });
      return { id, wipe: wipeIn ?? wipeOut };
    },
    script(width, height, sceneObservations, fps) {
      const rateValue = normalizeFrameRate(fps ?? 30);
      const [numerator, denominator = '1'] =
        typeof rateValue === 'number' ? [String(rateValue), '1'] : rateValue.split('/');
      const config = JSON.stringify({
        width,
        height,
        fps: { numerator: Number(numerator), denominator: Number(denominator) },
        threeRevision: threeRuntime.revision,
        modules: modules.map(({ bytes }) => bytes.toString('base64')),
        instances,
        models: [...models.values()].map(({ bytes }) => bytes.toString('base64')),
        ...(sceneObservations ? { sceneObservations } : {}),
      }).replace(/</g, '\\u003c');
      return `<script>(${browserBootstrap})(${config},${probeWebgl.toString()},${loader ? modelBootstrap : 'undefined'},${controlsBootstrap},${samplerBootstrap},${cameraPathSamplerBootstrap},${rigBootstrap},${postBootstrap},${samplingBootstrap},${sampleTimesBootstrap},${proceduralBootstrap});</script>`;
    },
    write(html) {
      for (const [file, content] of [[bundlePath, bundle], ...(loader ? [[loaderPath, loader]] : []), [entry, html]]) {
        const path = join(root, file);
        writeFileSync(path, content, { flag: 'wx' });
        written.push(path);
      }
    },
    dispose() {
      for (const path of written) rmSync(path, { force: true });
    },
  };
}
