import { validateSceneContacts } from './scene-contacts.mjs';
import { sampleSceneFrames } from './scene-sampling.mjs';

/** Capture actual Object3D and camera poses for every frame in contact intervals. */
export async function sampleSceneContacts(
  projectPath,
  timeline,
  request,
  trustedSceneDigests,
  signal,
  replayFrames = [],
) {
  validateSceneContacts(timeline, request);
  const projectFrames = [
    ...new Set(
      request.contacts.flatMap(({ startFrame, endFrameExclusive }) =>
        Array.from({ length: endFrameExclusive - startFrame }, (_, index) => startFrame + index),
      ),
    ),
  ].sort((left, right) => left - right);
  return sampleSceneFrames(projectPath, timeline, {
    trackId: request.trackId,
    clipId: request.clipId,
    projectFrames,
    landmarks: request.landmarks,
    blockers: request.blockers ?? [],
    trustedSceneDigests,
    signal,
    replayFrames,
  });
}
