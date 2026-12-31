import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { frameRateNumber } from '../media/frame-rate.mjs';
import { frameToSeconds } from '../media/frame-time.mjs';
import { FRAME_PROOF_BROWSER_ENV } from '../render/frame-proof-limits.mjs';
import { createSceneCapture, readTrustedScenes } from '../scene/capture.mjs';
import { timelineForRender } from '../timeline/track-state.mjs';

const require = createRequire(import.meta.url);

/** Sample actual camera and optional landmark state for one bounded scene occurrence. */
export async function sampleSceneFrames(
  projectPath,
  timeline,
  { trackId, clipId, projectFrames, landmarks = [], blockers = [], trustedSceneDigests, signal, replayFrames = [] },
) {
  const renderTimeline = timelineForRender(timeline);
  const matches = renderTimeline.tracks.filter(({ id }) => id === trackId);
  if (matches.length !== 1) throw new TypeError(`Scene sampler track ${trackId} must resolve exactly once.`);
  const track = matches[0];
  const clips = track.clips.filter(({ id }) => id === clipId);
  if (clips.length !== 1 || !clips[0].scene3d)
    throw new TypeError(`Scene sampler clip ${clipId} must resolve to one scene3d occurrence.`);
  const occurrence = clips[0];
  if (occurrence.enabled === false || track.visible === false)
    throw new TypeError('Scene sampler occurrence is disabled or its track is hidden.');
  const fps = frameRateNumber(timeline.project.fps);
  const startFrame = Math.ceil(occurrence.timelineStart * fps - 1e-8);
  const endFrame = Math.ceil((occurrence.timelineStart + occurrence.durationSeconds) * fps - 1e-8);
  if (
    !Array.isArray(projectFrames) ||
    projectFrames.length > 303 ||
    new Set(projectFrames).size !== projectFrames.length ||
    projectFrames.some((frame) => !Number.isSafeInteger(frame) || frame < startFrame || frame >= endFrame)
  )
    throw new TypeError('Scene sampler frames must be up to 300 requested frames plus three camera context frames.');
  if (!Array.isArray(landmarks) || !Array.isArray(blockers) || (blockers.length && !landmarks.length))
    throw new TypeError('Scene sampler blockers require a landmark observation.');
  const trusted = readTrustedScenes(projectPath, renderTimeline, trustedSceneDigests);
  const capture = createSceneCapture(projectPath, trusted.scenes, trusted.models);
  const { id: instanceId } = capture.addInstance(track, occurrence, occurrence);
  const sceneObservations = {
    [instanceId]: { landmarks, ...(landmarks.length && blockers.length ? { blockers } : {}) },
  };
  const browserPath = FRAME_PROOF_BROWSER_ENV.map((name) => process.env[name]).find(Boolean);
  if (!browserPath) {
    capture.dispose();
    throw new TypeError(`Set ${FRAME_PROOF_BROWSER_ENV[0]} to the proof browser for scene sampling.`);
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
    const captureHtml = capture.script(
      timeline.project.width,
      timeline.project.height,
      sceneObservations,
      timeline.project.fps,
    );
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
        window.__aiveeSceneObservations = [];
        window.__player.renderSeek(seconds);
        await window.__hfWaitForSeekCompletion({ timeoutMs: 10_000 });
        return window.__aiveeSceneObservations;
      }, projectTimeSeconds);
      if (observation.length !== 1 || observation[0].occurrence !== `${trackId}/${clipId}`)
        throw new Error(`Scene sampler did not observe selected occurrence at project frame ${projectFrame}.`);
      const sample = observation[0];
      if (Math.abs(sample.sourceTimeSeconds - expectedSourceTimeSeconds) > 1e-6)
        throw new Error(
          `Scene source-time mismatch at frame ${projectFrame}: expected ${expectedSourceTimeSeconds}, observed ${sample.sourceTimeSeconds}.`,
        );
      return { projectFrame, projectTimeSeconds, expectedSourceTimeSeconds, ...sample };
    };
    const samples = [];
    for (const projectFrame of projectFrames) samples.push(await observeFrame(projectFrame));
    const baselineByFrame = new Map(samples.map((sample) => [sample.projectFrame, sample]));
    const geometryReplays = [];
    for (const projectFrame of replayFrames) {
      if (!baselineByFrame.has(projectFrame)) continue;
      const replay = await observeFrame(projectFrame);
      const baseline = baselineByFrame.get(projectFrame);
      const pose = ({
        sourceTimeSeconds,
        cameraWorld,
        cameraWorldQuaternion,
        cameraView,
        cameraProjection,
        cameraFov,
        cameraFocus,
        points,
      }) => ({
        sourceTimeSeconds,
        cameraWorld,
        cameraWorldQuaternion,
        cameraView,
        cameraProjection,
        cameraFov,
        cameraFocus,
        points,
      });
      geometryReplays.push({ projectFrame, matches: JSON.stringify(pose(baseline)) === JSON.stringify(pose(replay)) });
    }
    if (outbound.length) throw new Error('Scene sampler blocked an unexpected outbound request.');
    return { samples, geometryReplays };
  } finally {
    signal?.removeEventListener('abort', closeOnAbort);
    await page?.close().catch(() => {});
    await browser?.close().catch(() => {});
    capture.dispose();
  }
}
