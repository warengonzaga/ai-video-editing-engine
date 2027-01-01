import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { createVideoProject } from '../src/project/create.mjs';
import { captureIncremental } from '../src/render/incremental-capture.mjs';
import { openStore } from '../src/render/incremental-store.mjs';

const PNG_1X1 = png1x1([16, 32, 48, 255]);

test('unsafe project snapshot inputs keep the established unsupported-profile result', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'aive-incremental-snapshot-fallback-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const projectPath = createVideoProject(root, 'snapshot-fallback', {
    width: 320,
    height: 180,
    fps: 30,
    durationSeconds: 1 / 30,
    backgroundColor: '#14283c',
  });
  const timeline = JSON.parse(readFileSync(join(projectPath, 'timeline.json'), 'utf8'));
  rmSync(join(projectPath, 'meta.json'));
  mkdirSync(join(projectPath, 'meta.json'));
  const store = await openStore(join(projectPath, 'renders', '.aivee-cache', 'v1'));
  try {
    await assert.rejects(
      captureIncremental(
        {
          mode: 'auto',
          projectPath,
          timeline,
          outputPath: join(root, 'output'),
          runtimeDigest: 'runtime',
          async captureWindow() {
            throw new Error('capture should not start for an unsafe project file');
          },
        },
        {
          revision: 'revision',
          jobKey: 'job',
          frameCount: 1,
          fps: { numerator: 30, denominator: 1 },
          spans: [{ start: 0, end: 1, readStart: 0, readEnd: 1, key: 'a'.repeat(64) }],
        },
        store,
        { assertActive() {} },
      ),
      (error) => error.incrementalCode === 'unsupported-profile',
    );
  } finally {
    await store.close();
  }
});

test('an interrupted second span resumes from the first committed span', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'aive-incremental-resume-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const projectPath = createVideoProject(root, 'resume-fixture', {
    width: 320,
    height: 180,
    fps: 30,
    durationSeconds: 4 / 30,
    backgroundColor: '#14283c',
  });
  const timeline = JSON.parse(readFileSync(join(projectPath, 'timeline.json'), 'utf8'));
  const plan = {
    revision: 'revision',
    jobKey: 'job',
    frameCount: 4,
    fps: { numerator: 30, denominator: 1 },
    spans: [
      {
        start: 0,
        end: 2,
        readStart: 0,
        readEnd: 2,
        key: 'a'.repeat(64),
        width: 1,
        height: 1,
        fps: { numerator: 30, denominator: 1 },
      },
      {
        start: 2,
        end: 4,
        readStart: 2,
        readEnd: 4,
        key: 'b'.repeat(64),
        width: 1,
        height: 1,
        fps: { numerator: 30, denominator: 1 },
      },
    ],
  };
  const cacheRoot = join(projectPath, 'renders', '.aivee-cache', 'v1');
  const outputPath = join(root, 'recovered');
  const control = { assertActive() {} };
  const makeContext = (captureWindow, mode = 'auto') => ({
    mode,
    projectPath,
    timeline,
    outputPath,
    runtimeDigest: 'runtime',
    captureWindow,
  });

  const firstStore = await openStore(cacheRoot);
  let firstSpanCaptured = 0;
  let secondSpanCaptured = 0;
  try {
    await assert.rejects(
      captureIncremental(
        makeContext(async (span, destination) => {
          if (span.start === 2) {
            secondSpanCaptured += 1;
            throw new Error('simulated interruption');
          }
          firstSpanCaptured += 1;
          return writeFrames(destination, 2);
        }),
        plan,
        firstStore,
        control,
      ),
      /simulated interruption/,
    );
  } finally {
    await firstStore.close();
  }
  assert.equal(firstSpanCaptured, 1);
  assert.equal(secondSpanCaptured, 1);

  const retryStore = await openStore(cacheRoot);
  try {
    let resumedFirstSpan = 0;
    let retriedSecondSpan = 0;
    const recovered = await captureIncremental(
      makeContext(async (_span, destination) => {
        if (_span.start === 0) resumedFirstSpan += 1;
        else retriedSecondSpan += 1;
        return writeFrames(destination, 2);
      }),
      plan,
      retryStore,
      control,
    );
    assert.equal(resumedFirstSpan, 0);
    assert.equal(retriedSecondSpan, 1);
    assert.equal(recovered.summary.cacheHits, 1);
    assert.equal(recovered.summary.cacheMisses, 1);
    assert.equal(recovered.summary.reusedFrames, 2);
    assert.equal(recovered.summary.capturedFrames, 2);
    assert.equal(readdirSync(recovered.stagedOutput).length, 4);
    await rmSync(join(root, 'recovered'), { recursive: true, force: true });
    await rmSync(recovered.stagedOutput, { recursive: true, force: true });
  } finally {
    await retryStore.close();
  }
});

test('static representative batches retain an earlier committed span after interruption', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'aive-static-resume-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const projectPath = createVideoProject(root, 'static-resume-fixture', {
    width: 320,
    height: 180,
    fps: 30,
    durationSeconds: 4 / 30,
    backgroundColor: '#14283c',
  });
  const timeline = JSON.parse(readFileSync(join(projectPath, 'timeline.json'), 'utf8'));
  const span = (start, end, key) => ({
    start,
    end,
    readStart: start,
    readEnd: end,
    key: key.repeat(64),
    width: 1,
    height: 1,
    fps: { numerator: 30, denominator: 1 },
    staticRuns: [{ start, end, stateKey: key.repeat(64), visibleClips: [] }],
  });
  const plan = {
    revision: 'static-revision',
    jobKey: 'static-job',
    frameCount: 4,
    fps: { numerator: 30, denominator: 1 },
    spans: [span(0, 2, 'c'), span(2, 4, 'd')],
  };
  const cacheRoot = join(projectPath, 'renders', '.aivee-cache', 'v1');
  const outputPath = join(root, 'static-recovered');
  let interrupted = false;
  let commits = 0;
  const control = {
    assertActive() {
      if (interrupted) throw new Error('simulated interruption after first static commit');
    },
  };
  const createContext = () => ({
    mode: 'auto',
    projectPath,
    timeline,
    outputPath,
    runtimeDigest: 'static-runtime',
    async captureStaticGroup(spans, _plan, _snapshotProject, destination) {
      const filesBySpan = new Map();
      for (const current of spans)
        filesBySpan.set(current.key, (await writeFrames(join(destination, current.key), 2)).files);
      return {
        filesBySpan,
        physicalExposures: spans.length,
        expandedRepeatedFrames: spans.reduce((sum, current) => sum + current.end - current.start - 1, 0),
      };
    },
  });

  const cacheStore = await openStore(cacheRoot);
  const interruptedStore = {
    lookup: cacheStore.lookup,
    prune: cacheStore.prune,
    close: cacheStore.close,
    async commit(...args) {
      const result = await cacheStore.commit(...args);
      commits += 1;
      if (commits === 1) interrupted = true;
      return result;
    },
  };
  try {
    await assert.rejects(
      captureIncremental(createContext(plan), plan, interruptedStore, control),
      /simulated interruption after first static commit/,
    );
  } finally {
    await cacheStore.close();
  }
  assert.equal(commits, 1);

  const retryStore = await openStore(cacheRoot);
  try {
    const recovered = await captureIncremental(createContext(plan), plan, retryStore, { assertActive() {} });
    assert.equal(recovered.summary.cacheHits, 1);
    assert.equal(recovered.summary.cacheMisses, 1);
    assert.equal(recovered.summary.capturedFrames, 2);
    assert.equal(recovered.summary.physicalExposures, 1);
    assert.equal(recovered.summary.expandedRepeatedFrames, 1);
    assert.equal(readdirSync(recovered.stagedOutput).length, 4);
    await rmSync(recovered.stagedOutput, { recursive: true, force: true });
  } finally {
    await retryStore.close();
  }
});

async function writeFrames(destination, count) {
  await mkdir(destination, { recursive: true });
  const files = [];
  for (let index = 0; index < count; index++) {
    const path = join(destination, `${String(index + 1).padStart(8, '0')}.png`);
    writeFileSync(path, PNG_1X1);
    files.push(path);
  }
  return { files };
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
