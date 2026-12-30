import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { frameToSeconds } from '../media/frame-time.mjs';
import { FRAME_PROOF_BROWSER_ENV } from '../render/frame-proof-limits.mjs';
import { createSceneCapture, readTrustedScenes } from '../scene/capture.mjs';
import { timelineForRender } from '../timeline/track-state.mjs';
import { validateSceneContacts } from './scene-contacts.mjs';

const require = createRequire(import.meta.url);

/** Capture actual Object3D and camera poses for every frame in the declared contact intervals. */
export async function sampleSceneContacts(
  projectPath,
  timeline,
  request,
  trustedSceneDigests,
  signal,
  replayFrames = [],
) {
  const renderTimeline = timelineForRender(timeline);
  validateSceneContacts(renderTimeline, request);
  const track = renderTimeline.tracks.find(({ id }) => id === request.trackId);
  const occurrence = track.clips.find(({ id }) => id === request.clipId);
  if (occurrence.enabled === false || track.visible === false)
    throw new TypeError('sceneContacts selected occurrence is disabled or its track is hidden.');
  const projectFrames = [
    ...new Set(
      request.contacts.flatMap(({ startFrame, endFrameExclusive }) =>
        Array.from({ length: endFrameExclusive - startFrame }, (_, index) => startFrame + index),
      ),
    ),
  ].sort((a, b) => a - b);
  const trusted = readTrustedScenes(projectPath, renderTimeline, trustedSceneDigests);
  const capture = createSceneCapture(projectPath, trusted.scenes, trusted.models);
  const { id: instanceId } = capture.addInstance(track, occurrence, occurrence);
  const observationRequest = { [instanceId]: { landmarks: request.landmarks, blockers: request.blockers ?? [] } };
  const captureHtml = capture.script(timeline.project.width, timeline.project.height, observationRequest);
  capture.write('');
  const generatedTags = capture.bundleTag.matchAll(/src="([^"]+)"/g);
  const bundles = [...generatedTags]
    .map(([, name]) => readFileSync(join(projectPath, name), 'utf8'))
    .map((source) => `<script>${source}</script>`)
    .join('');
  const root = dirname(require.resolve('hyperframes/package.json'));
  const runtime = readFileSync(join(root, 'dist/hyperframe.runtime.iife.js'), 'utf8');
  const gsap = readFileSync(join(projectPath, 'assets/gsap.min.js'), 'utf8');
  const offset = occurrence.compositionTimeOffsetSeconds ?? 0;
  const html = `<!doctype html><html><head><style>*{box-sizing:border-box}html,body,#root{margin:0;width:${timeline.project.width}px;height:${timeline.project.height}px;overflow:hidden;background:transparent}#root{position:relative}</style></head><body><div id="root" data-composition-id="root" data-start="0" data-duration="${timeline.project.durationSeconds}" data-width="${timeline.project.width}" data-height="${timeline.project.height}" data-fps="${timeline.project.fps}"><div id="${instanceId}" class="clip" data-composition-id="${instanceId}" data-no-timeline data-start="${occurrence.timelineStart}" data-duration="${occurrence.durationSeconds}" data-playback-start="${offset}" data-track-index="0"><canvas width="${timeline.project.width}" height="${timeline.project.height}"></canvas></div></div><script>${runtime}</script><script>${gsap}</script>${bundles}<script>window.__timelines=window.__timelines||{};window.__timelines.root=gsap.timeline({paused:true});</script>${captureHtml}</body></html>`;
  const browserPath = FRAME_PROOF_BROWSER_ENV.map((name) => process.env[name]).find(Boolean);
  if (!browserPath) {
    capture.dispose();
    throw new TypeError(`Set ${FRAME_PROOF_BROWSER_ENV[0]} to the proof browser for scene contact sampling.`);
  }
  const hyperframesRequire = createRequire(require.resolve('hyperframes/package.json'));
  const { launch } = hyperframesRequire('puppeteer-core');
  let browser;
  let page;
  const closeOnAbort = () => {
    void page?.close().catch(() => {});
    void browser?.close().catch(() => {});
  };
  try {
    signal?.addEventListener('abort', closeOnAbort, { once: true });
    signal?.throwIfAborted();
    try {
      browser = await launch({ executablePath: browserPath });
    } catch (error) {
      // Match the renderer's documented host fallback only when its default sandbox cannot start.
      if (
        process.env.HYPERFRAMES_CHROME_SANDBOX === '1' ||
        !/sandbox|user namespace|setuid_sandbox/i.test(error.message)
      )
        throw error;
      browser = await launch({ executablePath: browserPath, args: ['--no-sandbox'] });
    }
    page = await browser.newPage();
    await page.setRequestInterception(true);
    const outbound = [];
    page.on('request', (requestEvent) => {
      if (/^https?:/i.test(requestEvent.url())) {
        outbound.push(requestEvent.url());
        void requestEvent.abort();
      } else void requestEvent.continue();
    });
    await page.setContent(html, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__playerReady, { timeout: 30_000 });
    const observeFrame = async (projectFrame) => {
      signal?.throwIfAborted();
      const projectTimeSeconds = frameToSeconds(projectFrame, timeline.project.fps);
      const expectedSourceTimeSeconds = offset + projectTimeSeconds - occurrence.timelineStart;
      const observation = await page.evaluate(async (seconds) => {
        window.__aiveeSceneContacts = [];
        window.__player.renderSeek(seconds);
        await window.__hfWaitForSeekCompletion({ timeoutMs: 10_000 });
        return window.__aiveeSceneContacts;
      }, projectTimeSeconds);
      if (observation.length !== 1 || observation[0].occurrence !== `${request.trackId}/${request.clipId}`)
        throw new Error(`Scene contact sampler did not observe selected occurrence at project frame ${projectFrame}.`);
      const sample = observation[0];
      if (Math.abs(sample.sourceTimeSeconds - expectedSourceTimeSeconds) > 1e-6)
        throw new Error(
          `Scene contact source-time mismatch at frame ${projectFrame}: expected ${expectedSourceTimeSeconds}, observed ${sample.sourceTimeSeconds}.`,
        );
      return { projectFrame, projectTimeSeconds, expectedSourceTimeSeconds, ...sample };
    };
    const samples = [];
    for (const projectFrame of projectFrames) samples.push(await observeFrame(projectFrame));
    const baselineByFrame = new Map(samples.map((sample) => [sample.projectFrame, sample]));
    const geometryReplays = [];
    for (const projectFrame of replayFrames) {
      if (
        !request.contacts.some(
          ({ startFrame, endFrameExclusive }) => projectFrame >= startFrame && projectFrame < endFrameExclusive,
        )
      )
        continue;
      const replay = await observeFrame(projectFrame);
      const baseline = baselineByFrame.get(projectFrame);
      const samePose =
        baseline &&
        JSON.stringify({
          sourceTimeSeconds: baseline.sourceTimeSeconds,
          cameraWorld: baseline.cameraWorld,
          cameraView: baseline.cameraView,
          cameraProjection: baseline.cameraProjection,
          points: baseline.points,
        }) ===
          JSON.stringify({
            sourceTimeSeconds: replay.sourceTimeSeconds,
            cameraWorld: replay.cameraWorld,
            cameraView: replay.cameraView,
            cameraProjection: replay.cameraProjection,
            points: replay.points,
          });
      geometryReplays.push({ projectFrame, matches: Boolean(samePose) });
    }
    if (outbound.length) throw new Error('Scene contact sampler blocked an unexpected outbound request.');
    return { samples, geometryReplays };
  } finally {
    signal?.removeEventListener('abort', closeOnAbort);
    await page?.close().catch(() => {});
    await browser?.close().catch(() => {});
    capture.dispose();
  }
}
