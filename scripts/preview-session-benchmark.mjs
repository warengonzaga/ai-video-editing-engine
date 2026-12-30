import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createPreviewSession, createVideoProject, previewTimelineAsync, renderTimelineAsync } from '../src/index.mjs';

const trials = Number(process.env.AIVEE_PREVIEW_TRIALS ?? 5);
const availableProfiles = [
  { frames: 450, fps: 30 },
  { frames: 450, fps: '30000/1001' },
  { frames: 1800, fps: 30 },
  { frames: 1800, fps: '30000/1001' },
];
const selectedProfile = process.env.AIVEE_PREVIEW_PROFILE;
const profiles = selectedProfile
  ? availableProfiles.filter(
      (profile) => `${profile.frames}-${String(profile.fps).replace('/', '-')}` === selectedProfile,
    )
  : availableProfiles;
if (!profiles.length) throw new Error(`Unknown AIVEE_PREVIEW_PROFILE: ${selectedProfile}`);
const root = await mkdtemp(join(tmpdir(), 'aivee-preview-benchmark-'));
const priorCache = process.env.HYPERFRAMES_CACHE_DIR;
process.env.HYPERFRAMES_CACHE_DIR = join(root, 'hyperframes-cache');
const evidence = { schemaVersion: 1, trials, profiles: [], createdAt: new Date().toISOString() };
try {
  for (const profile of profiles) {
    const [numerator, denominator] =
      typeof profile.fps === 'number' ? [profile.fps, 1] : profile.fps.split('/').map(Number);
    const durationSeconds = (profile.frames * denominator) / numerator;
    const profileEvidence = { ...profile, cold: [], warm: [] };
    for (let trial = 0; trial < trials; trial++) {
      const project = createVideoProject(
        root,
        `p-${profile.frames}-${String(profile.fps).replace('/', '-')}-${trial}`,
        { width: 320, height: 180, fps: profile.fps, durationSeconds, backgroundColor: '#102030' },
      );
      const timelinePath = join(project, 'timeline.json');
      const timeline = JSON.parse(await readFile(timelinePath, 'utf8'));
      const track = timeline.tracks.find((item) => item.kind === 'overlay');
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
          fontSize: 28,
          color: '#ffffff',
        });
      await writeFile(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
      const coldRss = samplePeakRss();
      const startCold = performance.now();
      const continuous = await renderTimelineAsync(project, timeline, join(project, 'cold-continuous'), 'draft', {
        format: 'png-sequence',
        workers: 1,
      });
      const coldMs = performance.now() - startCold;
      const coldPeakRssMiB = coldRss.stop();
      const coldFiles = (await readdir(continuous.output)).filter((name) => name.endsWith('.png')).length;
      const selected = [
        ...new Set([
          profile.frames - 1,
          Math.floor(profile.frames * 0.67),
          0,
          Math.floor(profile.frames * 0.33),
          Math.floor(profile.frames * 0.9),
          Math.floor(profile.frames * 0.1),
          Math.floor(profile.frames * 0.5),
          1,
          2,
          3,
          4,
          5,
        ]),
      ].slice(0, 12);
      const rangeStart = performance.now();
      const rangeRss = samplePeakRss();
      for (const frame of selected) {
        const start = (frame * denominator) / numerator;
        const single = await previewTimelineAsync(
          project,
          timeline,
          start,
          start + denominator / numerator,
          join(root, `single-${trial}-${frame}`),
          { format: 'png-sequence', workers: 1 },
        );
        const continuousFiles = (await readdir(continuous.output)).filter((name) => name.endsWith('.png')).sort();
        const rangeFiles = (await readdir(single.output)).filter((name) => name.endsWith('.png')).sort();
        assert.equal(rangeFiles.length, 1);
        assert.deepEqual(
          await readFile(join(single.output, rangeFiles[0])),
          await readFile(join(continuous.output, continuousFiles[frame])),
        );
      }
      const coldRangesMs = performance.now() - rangeStart;
      const rangePeakRssMiB = rangeRss.stop();
      const warmStart = performance.now();
      const warmRss = samplePeakRss();
      const session = await createPreviewSession(project, timeline);
      const setupMs = performance.now() - warmStart;
      const requests = [];
      for (const frame of selected) {
        const start = performance.now();
        const warm = await session.frame(frame);
        assert.equal(warm.timing.rendererLaunches, 0);
        requests.push(performance.now() - start);
        assert.deepEqual(
          warm.png,
          await readFile(
            join(
              continuous.output,
              (await readdir(continuous.output)).filter((name) => name.endsWith('.png')).sort()[frame],
            ),
          ),
        );
      }
      let revision = session.status().revision;
      const editTimes = [];
      const editFrameTimes = [];
      const originalText = 'Preview state 0';
      for (let edit = 0; edit < 4; edit++) {
        const start = performance.now();
        const changed = await session.update(
          {
            type: 'set-overlay',
            trackId: track.id,
            clipId: 'state-0',
            properties: { text: edit === 3 ? originalText : `Edit ${edit}` },
          },
          { expectedRevision: revision },
        );
        revision = changed.revision;
        editTimes.push(performance.now() - start);
        const frameStart = performance.now();
        await session.frame(selected[edit]);
        editFrameTimes.push(performance.now() - frameStart);
      }
      const retainedBytesBeforeStress = session.status().bytes;
      const stressStart = performance.now();
      for (let request = 0; request < 100; request++) await session.frame(selected[request % selected.length]);
      const cancelStart = performance.now();
      for (let request = 0; request < 100; request++) {
        const controller = new AbortController();
        controller.abort();
        await assert.rejects(session.frame(selected[request % selected.length], { signal: controller.signal }));
      }
      const stressMs = performance.now() - stressStart;
      const cancelMs = performance.now() - cancelStart;
      const status = session.status();
      assert.equal(status.bytes, retainedBytesBeforeStress);
      assert.equal(status.hits, selected.length + editTimes.length + 100);
      const closeStart = performance.now();
      await session.close();
      const closeMs = performance.now() - closeStart;
      const warmPeakRssMiB = warmRss.stop();
      profileEvidence.cold.push({
        trial,
        continuousMs: coldMs,
        rangeRequestsMs: coldRangesMs,
        continuousPeakRssMiB: coldPeakRssMiB,
        rangePeakRssMiB,
        continuousFiles: coldFiles,
        framesRequested: selected.length,
      });
      profileEvidence.warm.push({
        trial,
        setupMs,
        firstAndRandomRequestMs: requests,
        editMs: editTimes,
        postEditFrameMs: editFrameTimes,
        stress100RequestsMs: stressMs,
        cancel100RequestsMs: cancelMs,
        totalMs:
          setupMs +
          requests.reduce((a, b) => a + b, 0) +
          editTimes.reduce((a, b) => a + b, 0) +
          editFrameTimes.reduce((a, b) => a + b, 0) +
          closeMs,
        captures: status.captures,
        hits: status.hits,
        retainedBytes: status.bytes,
        closeMs,
        peakRssMiB: warmPeakRssMiB,
      });
    }
    evidence.profiles.push(profileEvidence);
  }
  const output = `${JSON.stringify(evidence, null, 2)}\n`;
  if (process.env.AIVEE_PREVIEW_OUTPUT) await writeFile(process.env.AIVEE_PREVIEW_OUTPUT, output);
  process.stdout.write(output);
} finally {
  if (priorCache === undefined) delete process.env.HYPERFRAMES_CACHE_DIR;
  else process.env.HYPERFRAMES_CACHE_DIR = priorCache;
  await rm(root, { recursive: true, force: true });
}

function samplePeakRss() {
  let peakKiB = 0;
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
  return {
    stop() {
      clearInterval(timer);
      sample();
      return Math.round((peakKiB / 1024) * 100) / 100;
    },
  };
}
