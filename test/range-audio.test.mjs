import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareRangeAudioTimeline } from '../src/timeline/range-audio.mjs';
import { renderTimelineRange } from '../src/timeline/render.mjs';

const source = {
  schemaVersion: 1,
  project: { id: 'range-audio', width: 320, height: 180, fps: 30, durationSeconds: 5 },
  assets: [
    { id: 'music-asset', path: 'assets/music.wav', type: 'audio', durationSeconds: 5 },
    { id: 'voice-asset', path: 'assets/voice.wav', type: 'audio', durationSeconds: 1 },
  ],
  tracks: [
    {
      id: 'music',
      kind: 'audio',
      order: 0,
      clips: [
        { id: 'music-bed', assetId: 'music-asset', sourceIn: 0, sourceOut: 5, timelineStart: 0, durationSeconds: 5 },
      ],
    },
    {
      id: 'voice',
      kind: 'audio',
      order: 1,
      clips: [
        { id: 'voice-line', assetId: 'voice-asset', sourceIn: 0, sourceOut: 1, timelineStart: 0, durationSeconds: 1 },
      ],
    },
  ],
  audioMix: {
    ducking: [{ sourceTrackId: 'voice', targetTrackId: 'music', attenuation: 0.5 }],
    sidechain: [{ sourceTrackId: 'voice', targetTrackId: 'music' }],
  },
};

function range({ music = true, voice = true, muted, disabled, solo } = {}) {
  return {
    ...structuredClone(source),
    tracks: [
      {
        ...structuredClone(source.tracks[0]),
        ...(muted === 'music' ? { muted: true } : {}),
        ...(solo === 'voice' ? { solo: true } : {}),
        clips: music
          ? [{ ...structuredClone(source.tracks[0].clips[0]), ...(disabled === 'music' ? { enabled: false } : {}) }]
          : [],
      },
      {
        ...structuredClone(source.tracks[1]),
        ...(muted === 'voice' ? { muted: true } : {}),
        ...(solo === 'music' ? { solo: true } : {}),
        clips: voice
          ? [{ ...structuredClone(source.tracks[1].clips[0]), ...(disabled === 'voice' ? { enabled: false } : {}) }]
          : [],
      },
    ],
  };
}

test('range mix diagnostics retain rules only when both tracks are active', () => {
  for (const [label, options, shouldKeep] of [
    ['source only', { music: false, voice: true }, false],
    ['target only', { music: true, voice: false }, false],
    ['neither', { music: false, voice: false }, false],
    ['both', { music: true, voice: true }, true],
  ]) {
    const extracted = range(options);
    const sourceSnapshot = structuredClone(source);
    const extractedSnapshot = structuredClone(extracted);
    const prepared = prepareRangeAudioTimeline(source, extracted, 0, 1);
    assert.deepEqual(source, sourceSnapshot, `${label} must not mutate the source timeline`);
    assert.deepEqual(extracted, extractedSnapshot, `${label} must not mutate the extracted timeline`);
    assert.equal(prepared.timeline.audioMix.sidechain.length, shouldKeep ? 1 : 0, label);
    assert.equal(prepared.timeline.audioMix.ducking.length, shouldKeep ? 1 : 0, label);
    assert.equal(prepared.diagnostics.status, 'approximate', label);
    assert.equal(prepared.diagnostics.skippedRuleCount, shouldKeep ? 0 : 2, label);
  }

  const duckingOnly = {
    ...structuredClone(source),
    audioMix: { ducking: [{ sourceTrackId: 'voice', targetTrackId: 'music', attenuation: 0.5 }] },
  };
  const duckingRange = range();
  duckingRange.audioMix = structuredClone(duckingOnly.audioMix);
  const exact = prepareRangeAudioTimeline(duckingOnly, duckingRange, 0, 1);
  assert.equal(exact.diagnostics.status, 'exact');
  assert.deepEqual(exact.diagnostics.limitations, []);
});

test('muted, disabled, and solo-excluded tracks are diagnosed with reasons', () => {
  const muted = prepareRangeAudioTimeline(source, range({ muted: 'voice' }), 1, 2);
  assert.equal(muted.diagnostics.skippedRules[0].inactive[0].reason, 'track-muted');

  const disabled = prepareRangeAudioTimeline(source, range({ disabled: 'voice' }), 1, 2);
  assert.equal(disabled.diagnostics.skippedRules[0].inactive[0].reason, 'no-enabled-clips-in-range');

  const solo = prepareRangeAudioTimeline(source, range({ solo: 'music' }), 1, 2);
  assert.equal(solo.diagnostics.skippedRules[0].inactive[0].reason, 'track-excluded-by-solo');
});

test('reports sidechain release windows, mastering context, and bounded skipped rules', () => {
  const afterRelease = prepareRangeAudioTimeline(source, range({ voice: false }), 1.1, 1.5);
  assert.equal(afterRelease.diagnostics.skippedRules[0].inactive[0].reason, 'no-enabled-clips-in-range');

  const masteredSource = { ...source, audioMastering: { integratedLoudnessLUFS: -16 } };
  const mastered = prepareRangeAudioTimeline(masteredSource, range(), 0, 1);
  assert.equal(mastered.diagnostics.silentAudioWindow, false);
  assert.ok(mastered.diagnostics.limitations.includes('mastering-reanalyzed-on-range'));
  assert.ok(mastered.diagnostics.limitations.includes('sidechain-compressor-context-is-range-local'));

  const silentMastered = prepareRangeAudioTimeline(masteredSource, range({ music: false, voice: false }), 2, 3);
  assert.equal(silentMastered.diagnostics.silentAudioWindow, true);
  assert.equal(silentMastered.timeline.audioMastering, undefined);
  assert.ok(silentMastered.diagnostics.limitations.includes('mastering-skipped-no-active-audio'));

  const manyRules = {
    ...source,
    audioMix: { sidechain: Array.from({ length: 40 }, () => ({ sourceTrackId: 'voice', targetTrackId: 'music' })) },
  };
  const bounded = prepareRangeAudioTimeline(manyRules, range({ music: false, voice: false }), 2, 3);
  assert.equal(bounded.diagnostics.skippedRuleCount, 40);
  assert.equal(bounded.diagnostics.skippedRules.length, 32);
  assert.equal(bounded.diagnostics.skippedRulesTruncated, true);
});

test('range render validates original mix references before slicing', () => {
  const invalid = structuredClone(source);
  invalid.audioMix.sidechain[0].targetTrackId = 'missing-track';
  assert.throws(
    () => renderTimelineRange('/not-a-project', invalid, 0, 1, '/tmp/range-invalid.mp4'),
    /Audio sidechain rule 1 must reference two different non-empty audio tracks/,
  );
});
