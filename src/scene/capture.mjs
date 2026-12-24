import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { probeWebgl, registerScenes } from './browser.mjs';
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
  return scenes;
}

const browserBootstrap = registerScenes.toString();
export function sceneCaptureRevision(scenes) {
  if (scenes.size === 0) return undefined;
  return {
    bundle: threeRuntime.sha256,
    adapter: createHash('sha256').update(browserBootstrap).update(probeWebgl.toString()).digest('hex'),
    sources: [...scenes.values()].map(({ source, sourceDigest }) => ({ source, sourceDigest })),
    gpu: process.env.PRODUCER_BROWSER_GPU_MODE ?? 'software',
  };
}

export function createSceneCapture(root, scenes) {
  const bundle = readFileSync(new URL('./vendor/three-r180.js', import.meta.url));
  if (createHash('sha256').update(bundle).digest('hex') !== threeRuntime.sha256)
    throw sceneError('SCENE_RUNTIME_MISMATCH', 'Bundled Three.js failed its integrity check.');
  const captureId = `aivee-capture.tmp-${randomUUID()}`;
  const bundlePath = `${captureId}-three.js`;
  const entry = `${captureId}.html`;
  const modules = [...scenes.values()];
  const moduleIndices = new Map(modules.map(({ source }, index) => [source, index]));
  const instances = [];
  const written = [];
  return {
    entry,
    bundleTag: `<script src="${bundlePath}" data-aivee-three="${threeRuntime.revision}"></script>`,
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
      instances.push({
        id,
        trackId: track.id,
        clipId: clip.id,
        module,
        parameters: resolveSceneParameters(modules[module].descriptor.parameters, clip.scene3d.parameters),
        transitions,
        durationSeconds: original.durationSeconds,
        animationSourceOffset: original.compositionTimeOffsetSeconds ?? 0,
      });
      return { id, wipe: wipeIn ?? wipeOut };
    },
    script(width, height) {
      const config = JSON.stringify({
        width,
        height,
        threeRevision: threeRuntime.revision,
        modules: modules.map(({ bytes }) => bytes.toString('base64')),
        instances,
      }).replace(/</g, '\\u003c');
      return `<script>(${browserBootstrap})(${config},${probeWebgl.toString()});</script>`;
    },
    write(html) {
      for (const [file, content] of [
        [bundlePath, bundle],
        [entry, html],
      ]) {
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
