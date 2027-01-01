import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createPreviewSession, createVideoProject, previewTimelineAsync, renderTimelineAsync } from '../src/index.mjs';

const trials = Number(process.env.AIVEE_PREVIEW_TRIALS ?? 5);
const profiles = [
  { frames: 450, fps: 30 },
  { frames: 450, fps: '30000/1001' },
  { frames: 1800, fps: 30 },
  { frames: 1800, fps: '30000/1001' },
];
const profileKey = (profile) => `${profile.frames}-${String(profile.fps).replace('/', '-')}`;
const profile = profiles.find((item) => profileKey(item) === process.env.AIVEE_PREVIEW_PROFILE);
const trial = Number(process.env.AIVEE_PREVIEW_TRIAL);
if (!profile || !Number.isInteger(trial) || trial < 0 || trial >= trials)
  throw new Error('Set AIVEE_PREVIEW_PROFILE to a supported lane and AIVEE_PREVIEW_TRIAL to 0..trials-1');

const root = await mkdtemp(join(tmpdir(), `aivee-preview-${profileKey(profile)}-${trial}-`));
const evidence = {
  schemaVersion: 2,
  profile,
  trial,
  order: trial % 2 === 0 ? ['cold', 'warm'] : ['warm', 'cold'],
  createdAt: new Date().toISOString(),
  result: null,
  failure: null,
};
const output = process.env.AIVEE_PREVIEW_OUTPUT ?? join(root, 'result.json');
async function persist() {
  await writeFile(output, `${JSON.stringify(evidence, null, 2)}\n`);
}
const setCache = (name) => {
  process.env.HYPERFRAMES_CACHE_DIR = join(root, `cache-${name}`);
};

try {
  const [numerator, denominator] =
    typeof profile.fps === 'number' ? [profile.fps, 1] : profile.fps.split('/').map(Number);
  const frameSeconds = denominator / numerator;
  const durationSeconds = profile.frames * frameSeconds;
  const projectOptions = {
    width: 1080,
    height: 1920,
    fps: profile.fps,
    durationSeconds,
    backgroundColor: '#102030',
  };
  const project = createVideoProject(root, 'isolated-trial-project', projectOptions);
  const timelinePath = join(project, 'timeline.json');
  const baseTimeline = JSON.parse(await readFile(timelinePath, 'utf8'));
  const track = baseTimeline.tracks.find((item) => item.kind === 'overlay');
  for (let state = 0; state < 3; state++)
    track.clips.push({
      id: `state-${state}`,
      text: state === 1 ? 'Preview state B' : 'Preview state A',
      timelineStart: (state * durationSeconds) / 3,
      durationSeconds: durationSeconds / 3,
      x: 0.1,
      y: 0.3,
      width: 0.8,
      height: 0.4,
      fontFamily: 'DejaVu Sans',
      fontSize: 22,
      color: '#ffffff',
    });
  await writeFile(timelinePath, `${JSON.stringify(baseTimeline, null, 2)}\n`);
  const state1 = profile.frames / 3;
  const state2 = (profile.frames * 2) / 3;
  const selected = [
    profile.frames - 1,
    state2,
    0,
    state1 - 1,
    state1,
    1,
    state2 - 1,
    state2,
    2,
    profile.frames - 2,
    0,
    profile.frames - 1,
  ];
  const editFrame = state1 - 1;
  const unchangedFrames = [state1, state2];

  setCache('reference');
  const referenceRss = samplePeakRss();
  const referenceStart = performance.now();
  let continuous;
  let referenceMs;
  let referencePeakRssMiB;
  try {
    continuous = await renderTimelineAsync(project, baseTimeline, join(root, 'reference-continuous'), 'draft', {
      format: 'png-sequence',
      workers: 1,
    });
    referenceMs = performance.now() - referenceStart;
  } finally {
    referencePeakRssMiB = referenceRss.stop();
  }
  const referenceFiles = (await readdir(continuous.output)).filter((name) => name.endsWith('.png')).sort();
  assert.equal(referenceFiles.length, profile.frames, 'continuous reference must cover every frame');
  const referencePng = async (frame) => readFile(join(continuous.output, referenceFiles[frame]));
  setCache('edit-reference');
  const editReferencePngs = [];
  for (let edit = 0; edit < 4; edit++) {
    const editProject = createVideoProject(root, `edit-reference-project-${edit}`, projectOptions);
    const timeline = JSON.parse(await readFile(join(editProject, 'timeline.json'), 'utf8'));
    const editTrack = timeline.tracks.find((item) => item.kind === 'overlay');
    const baseTrack = baseTimeline.tracks.find((item) => item.kind === 'overlay');
    editTrack.clips = structuredClone(baseTrack.clips);
    editTrack.clips.find((clip) => clip.id === 'state-0').text = edit === 3 ? 'Preview state A' : `Warm edit ${edit}`;
    await writeFile(join(editProject, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
    const result = await renderTimelineAsync(editProject, timeline, join(root, `edit-reference-${edit}`), 'draft', {
      format: 'png-sequence',
      workers: 1,
    });
    const files = (await readdir(result.output)).filter((name) => name.endsWith('.png')).sort();
    assert.equal(files.length, profile.frames, 'each edited reference must be an independent continuous sequence');
    editReferencePngs.push({
      frame: editFrame,
      png: await readFile(join(result.output, files[editFrame])),
      unchanged: await Promise.all(unchangedFrames.map(async (frame) => readFile(join(result.output, files[frame])))),
    });
  }

  const warmupStart = performance.now();
  setCache('warmup-cold');
  await previewTimelineAsync(project, baseTimeline, 0, frameSeconds, join(root, 'warmup-cold-frame'), {
    format: 'png-sequence',
    workers: 1,
  });
  setCache('warmup-session');
  const warmupSession = await createPreviewSession(project, baseTimeline);
  await warmupSession.frame(0);
  await warmupSession.close();
  const warmupMs = performance.now() - warmupStart;

  async function coldTask() {
    setCache('cold');
    const rss = samplePeakRss();
    const started = performance.now();
    const frameMs = [];
    try {
      for (let requestIndex = 0; requestIndex < selected.length; requestIndex++) {
        const frame = selected[requestIndex];
        const at = performance.now();
        const result = await previewTimelineAsync(
          project,
          baseTimeline,
          frame * frameSeconds,
          (frame + 1) * frameSeconds,
          join(root, `cold-frame-${requestIndex}-${frame}`),
          { format: 'png-sequence', workers: 1 },
        );
        const files = (await readdir(result.output)).filter((name) => name.endsWith('.png'));
        assert.equal(files.length, 1);
        assert.deepEqual(await readFile(join(result.output, files[0])), await referencePng(frame));
        frameMs.push(performance.now() - at);
      }
      const editMs = [];
      const editFrameMs = [];
      const editNeighborMs = [];
      for (let edit = 0; edit < 4; edit++) {
        const at = performance.now();
        const text = edit === 3 ? 'Preview state A' : `Warm edit ${edit}`;
        const timeline = structuredClone(baseTimeline);
        timeline.tracks.find((item) => item.id === track.id).clips.find((clip) => clip.id === 'state-0').text = text;
        const frame = editFrame;
        const renderOne = async (requestFrame, destination) => {
          const requestAt = performance.now();
          const result = await previewTimelineAsync(
            project,
            timeline,
            requestFrame * frameSeconds,
            (requestFrame + 1) * frameSeconds,
            join(root, destination),
            { format: 'png-sequence', workers: 1 },
          );
          const files = (await readdir(result.output)).filter((name) => name.endsWith('.png'));
          assert.equal(files.length, 1);
          return { png: await readFile(join(result.output, files[0])), ms: performance.now() - requestAt };
        };
        const changed = await renderOne(frame, `cold-edit-${edit}-changed`);
        assert.deepEqual(changed.png, editReferencePngs[edit].png);
        const neighbors = [];
        for (let index = 0; index < unchangedFrames.length; index++) {
          const neighbor = await renderOne(unchangedFrames[index], `cold-edit-${edit}-neighbor-${index}`);
          assert.deepEqual(neighbor.png, await referencePng(unchangedFrames[index]));
          neighbors.push(neighbor.ms);
        }
        editFrameMs.push(changed.ms);
        editNeighborMs.push(...neighbors);
        editMs.push(performance.now() - at);
      }
      return {
        totalMs: performance.now() - started,
        frameMs,
        editMs,
        editFrameMs,
        editNeighborMs,
        peakRssMiB: rss.stop(),
      };
    } finally {
      rss.stop();
    }
  }

  async function warmTask() {
    setCache('warm');
    const rss = samplePeakRss();
    const started = performance.now();
    let session;
    try {
      session = await createPreviewSession(project, baseTimeline);
      const setupMs = performance.now() - started;
      const frameMs = [];
      for (const frame of selected) {
        const at = performance.now();
        const result = await session.frame(frame);
        assert.equal(result.timing.rendererLaunches, 0);
        assert.deepEqual(result.png, await referencePng(frame));
        frameMs.push(performance.now() - at);
      }
      let revision = session.status().revision;
      const editMs = [];
      const editOperationMs = [];
      const editFrameMs = [];
      const editNeighborMs = [];
      for (let edit = 0; edit < 4; edit++) {
        const updateStart = performance.now();
        const changed = await session.update(
          {
            type: 'set-overlay',
            trackId: track.id,
            clipId: 'state-0',
            properties: { text: edit === 3 ? 'Preview state A' : `Warm edit ${edit}` },
          },
          { expectedRevision: revision },
        );
        revision = changed.revision;
        editOperationMs.push(performance.now() - updateStart);
        const frame = editFrame;
        const changedFrameStart = performance.now();
        const result = await session.frame(frame, { expectedRevision: revision });
        assert.equal(result.timing.rendererLaunches, 0);
        assert.deepEqual(result.png, editReferencePngs[edit].png);
        editFrameMs.push(performance.now() - changedFrameStart);
        for (let index = 0; index < unchangedFrames.length; index++) {
          const neighborAt = performance.now();
          const neighbor = await session.frame(unchangedFrames[index], { expectedRevision: revision });
          assert.equal(neighbor.timing.rendererLaunches, 0);
          assert.deepEqual(neighbor.png, await referencePng(unchangedFrames[index]));
          editNeighborMs.push(performance.now() - neighborAt);
        }
        editMs.push(performance.now() - updateStart);
      }
      const retainedBytes = session.status().bytes;
      const capturesBeforeStress = session.status().captures;
      const stressStart = performance.now();
      for (let request = 0; request < 100; request++) {
        const repeated = await session.frame(selected[request % selected.length]);
        assert.equal(repeated.timing.rendererLaunches, 0);
      }
      const stress100Ms = performance.now() - stressStart;
      const afterStress = session.status();
      assert.equal(afterStress.hits, selected.length + 12 + 100);
      assert.equal(afterStress.bytes, retainedBytes, '100 repeated seeks must not grow retained buffers');
      assert.equal(afterStress.captures, capturesBeforeStress, '100 repeated seeks must not capture new states');
      const cancelStart = performance.now();
      for (let request = 0; request < 100; request++) {
        const controller = new AbortController();
        controller.abort();
        await assert.rejects(session.frame(selected[request % selected.length], { signal: controller.signal }));
      }
      const cancel100Ms = performance.now() - cancelStart;
      const state = session.status();
      assert.equal(state.closed, false);
      assert.equal(state.bytes, retainedBytes, 'repeated reads must not grow retained buffers');
      assert.equal(state.captures, capturesBeforeStress, 'canceled requests must not capture new states');
      assert.equal(state.hits, selected.length + 12 + 100);
      const closeStart = performance.now();
      await session.close();
      const closeMs = performance.now() - closeStart;
      return {
        setupMs,
        frameMs,
        editMs,
        editOperationMs,
        editFrameMs,
        editNeighborMs,
        stress100Ms,
        cancel100Ms,
        closeMs,
        totalMs:
          setupMs +
          frameMs.reduce((sum, elapsed) => sum + elapsed, 0) +
          editMs.reduce((sum, elapsed) => sum + elapsed, 0) +
          closeMs,
        captures: state.captures,
        hits: state.hits,
        retainedBytes: state.bytes,
        peakRssMiB: rss.stop(),
      };
    } finally {
      try {
        if (session) await session.close();
      } finally {
        rss.stop();
      }
    }
  }

  const measurements = {};
  for (const method of evidence.order) measurements[method] = method === 'cold' ? await coldTask() : await warmTask();
  evidence.result = {
    ...measurements,
    excludedWarmupMs: warmupMs,
    reference: { continuousRenderMs: referenceMs, peakRssMiB: referencePeakRssMiB, frames: referenceFiles.length },
    coldToWarmRatio: measurements.cold.totalMs / measurements.warm.totalMs,
    exactReference:
      'cold and warm baseline frames match an independent continuous PNG sequence; edited warm frames match independent cold edit references byte-for-byte',
    portraitCanvas: [1080, 1920],
    frames: profile.frames,
    frameRate: profile.fps,
    nonsequentialRequests: selected,
    editInspections: { changedStateFrame: editFrame, unchangedNeighborFrames: unchangedFrames },
    editSequence: ['Warm edit 0', 'Warm edit 1', 'Warm edit 2', 'Preview state A'],
    caches: 'separate cold, warm, and reference directories under this trial root',
  };
  await persist();
} catch (error) {
  evidence.failure = {
    name: error?.name ?? 'Error',
    message: error?.message ?? String(error),
    stack: error?.stack ?? null,
  };
  await persist();
  throw error;
} finally {
  await rm(root, { recursive: true, force: true });
}
process.stdout.write(`${JSON.stringify(evidence)}\n`);

function samplePeakRss() {
  let peakKiB = 0;
  let stopped = false;
  const sample = () => {
    try {
      const rows = execFileSync('ps', ['-e', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8' })
        .trim()
        .split('\n')
        .map((line) => line.trim().split(/\s+/).map(Number));
      const parents = new Map(rows.map(([pid, ppid]) => [pid, ppid]));
      const included = new Set([process.pid]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const [pid, ppid] of parents)
          if (included.has(ppid) && !included.has(pid)) {
            included.add(pid);
            changed = true;
          }
      }
      peakKiB = Math.max(
        peakKiB,
        rows.filter(([pid]) => included.has(pid)).reduce((sum, row) => sum + row[2], 0),
      );
    } catch {}
  };
  sample();
  const timer = setInterval(sample, 100);
  timer.unref();
  return {
    stop() {
      if (!stopped) {
        stopped = true;
        clearInterval(timer);
        sample();
      }
      return Math.round((peakKiB / 1024) * 100) / 100;
    },
  };
}
