import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  alignCanvasBounds,
  createCanvasLayout,
  distributeCanvasBounds,
  inspectCanvasLayout,
  snapCanvasBounds,
} from '../src/index.mjs';

const cliPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.mjs');

function object(id, x, y, width = 0.1, height = 0.1, fields = {}) {
  return { id, text: id, x, y, width, height, timelineStart: 0, durationSeconds: 2, ...fields };
}

function timeline({ width = 1000, height = 500, fps = 30, durationSeconds = 2, clips = [object('a', 0, 0)] } = {}) {
  return {
    schemaVersion: 1,
    project: { id: 'layout-fixture', width, height, fps, durationSeconds },
    assets: [],
    tracks: [{ id: 'visuals', kind: 'overlay', order: 0, allowOverlap: true, clips }],
  };
}

test('creates deterministic row, column, spacing, margin and gutter guides across canvas sizes', () => {
  const wide = createCanvasLayout({ width: 1200, height: 800, columns: 3, rows: 2, margin: 40, gutter: 20 });
  assert.deepEqual(wide.guides.x, [40, 420, 800, 1160]);
  assert.deepEqual(wide.guides.y, [40, 410, 760]);
  const compact = createCanvasLayout({ width: 600, height: 400, columns: 3, rows: 2, margin: 20, gutter: 10 });
  assert.deepEqual(
    compact.guides.x.map((value) => value / 600),
    wide.guides.x.map((value) => value / 1200),
  );
  const portrait = createCanvasLayout({
    width: 800,
    height: 1200,
    spacingX: 160,
    spacingY: 300,
    margin: { left: 20, right: 20, top: 40, bottom: 40 },
    gutter: { x: 20, y: 30 },
  });
  assert.equal(portrait.columns, 4);
  assert.equal(portrait.rows, 3);
  assert.throws(
    () => createCanvasLayout({ width: 100, height: 100, columns: 2, spacingX: 10 }),
    /Specify columns or spacingX/,
  );
  assert.throws(
    () => createCanvasLayout({ width: 100, height: 100, rows: 4, gutter: { x: 0, y: 40 } }),
    /leave no usable cell/,
  );
});

test('aligns, distributes and snaps bounds without mutating inputs', () => {
  const source = [object('left', 0.1, 0.2, 0.1), object('right', 0.6, 0.4, 0.2)];
  const snapshot = structuredClone(source);
  assert.deepEqual(
    alignCanvasBounds(source, { horizontal: 'center' }).map((item) => item.x),
    [0.4, 0.35],
  );
  const distributed = distributeCanvasBounds(
    [object('a', 0.1, 0.2), object('b', 0.4, 0.2), object('c', 0.8, 0.2)],
    'horizontal',
  );
  assert.deepEqual(
    distributed.map((item) => Number(item.x.toFixed(6))),
    [0.1, 0.45, 0.8],
  );
  const layout = createCanvasLayout({ width: 1000, height: 500, columns: 4, rows: 2 });
  assert.equal(snapCanvasBounds(object('snap', 0.24, 0.26), layout).x, 0.25);
  assert.deepEqual(source, snapshot);
});

test('reports explicitly constrained grid and equal-spacing violations while preserving exceptions', () => {
  const input = timeline({
    clips: [object('on-grid', 0, 0), object('off-grid', 0.23, 0), object('exception', 0.17, 0)],
  });
  const report = inspectCanvasLayout(input, {
    layout: { columns: 4, rows: 2 },
    constraints: [
      { type: 'grid', clipIds: ['on-grid', 'off-grid', 'exception'], exceptions: ['exception'], tolerancePixels: 0 },
    ],
  });
  assert.equal(report.passed, false);
  assert.deepEqual(
    report.diagnostics.map(({ code, clipId }) => [code, clipId]),
    [['off-grid-x', 'off-grid']],
  );
  const distribution = inspectCanvasLayout(
    timeline({ clips: [object('a', 0.1, 0), object('b', 0.4, 0), object('c', 0.8, 0)] }),
    {
      constraints: [{ type: 'distribution', axis: 'horizontal', clipIds: ['a', 'b', 'c'], tolerancePixels: 0 }],
    },
  );
  assert.deepEqual(
    distribution.diagnostics.map(({ code, clipId }) => [code, clipId]),
    [['unequal-spacing', 'c']],
  );
  assert.throws(
    () =>
      inspectCanvasLayout(timeline({ clips: [object('a', 0, 0), object('b', 0.2, 0)] }), {
        constraints: [{ type: 'align', axis: 'horizontal', edge: 'left', clipIds: ['a', 'b'], exceptions: ['b'] }],
      }),
    /too few non-exempt clip ids/,
  );
});

test('checks animation only at explicitly requested local times', () => {
  const moving = object('moving', 0, 0, 0.2, 0.2, {
    keyframes: [
      { time: 0, properties: { x: 0 } },
      { time: 1, properties: { x: 0.5 } },
    ],
  });
  const input = timeline({ clips: [moving] });
  const report = inspectCanvasLayout(input, {
    layout: { columns: 2, rows: 2 },
    constraints: [{ type: 'grid', clipIds: ['moving'], sampleTimes: [0, 0.5, 1], tolerancePixels: 0 }],
  });
  assert.deepEqual(
    report.diagnostics.map(({ sampleTime }) => sampleTime),
    [0.5],
  );
  assert.equal(input.tracks[0].clips[0].keyframes[1].properties.x, 0.5);
});

test('checks simultaneously active animated clips at project frames', () => {
  const keyframes = [
    { time: 0, properties: { x: 0.2 } },
    { time: 2, properties: { x: 0.4 } },
  ];
  const input = timeline({
    width: 1080,
    height: 1920,
    durationSeconds: 4,
    clips: [
      object('a', 0.2, 0.1, 0.1, 0.1, { keyframes }),
      object('b', 0.2, 0.3, 0.1, 0.1, { timelineStart: 1, keyframes }),
    ],
  });
  const before = structuredClone(input);
  const constraint = { type: 'align', axis: 'horizontal', edge: 'left', clipIds: ['a', 'b'] };
  assert.equal(inspectCanvasLayout(input, { constraints: [{ ...constraint, sampleTimes: [0.5] }] }).passed, true);
  const report = inspectCanvasLayout(input, { constraints: [{ ...constraint, projectFrames: [0, 30, 45, 90] }] });
  assert.equal(report.passed, false);
  assert.deepEqual(
    report.projectFrameSamples.map(({ projectFrame, status }) => [projectFrame, status]),
    [
      [0, 'not-applicable'],
      [30, 'checked'],
      [45, 'checked'],
      [90, 'not-applicable'],
    ],
  );
  const violation = report.diagnostics.find(({ projectFrame }) => projectFrame === 45);
  assert.equal(violation.clipId, 'b');
  assert(Math.abs(violation.deltaPixels + 108) < 1e-6);
  assert.deepEqual(input, before);
});

test('project frame coverage is explicit for aligned, inactive and unsupported subjects', () => {
  const constraint = { type: 'align', axis: 'horizontal', edge: 'left', clipIds: ['a', 'b'], projectFrames: [15] };
  const first = object('a', 0.2, 0.1);
  const second = object('b', 0.2, 0.3);
  const verify = (clips) => inspectCanvasLayout(timeline({ clips }), { constraints: [constraint] });
  assert.equal(verify([first, second]).passed, true);
  for (const inactive of [
    { enabled: false },
    { timelineStart: 1, durationSeconds: 1 },
    { keyframes: [{ time: 0, properties: { opacity: 0 } }] },
  ]) {
    const report = verify([first, { ...second, ...inactive }]);
    assert.equal(report.passed, null);
    assert.equal(report.projectFrameSamples[0].status, 'not-applicable');
    assert.deepEqual(report.diagnostics, []);
  }
  const composition = { ...second, composition: 'nested' };
  delete composition.text;
  const unsupported = verify([first, composition]);
  assert.equal(unsupported.passed, null);
  assert.equal(unsupported.projectFrameSamples[0].status, 'unsupported');
  assert.deepEqual(unsupported.projectFrameSamples[0].unsupportedClipIds, ['b']);
});

test('project frame grid and distribution exclude non-visible tracks and exempt layers', () => {
  const input = timeline({
    clips: [object('a', 0, 0), object('b', 0.25, 0), object('c', 0.65, 0), object('exception', 0.91, 0, 0.09)],
  });
  input.tracks.push({ id: 'hidden', kind: 'overlay', visible: false, order: 1, clips: [object('hidden', 0.17, 0)] });
  const report = inspectCanvasLayout(input, {
    layout: { columns: 4, rows: 2 },
    constraints: [
      { type: 'grid', clipIds: ['a', 'b', 'c', 'hidden'], projectFrames: [10] },
      {
        type: 'distribution',
        axis: 'horizontal',
        clipIds: ['a', 'b', 'c', 'exception'],
        exceptions: ['exception'],
        projectFrames: [10],
      },
    ],
  });
  assert.equal(report.passed, false);
  assert.deepEqual(
    report.projectFrameSamples.map(({ clipIds }) => clipIds),
    [
      ['a', 'b', 'c'],
      ['a', 'b', 'c'],
    ],
  );
  assert.deepEqual(
    report.diagnostics.map(({ code, clipId, projectFrame }) => [code, clipId, projectFrame]),
    [
      ['off-grid-x', 'c', 10],
      ['unequal-spacing', 'c', 10],
    ],
  );
});

test('project frames support rational rates and reject invalid or mixed sample clocks', () => {
  const input = timeline({ fps: '30000/1001', clips: [object('a', 0.2, 0.1), object('b', 0.3, 0.3)] });
  const constraint = { type: 'align', axis: 'horizontal', edge: 'left', clipIds: ['a', 'b'] };
  const report = inspectCanvasLayout(input, { constraints: [{ ...constraint, projectFrames: [30] }] });
  assert(Math.abs(report.projectFrameSamples[0].timeSeconds - 1.001) < 1e-9);
  assert.equal(report.diagnostics[0].projectFrame, 30);
  for (const projectFrames of [[], [0, 0], [0.5], [-1], [60]]) {
    assert.throws(
      () => inspectCanvasLayout(input, { constraints: [{ ...constraint, projectFrames }] }),
      /projectFrames/,
    );
  }
  assert.throws(
    () => inspectCanvasLayout(input, { constraints: [{ ...constraint, projectFrames: [0], sampleTimes: [0] }] }),
    /cannot combine/,
  );
});

test('measures grid tolerance in project pixels', () => {
  const report = inspectCanvasLayout(timeline({ clips: [object('off-grid', 0.23, 0)] }), {
    layout: { width: 20, height: 20, columns: 4, rows: 2 },
    constraints: [{ type: 'grid', clipIds: ['off-grid'] }],
  });
  assert.equal(report.layout.width, report.frame.width);
  assert.equal(report.layout.height, report.frame.height);
  assert.equal(report.passed, false);
  assert(Math.abs(report.diagnostics[0].deltaPixels - 20) < 0.000001);
});

test('requires unambiguous ids only for clips a constraint checks', () => {
  const input = timeline({ clips: [object('title', 0, 0), object('shared', 0, 0)] });
  input.tracks.push({ id: 'second', kind: 'overlay', order: 1, clips: [object('shared', 0.1, 0.1)] });
  const constraint = { type: 'grid', clipIds: ['title'] };
  assert.equal(inspectCanvasLayout(input, { constraints: [constraint] }).passed, true);
  constraint.clipIds.push('shared');
  assert.throws(() => inspectCanvasLayout(input, { constraints: [constraint] }), /clip id shared is ambiguous/);
  assert.equal(inspectCanvasLayout(input, { constraints: [{ ...constraint, exceptions: ['shared'] }] }).passed, true);
});

test('reports bounds that cannot fit any interior guide instead of failing QA', () => {
  const report = inspectCanvasLayout(timeline({ clips: [object('full-frame', 0, 0, 1, 1)] }), {
    layout: { columns: 2, rows: 2, margin: 40 },
    constraints: [{ type: 'grid', clipIds: ['full-frame'], tolerancePixels: 0 }],
  });
  assert.equal(report.passed, false);
  assert.equal(report.diagnostics[0].code, 'no-grid-guide');
});

test('CLI emits machine-readable QA and never edits the timeline', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-canvas-layout-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = timeline({ clips: [object('off-grid', 0.23, 0)] });
  const timelinePath = join(root, 'timeline.json');
  const optionsPath = join(root, 'layout.json');
  writeFileSync(timelinePath, `${JSON.stringify(input, null, 2)}\n`);
  writeFileSync(
    optionsPath,
    JSON.stringify({
      layout: { columns: 4, rows: 2 },
      constraints: [{ type: 'grid', clipIds: ['off-grid'], tolerancePixels: 0 }],
    }),
  );
  const before = readFileSync(timelinePath, 'utf8');
  const result = spawnSync(process.execPath, [cliPath, 'qa', 'layout', timelinePath, optionsPath], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.kind, 'canvas-layout');
  assert.equal(report.passed, false);
  assert.equal(report.diagnostics[0].clipId, 'off-grid');
  assert.equal(readFileSync(timelinePath, 'utf8'), before);
});

test('CLI project frame QA rejects incomplete coverage without writing input', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-frame-layout-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const timelinePath = join(root, 'timeline.json');
  const optionsPath = join(root, 'layout.json');
  const input = timeline({ clips: [object('a', 0.2, 0.1), object('b', 0.3, 0.3, 0.1, 0.1, { enabled: false })] });
  const original = JSON.stringify(input);
  writeFileSync(timelinePath, original);
  writeFileSync(
    optionsPath,
    JSON.stringify({
      constraints: [{ type: 'align', axis: 'horizontal', edge: 'left', clipIds: ['a', 'b'], projectFrames: [15] }],
    }),
  );
  const result = spawnSync(process.execPath, [cliPath, 'qa', 'layout', timelinePath, optionsPath], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.passed, null);
  assert.equal(report.projectFrameSamples[0].status, 'not-applicable');
  assert.equal(readFileSync(timelinePath, 'utf8'), original);
});

test('preflight reports scoped placement, spacing, duration and motion at exact frames', (t) => {
  const source = timeline({
    clips: [
      object('moving', 0.01, 0.1, 0.2, 0.5, {
        keyframes: [
          { time: 0, properties: { x: 0.01, rotationDegrees: 0 } },
          { time: 1 / 30, properties: { x: 0.79, rotationDegrees: 45 } },
        ],
      }),
      object('nearby', 0.16, 0.1),
      object('flash', 0.4, 0.4, 0.1, 0.1, { timelineStart: 1 / 30, durationSeconds: 2 / 30 }),
    ],
  });
  const pair = { clipIds: ['moving', 'nearby'], projectFrames: [0] };
  const constraints = [
    { type: 'bounds', clipIds: ['moving'], projectFrames: [0, 1], minPixels: 20 },
    { type: 'overlap', ...pair, severity: 'warning' },
    { type: 'spacing', ...pair, axis: 'horizontal', minPixels: 10 },
    { type: 'motion', clipIds: ['moving'], projectFrames: [1], maxPixelsPerFrame: 40 },
    { type: 'short-lived', clipIds: ['flash'], projectFrames: [1, 2], minFrames: 3 },
  ];
  const before = structuredClone(source);
  const report = inspectCanvasLayout(source, { constraints });
  assert.equal(report.passed, false);
  assert.deepEqual(
    report.diagnostics.map(({ code, projectFrame }) => [code, projectFrame]),
    [
      ['insufficient-padding', 0],
      ['canvas-overflow', 1],
      ['overlap', 0],
      ['insufficient-spacing', 0],
      ['motion-discontinuity', 1],
      ['short-lived-layer', 1],
    ],
  );
  assert.equal(report.diagnostics[4].previousFrame, 0);
  assert.equal(report.diagnostics[5].endFrameExclusive, 3);
  assert.deepEqual(
    report.diagnostics[2].layers.map(({ clipId }) => clipId),
    ['moving', 'nearby'],
  );
  assert.deepEqual(source, before);

  const root = mkdtempSync(join(tmpdir(), 'aivee-preflight-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const timelinePath = join(root, 'timeline.json');
  const optionsPath = join(root, 'options.json');
  const original = JSON.stringify(source);
  writeFileSync(timelinePath, original);
  writeFileSync(optionsPath, JSON.stringify({ constraints }));
  const cli = spawnSync(process.execPath, [cliPath, 'qa', 'layout', timelinePath, optionsPath], { encoding: 'utf8' });
  assert.equal(cli.status, 1, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout), report);
  assert.equal(readFileSync(timelinePath, 'utf8'), original);

  assert.equal(inspectCanvasLayout(source, { constraints: [constraints[1]] }).passed, true);
  const exempt = inspectCanvasLayout(source, {
    constraints: [
      { ...constraints[1], intentionalOverlap: true },
      { ...constraints[3], expectedCuts: [1] },
    ],
  });
  assert.equal(exempt.passed, true);
  assert.deepEqual(exempt.diagnostics, []);
  assert.deepEqual(
    exempt.projectFrameSamples.map(({ reason }) => reason),
    ['intentional-overlap', 'expected-cut'],
  );
});

test('overlap tolerance uses the actual intersection of a contained rectangle', () => {
  const input = timeline({
    clips: [object('outer', 0.1, 0.1, 0.5, 0.5), object('inner', 0.2, 0.2, 0.01, 0.02)],
  });
  const rule = { type: 'overlap', clipIds: ['outer', 'inner'], projectFrames: [0] };
  const result = inspectCanvasLayout(input, { constraints: [rule] });
  assert.equal(result.passed, false);
  assert(Math.abs(result.diagnostics[0].overlapPixels.width - 10) < 1e-8);
  assert(Math.abs(result.diagnostics[0].overlapPixels.height - 10) < 1e-8);
  assert.equal(inspectCanvasLayout(input, { constraints: [{ ...rule, tolerancePixels: 11 }] }).passed, true);
});

test('CLI capabilities and guide describe the layout clocks, preflight rules and bounds', () => {
  const run = (command) => {
    const result = spawnSync(process.execPath, [cliPath, command], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const { layout, flicker, safeZone } = JSON.parse(run('capabilities')).media.regionQuality;
  assert.equal(layout.available, true);
  assert.equal(layout.schemaVersion, 1);
  assert.deepEqual(layout.staticAndClipLocalRules, ['grid', 'align', 'distribution']);
  assert.deepEqual(layout.projectFrameRules, [
    'grid',
    'align',
    'distribution',
    'bounds',
    'overlap',
    'spacing',
    'short-lived',
    'motion',
  ]);
  assert.deepEqual(layout.unsupportedProjectFrameSubjects, ['composition', 'scene3d']);
  assert.equal(layout.maxProjectFramesPerConstraint, 18_000);
  assert.equal(layout.maxPreflightClipFrameSamples, 18_000);
  assert.equal(layout.maxShortLivedThresholdFrames, 120);
  assert.equal(layout.expectedCutsRule, 'motion');
  assert.equal(layout.intentionalOverlapRule, 'overlap');
  assert.equal(typeof flicker.available, 'boolean');
  assert.equal(safeZone.defaultPreset, 'title-safe');

  const guide = run('guide');
  for (const field of [
    'projectFrames',
    'sampleTimes',
    'short-lived',
    'expectedCuts',
    'intentionalOverlap',
    '18,000',
    'passed: null',
  ])
    assert(guide.includes(field), `Guide is missing ${field}`);
});
