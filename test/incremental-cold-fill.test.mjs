import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { createVideoProject } from '../src/project/create.mjs';
import { captureIncremental } from '../src/render/incremental-capture.mjs';

const PNG_1X1 = png1x1([16, 32, 48, 255]);

test('consolidates a fully cold 15-span, four-state static PNG fill and reports physical exposures', async (t) => {
  const fixture = makeFixture(t, { spanCount: 15, framesPerSpan: 120, stateCount: 4 });
  const calls = [];
  const commits = [];
  const store = createMemoryStore(fixture.root, commits);
  const context = createContext(fixture, { calls, store });
  const result = await captureIncremental(context, fixture.plan, store, { assertActive() {} });

  assert.equal(calls.length, 1);
  assert.deepEqual(
    calls[0],
    fixture.plan.spans.map((span) => span.start),
  );
  assert.deepEqual(
    commits,
    fixture.plan.spans.map((span) => span.start),
  );
  assert.equal(result.summary.cacheHits, 0);
  assert.equal(result.summary.cacheMisses, 15);
  assert.equal(result.summary.capturedFrames, 1800);
  assert.equal(result.summary.physicalExposures, 4);
  assert.equal(result.summary.expandedRepeatedFrames, 1796);
  assert.equal(readdirSync(result.stagedOutput).length, 1800);
});

test('retains three-span groups at cold-fill boundaries and for unsafe representative shapes', async (t) => {
  const cases = [
    { name: 'six spans', spanCount: 6, framesPerSpan: 1, stateCount: 4 },
    { name: 'more than fifteen spans', spanCount: 16, framesPerSpan: 1, stateCount: 4 },
    { name: 'more than 1800 frames', spanCount: 15, frameLengths: [...Array(14).fill(120), 121], stateCount: 4 },
    { name: 'more than four states', spanCount: 7, framesPerSpan: 1, stateCount: 5 },
    { name: 'overlapping text', spanCount: 7, framesPerSpan: 1, stateCount: 4, overlap: true },
    { name: 'duplicate representative clip ids', spanCount: 7, framesPerSpan: 1, stateCount: 4, duplicateIds: true },
    { name: 'refresh mode', spanCount: 7, framesPerSpan: 1, stateCount: 4, mode: 'refresh' },
  ];

  for (const item of cases) {
    const fixture = makeFixture(t, item);
    const calls = [];
    const store = createMemoryStore(fixture.root);
    let captured = false;
    const context = createContext(fixture, {
      calls,
      store,
      mode: item.mode ?? 'auto',
      onCaptureReturn() {
        captured = true;
      },
    });
    await assert.rejects(
      captureIncremental(context, fixture.plan, store, {
        assertActive() {
          if (captured) throw new Error('stop after first capture');
        },
      }),
      /stop after first capture/,
      item.name,
    );
    assert.equal(calls.length, 1, item.name);
    assert.equal(calls[0].length, 3, item.name);
  }
});

test('partial misses keep three-span batching instead of consolidating a cold fill', async (t) => {
  const fixture = makeFixture(t, { spanCount: 15, framesPerSpan: 1, stateCount: 4 });
  const cachedPath = join(fixture.root, 'cached.png');
  writeFileSync(cachedPath, PNG_1X1);
  const calls = [];
  let captured = false;
  const store = createMemoryStore(fixture.root, [], new Map([[fixture.plan.spans[0].key, [cachedPath]]]));
  const context = createContext(fixture, {
    calls,
    store,
    onCaptureReturn() {
      captured = true;
    },
  });

  await assert.rejects(
    captureIncremental(context, fixture.plan, store, {
      assertActive() {
        if (captured) throw new Error('stop after partial-miss capture');
      },
    }),
    /stop after partial-miss capture/,
  );
  assert.deepEqual(
    calls[0],
    fixture.plan.spans.slice(1, 4).map((span) => span.start),
  );
});

test('does not commit incomplete or incorrectly counted consolidated captures', async (t) => {
  for (const invalid of ['missing-span', 'wrong-exposure-count']) {
    const fixture = makeFixture(t, { spanCount: 7, framesPerSpan: 1, stateCount: 4 });
    let commits = 0;
    const store = createMemoryStore(fixture.root, [], undefined, () => {
      commits += 1;
    });
    const context = createContext(fixture, {
      calls: [],
      store,
      mutateCapture(result) {
        if (invalid === 'missing-span') result.filesBySpan.delete(fixture.plan.spans.at(-1).key);
        else result.physicalExposures += 1;
      },
    });

    await assert.rejects(
      captureIncremental(context, fixture.plan, store, { assertActive() {} }),
      (error) => error.incrementalCode === 'backend-mismatch',
      invalid,
    );
    assert.equal(commits, 0, invalid);
  }
});

test('an interruption before consolidated capture returns leaves every span missing for retry', async (t) => {
  const fixture = makeFixture(t, { spanCount: 7, framesPerSpan: 1, stateCount: 4 });
  const calls = [];
  const commits = [];
  const store = createMemoryStore(fixture.root, commits, undefined, undefined, true);
  let failFirstCapture = true;
  const context = createContext(fixture, {
    calls,
    store,
    failCapture() {
      if (!failFirstCapture) return false;
      failFirstCapture = false;
      return true;
    },
  });

  await assert.rejects(
    captureIncremental(context, fixture.plan, store, { assertActive() {} }),
    /interrupted before capture return/,
  );
  assert.equal(commits.length, 0);
  const recovered = await captureIncremental(context, fixture.plan, store, { assertActive() {} });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].length, 7);
  assert.equal(recovered.summary.cacheHits, 0);
  assert.equal(recovered.summary.cacheMisses, 7);
  assert.equal(recovered.summary.physicalExposures, 4);
  assert.equal(commits.length, 7);
});

test('restarts after one or fourteen commits from only completed cached spans', async (t) => {
  for (const committedBeforeAbort of [1, 14]) {
    const fixture = makeFixture(t, { spanCount: 15, framesPerSpan: 1, stateCount: 4 });
    const calls = [];
    const commits = [];
    let interrupted = false;
    let armed = true;
    const store = createMemoryStore(fixture.root, commits, undefined, undefined, true, (count) => {
      if (armed && count === committedBeforeAbort) interrupted = true;
    });
    const context = createContext(fixture, { calls, store });
    const control = {
      assertActive() {
        if (interrupted) throw new Error(`interrupted after ${committedBeforeAbort} commits`);
      },
    };

    await assert.rejects(
      captureIncremental(context, fixture.plan, store, control),
      new RegExp(`interrupted after ${committedBeforeAbort} commits`),
    );
    assert.equal(commits.length, committedBeforeAbort);
    assert.deepEqual(
      commits,
      fixture.plan.spans.slice(0, committedBeforeAbort).map((span) => span.start),
    );

    armed = false;
    interrupted = false;
    const firstRetryCall = calls.length;
    const recovered = await captureIncremental(context, fixture.plan, store, control);
    assert.equal(recovered.summary.cacheHits, committedBeforeAbort);
    assert.equal(recovered.summary.cacheMisses, 15 - committedBeforeAbort);
    assert.equal(recovered.summary.capturedFrames, 15 - committedBeforeAbort);
    assert.deepEqual(
      calls.slice(firstRetryCall).map((call) => call.length),
      Array.from({ length: Math.ceil((15 - committedBeforeAbort) / 3) }, (_, index) =>
        Math.min(3, 15 - committedBeforeAbort - index * 3),
      ),
    );
    assert.equal(readdirSync(recovered.stagedOutput).length, 15);
  }
});

test('an interrupted assembly reuses completed spans and captures no new representatives', async (t) => {
  const fixture = makeFixture(t, { spanCount: 7, framesPerSpan: 1, stateCount: 4 });
  const calls = [];
  const commits = [];
  let phase = 'capture';
  let assemblyChecks = 0;
  const store = createMemoryStore(fixture.root, commits, undefined, undefined, true, (count) => {
    if (count === 7) phase = 'assembly';
  });
  const context = createContext(fixture, { calls, store });
  const control = {
    assertActive() {
      if (phase === 'assembly' && ++assemblyChecks === 4) throw new Error('interrupted during assembly');
    },
  };

  await assert.rejects(captureIncremental(context, fixture.plan, store, control), /interrupted during assembly/);
  assert.equal(commits.length, 7);
  const captureCallsBeforeRetry = calls.length;
  phase = 'retry';
  const recovered = await captureIncremental(context, fixture.plan, store, { assertActive() {} });
  assert.equal(recovered.summary.cacheHits, 7);
  assert.equal(recovered.summary.cacheMisses, 0);
  assert.equal(calls.length, captureCallsBeforeRetry);
  assert.equal(readdirSync(recovered.stagedOutput).length, 7);
});

function makeFixture(t, options) {
  const root = mkdtempSync(join(tmpdir(), 'aivee-cold-static-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const lengths = options.frameLengths ?? Array(options.spanCount).fill(options.framesPerSpan);
  let start = 0;
  const spans = lengths.map((length, index) => {
    const end = start + length;
    const stateIndex = index % options.stateCount;
    const stateKey = `state-${stateIndex}`;
    const visibleClips =
      stateIndex === 0
        ? []
        : [
            {
              clipId: options.duplicateIds ? 'duplicate-title' : `title-${stateIndex}`,
              trackIndex: 2,
              trackKind: 'overlay',
              occurrence: 0,
              visual: { text: `static title ${stateIndex}` },
            },
          ];
    if (options.overlap && index === 1)
      visibleClips.push({
        clipId: 'second-title',
        trackIndex: 2,
        trackKind: 'overlay',
        occurrence: 1,
        visual: { text: 'overlap' },
      });
    const span = {
      start,
      end,
      readStart: start,
      readEnd: end,
      key: `span-${index}`,
      width: 1,
      height: 1,
      fps: { numerator: 30, denominator: 1 },
      staticRuns: [{ start, end, stateKey, visibleClips }],
    };
    start = end;
    return span;
  });
  const projectPath = createVideoProject(root, 'fixture', {
    width: 320,
    height: 180,
    fps: 30,
    durationSeconds: start / 30,
    backgroundColor: '#14283c',
  });
  const timeline = JSON.parse(readFileSync(join(projectPath, 'timeline.json'), 'utf8'));
  return {
    root,
    projectPath,
    timeline,
    plan: {
      revision: 'test-revision',
      jobKey: 'test-job',
      frameCount: options.frameCount ?? start,
      fps: { numerator: 30, denominator: 1 },
      spans,
    },
  };
}

function createContext(fixture, { calls, mode = 'auto', onCaptureReturn, mutateCapture, failCapture } = {}) {
  return {
    mode,
    projectPath: fixture.projectPath,
    timeline: fixture.timeline,
    outputPath: join(fixture.root, 'output'),
    runtimeDigest: 'test-runtime',
    async captureStaticGroup(spans, _plan, _snapshotProject, destination) {
      calls.push(spans.map((span) => span.start));
      if (failCapture?.()) throw new Error('interrupted before capture return');
      mkdirSync(destination, { recursive: true });
      const representatives = new Map();
      for (const span of spans) {
        for (const run of span.staticRuns) {
          if (representatives.has(run.stateKey)) continue;
          const file = join(destination, `${run.stateKey}.png`);
          writeFileSync(file, PNG_1X1);
          representatives.set(run.stateKey, file);
        }
      }
      const filesBySpan = new Map();
      let logicalFrames = 0;
      for (const span of spans) {
        const files = Array(span.end - span.start);
        for (const run of span.staticRuns) {
          for (let frame = run.start; frame < run.end; frame++)
            files[frame - span.start] = representatives.get(run.stateKey);
        }
        filesBySpan.set(span.key, files);
        logicalFrames += files.length;
      }
      const result = {
        filesBySpan,
        physicalExposures: representatives.size,
        expandedRepeatedFrames: logicalFrames - representatives.size,
      };
      mutateCapture?.(result);
      onCaptureReturn?.();
      return result;
    },
  };
}

function createMemoryStore(root, commitOrder = [], seededEntries, onCommit, persist = false, afterCommit) {
  const entries = seededEntries ?? new Map();
  return {
    async prune() {},
    async lookup(span) {
      const files = entries.get(span.key);
      return files ? { hit: true, frameCount: files.length, files } : { hit: false, reason: 'missing' };
    },
    async commit(span, files) {
      let stored = files;
      if (persist) {
        const directory = join(root, 'verified-cache', span.key);
        mkdirSync(directory, { recursive: true });
        stored = [];
        for (const [index, file] of files.entries()) {
          const target = join(directory, `${String(index).padStart(8, '0')}.png`);
          await copyFile(file, target);
          stored.push(target);
        }
      }
      entries.set(span.key, stored);
      commitOrder.push(span.start);
      afterCommit?.(commitOrder.length);
      onCommit?.();
      return { hit: true, files: stored, frameCount: stored.length };
    },
    async close() {},
  };
}

function png1x1(rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    signature,
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(Buffer.from([0, ...rgba]))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function pngChunk(type, data) {
  const name = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
