import assert from 'node:assert/strict';
import test from 'node:test';
import { planCapture } from '../src/render/incremental-plan.mjs';

const profile = { format: 'png-sequence', quality: 'draft', workers: 1 };

test('plans exact frame coverage and localizes static text dependencies to intersecting spans', () => {
  const timeline = makeTimeline(30, 360 / 30);
  timeline.tracks[2].clips.push(
    text('left', 0, 4),
    text('middle', 4, 4),
    text('right', 8, 4),
    text('local-title', 5, 20 / 30),
  );
  const plan = planCapture({
    timeline,
    renderSpec: profile,
    profile,
    dependencies: { environmentDigest: 'runtime-a' },
  });
  assert.equal(plan.eligible, true);
  assert.equal(plan.frameCount, 360);
  assert.deepEqual(
    plan.spans.map(({ start, end }) => [start, end]),
    [
      [0, 120],
      [120, 240],
      [240, 360],
    ],
  );

  const changed = structuredClone(timeline);
  changed.tracks[2].clips.find((clip) => clip.id === 'local-title').text = 'revised title';
  const updated = planCapture({
    timeline: changed,
    renderSpec: profile,
    profile,
    dependencies: { environmentDigest: 'runtime-a' },
  });
  assert.equal(updated.spans[0].key, plan.spans[0].key);
  assert.notEqual(updated.spans[1].key, plan.spans[1].key);
  assert.equal(updated.spans[2].key, plan.spans[2].key);

  const regeneratedIds = structuredClone(timeline);
  regeneratedIds.tracks[2].id = 'regenerated-track-id';
  for (const clip of regeneratedIds.tracks[2].clips) clip.id = `new-${clip.id}`;
  const stable = planCapture({
    timeline: regeneratedIds,
    renderSpec: profile,
    profile,
    dependencies: { environmentDigest: 'runtime-a' },
  });
  assert.deepEqual(
    stable.spans.map(({ key }) => key),
    plan.spans.map(({ key }) => key),
  );
});

test('uses rational frame indexes and refuses durations or visual dependencies outside the certified profile', () => {
  const timeline = makeTimeline('30000/1001', (360 * 1001) / 30000);
  timeline.tracks[2].clips.push(text('at-end', 0, (360 * 1001) / 30000));
  const plan = planCapture({
    timeline,
    renderSpec: profile,
    profile,
    dependencies: { environmentDigest: 'runtime-a' },
  });
  assert.equal(plan.eligible, true);
  assert.deepEqual(plan.fps, { numerator: 30000, denominator: 1001 });
  assert.equal(plan.spans.at(-1).end, 360);

  const unaligned = structuredClone(timeline);
  unaligned.project.durationSeconds += 0.0001;
  assert.equal(planCapture({ timeline: unaligned, renderSpec: profile, profile }).reason, 'non-frame-aligned-duration');

  const video = structuredClone(timeline);
  video.assets.push({ id: 'video', type: 'video', sha256: 'b'.repeat(64) });
  video.tracks[0].clips.push({ id: 'video', assetId: 'video', timelineStart: 0, durationSeconds: 1 });
  assert.equal(planCapture({ timeline: video, renderSpec: profile, profile }).reason, 'unsupported-visual');
});

test('keys images by resolved bytes and path, and invalidates all spans when the runtime changes', () => {
  const timeline = makeTimeline(30, 12);
  timeline.assets.push({ id: 'generated-asset-id', path: 'assets/card.png', type: 'image', sha256: 'a'.repeat(64) });
  timeline.tracks[0].clips.push({
    id: 'generated-clip-id',
    assetId: 'generated-asset-id',
    timelineStart: 0,
    durationSeconds: 12,
    sourceIn: 0,
    sourceOut: 12,
  });
  const plan = planCapture({
    timeline,
    renderSpec: profile,
    profile,
    dependencies: { environmentDigest: 'runtime-a' },
  });
  assert.equal(plan.eligible, true);

  const regeneratedIds = structuredClone(timeline);
  regeneratedIds.assets[0].id = 'different-generated-asset-id';
  regeneratedIds.tracks[0].clips[0].id = 'different-generated-clip-id';
  regeneratedIds.tracks[0].clips[0].assetId = regeneratedIds.assets[0].id;
  const stable = planCapture({
    timeline: regeneratedIds,
    renderSpec: profile,
    profile,
    dependencies: { environmentDigest: 'runtime-a' },
  });
  assert.deepEqual(
    stable.spans.map(({ key }) => key),
    plan.spans.map(({ key }) => key),
  );

  const changedAsset = structuredClone(timeline);
  changedAsset.assets[0].sha256 = 'b'.repeat(64);
  const changedBytes = planCapture({
    timeline: changedAsset,
    renderSpec: profile,
    profile,
    dependencies: { environmentDigest: 'runtime-a' },
  });
  assert.ok(changedBytes.spans.every((span, index) => span.key !== plan.spans[index].key));

  const changedRuntime = planCapture({
    timeline,
    renderSpec: profile,
    profile,
    dependencies: { environmentDigest: 'runtime-b' },
  });
  assert.ok(changedRuntime.spans.every((span, index) => span.key !== plan.spans[index].key));
});

test('falls back for audio, mastering, non-draft, multi-worker, and non-PNG profiles', () => {
  const timeline = makeTimeline(30, 1);
  assert.equal(
    planCapture({ timeline, renderSpec: profile, profile: { ...profile, workers: 2 } }).reason,
    'unsupported-profile',
  );
  assert.equal(
    planCapture({ timeline, renderSpec: profile, profile: { ...profile, format: 'mp4' } }).reason,
    'unsupported-profile',
  );
  assert.equal(
    planCapture({ timeline, renderSpec: profile, profile: { ...profile, quality: 'standard' } }).reason,
    'unsupported-profile',
  );
  timeline.tracks[1].clips.push({ id: 'sound', assetId: 'sound', timelineStart: 0, durationSeconds: 1 });
  assert.equal(planCapture({ timeline, renderSpec: profile, profile }).reason, 'unsupported-profile');
  timeline.tracks[1].clips = [];
  timeline.audioMastering = { enabled: true };
  assert.equal(planCapture({ timeline, renderSpec: profile, profile }).reason, 'unsupported-profile');
});

function makeTimeline(fps, durationSeconds) {
  return {
    schemaVersion: 1,
    project: { id: 'plan', width: 320, height: 180, fps, durationSeconds, backgroundColor: '#102030' },
    assets: [],
    tracks: [
      { id: 'video', kind: 'video', order: 0, clips: [] },
      { id: 'audio', kind: 'audio', order: 1, clips: [] },
      { id: 'text', kind: 'overlay', order: 2, clips: [] },
    ],
  };
}

function text(id, timelineStart, durationSeconds) {
  return {
    id,
    text: id,
    timelineStart,
    durationSeconds,
    x: 0.1,
    y: 0.1,
    width: 0.8,
    height: 0.2,
    fontSize: 20,
    fontFamily: 'DejaVu Sans',
    color: '#ffffff',
  };
}
