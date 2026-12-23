#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { editTimelineBatch, validateTimeline } from '../src/index.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const benchmarkRoot = join(root, 'benchmarks', 'token-efficiency');
const readJson = (name) => JSON.parse(readFileSync(join(benchmarkRoot, name), 'utf8'));

if (process.argv.length !== 3 || process.argv[2] !== '--dry-run') {
  process.stderr.write('Usage: node scripts/benchmark-token-efficiency.mjs --dry-run\n');
  process.exitCode = 2;
} else {
  const fixture = readJson('fixture.json');
  const prompts = readJson('prompts.json');
  const baseline = readJson('baseline.json');
  const record = readJson('run-record.template.json');

  validateTimeline(fixture);
  assert.deepEqual(
    prompts.map(({ id }) => id),
    ['01-move-trim', '02-caption', '03-bgm', '04-logo', '05-multitrack'],
  );
  assert.ok(baseline.aivee.instructions && baseline.gui.instructions);
  assert.ok(baseline.gui.instructions.includes('Do not use scripting'));
  assert.equal(record.outcome, 'not-run');

  const edits = [
    [
      { type: 'move', trackId: 'camera-track', clipId: 'camera-two', timelineStart: 4 },
      { type: 'trim', trackId: 'camera-track', clipId: 'camera-two', sourceIn: 4, sourceOut: 8 },
    ],
    [{ type: 'set-overlay', trackId: 'caption-track', clipId: 'opening-caption', properties: { text: 'AIVEE Reel' } }],
    [{ type: 'set-track-state', trackId: 'music-track', state: { volume: 0.65 } }],
    [
      {
        type: 'set-overlay',
        trackId: 'logo-track',
        clipId: 'brand-logo',
        properties: { composition: 'compositions/logo-new.html' },
      },
    ],
    [
      { type: 'move', trackId: 'camera-track', clipId: 'camera-one', timelineStart: 0.5 },
      { type: 'set-overlay', trackId: 'caption-track', clipId: 'opening-caption', properties: { y: 0.25 } },
      { type: 'set-track-state', trackId: 'music-track', state: { volume: 0.7 } },
      {
        type: 'set-overlay',
        trackId: 'logo-track',
        clipId: 'brand-logo',
        properties: { composition: 'compositions/logo-old.html' },
      },
    ],
  ];
  let result = structuredClone(fixture);
  for (let index = 0; index < edits.length; index += 1) {
    result = editTimelineBatch(result, edits[index]);
    validateTimeline(result);
    if (index === 0) {
      const clip = result.tracks[0].clips.find(({ id }) => id === 'camera-two');
      assert.deepEqual(
        {
          timelineStart: clip.timelineStart,
          sourceIn: clip.sourceIn,
          sourceOut: clip.sourceOut,
          durationSeconds: clip.durationSeconds,
        },
        { timelineStart: 4, sourceIn: 4, sourceOut: 8, durationSeconds: 4 },
      );
    }
    if (index === 1) assert.equal(result.tracks[2].clips[0].text, 'AIVEE Reel');
    if (index === 2) assert.equal(result.tracks[1].volume, 0.65);
    if (index === 3) assert.equal(result.tracks[3].clips[0].composition, 'compositions/logo-new.html');
    if (index === 4) {
      assert.equal(result.tracks[0].clips[0].timelineStart, 0.5);
      assert.equal(result.tracks[2].clips[0].text, 'AIVEE Reel');
      assert.equal(result.tracks[2].clips[0].y, 0.25);
      assert.equal(result.tracks[1].volume, 0.7);
      assert.equal(result.tracks[3].clips[0].composition, 'compositions/logo-old.html');
    }
  }

  process.stdout.write(
    `Dry-run passed: ${edits.length} deterministic fixture cases; no model calls, renders, or benchmark metrics.\n`,
  );
}
