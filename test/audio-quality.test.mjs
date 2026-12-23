import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectAudioQuality } from '../src/qa/audio-quality.mjs';

const cliPath = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result;
}

function makeFixtures(root) {
  const source = join(root, 'source.wav');
  const aac = join(root, 'delivery.m4a');
  const flac = join(root, 'delivery.flac');
  const silent = join(root, 'silent.wav');
  const clipped = join(root, 'clipped.wav');
  const short = join(root, 'short.wav');
  const offset = join(root, 'offset.mp4');
  run('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=110:sample_rate=48000:duration=3',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=900:sample_rate=48000:duration=3',
    '-filter_complex',
    '[0:a]volume=0.7[music];[1:a]volume=0.4[voice];[music][voice]sidechaincompress=threshold=0.05:ratio=8:attack=10:release=150[ducked]',
    '-map',
    '[ducked]',
    '-c:a',
    'pcm_s24le',
    source,
  ]);
  run('ffmpeg', ['-nostdin', '-v', 'error', '-i', source, '-c:a', 'aac', '-b:a', '192k', aac]);
  run('ffmpeg', ['-nostdin', '-v', 'error', '-i', source, '-c:a', 'flac', flac]);
  run('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=48000:cl=stereo:d=2',
    '-c:a',
    'pcm_s16le',
    silent,
  ]);
  run('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=997:sample_rate=48000:duration=3',
    '-af',
    'volume=12',
    '-c:a',
    'pcm_s16le',
    clipped,
  ]);
  run('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=997:sample_rate=48000:duration=0.1',
    '-c:a',
    'pcm_s16le',
    short,
  ]);
  run('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=160x90:r=24:d=3',
    '-itsoffset',
    '0.25',
    '-i',
    source,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:v',
    'mpeg4',
    '-c:a',
    'aac',
    '-shortest',
    offset,
  ]);
  return { source, aac, flac, silent, clipped, short, offset };
}

test('measures encoded audio streams, exposes target violations, and leaves files untouched', {
  timeout: 30_000,
}, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-audio-quality-'));
  let fixtures;
  try {
    fixtures = makeFixtures(root);
  } catch (error) {
    t.skip(`FFmpeg fixture generation is unavailable: ${error.message}`);
    rmSync(root, { recursive: true, force: true });
    return;
  }
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { aac, flac } = fixtures;
  for (const path of [aac, flac]) {
    const before = createHash('sha256').update(readFileSync(path)).digest('hex');
    const measured = await inspectAudioQuality(path);
    assert.equal(measured.state, 'measured');
    assert.equal(measured.passed, null);
    assert.ok(Number.isFinite(measured.measurements.integratedLoudnessLUFS));
    assert.ok(Number.isFinite(measured.measurements.truePeakDBTP));
    assert.ok(Number.isFinite(measured.measurements.loudnessRangeLU));
    assert.equal(measured.audioStream.ordinal, 0);
    assert.equal(measured.audioStream.channels, 1);
    assert.ok(measured.streamDeltas && Number.isFinite(measured.streamDeltas.startSeconds));
    assert.ok(Number.isFinite(measured.streamDeltas.endSeconds));
    assert.equal((await inspectAudioQuality(path, { targets: {} })).passed, null);

    const exactTargets = {
      integratedLoudnessLUFS: measured.measurements.integratedLoudnessLUFS,
      toleranceLU: 0,
      maxTruePeakDBTP: measured.measurements.truePeakDBTP,
      maxLoudnessRangeLU: measured.measurements.loudnessRangeLU,
    };
    assert.equal((await inspectAudioQuality(path, { targets: exactTargets })).passed, true);
    assert.equal(
      (
        await inspectAudioQuality(path, {
          targets: {
            ...exactTargets,
            integratedLoudnessLUFS: measured.measurements.integratedLoudnessLUFS + 1,
            toleranceLU: 1,
          },
        })
      ).passed,
      true,
    );
    assert.equal(
      (
        await inspectAudioQuality(path, {
          targets: {
            ...exactTargets,
            integratedLoudnessLUFS: measured.measurements.integratedLoudnessLUFS + 1.01,
            toleranceLU: 1,
          },
        })
      ).passed,
      false,
    );
    const failing = await inspectAudioQuality(path, {
      targets: {
        integratedLoudnessLUFS: measured.measurements.integratedLoudnessLUFS + 2,
        toleranceLU: 0,
        maxTruePeakDBTP: -100,
      },
    });
    assert.equal(failing.passed, false);
    assert.deepEqual(
      failing.violations.map(({ name }) => name),
      ['integrated-loudness-out-of-range', 'true-peak-exceeded'],
    );

    const reference = run('ffmpeg', [
      '-nostdin',
      '-hide_banner',
      '-v',
      'info',
      '-i',
      path,
      '-map',
      '0:a:0',
      '-af',
      'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json',
      '-f',
      'null',
      '-',
    ]);
    const referenceJson = JSON.parse(reference.stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/g).at(-1));
    assert.equal(measured.measurements.integratedLoudnessLUFS, Number(referenceJson.input_i));
    assert.equal(measured.measurements.truePeakDBTP, Number(referenceJson.input_tp));
    assert.equal(measured.measurements.loudnessRangeLU, Number(referenceJson.input_lra));
    assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), before);
  }
});

test('classifies silent and missing streams and distinguishes unavailable tools', { timeout: 30_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-audio-quality-'));
  let fixtures;
  try {
    fixtures = makeFixtures(root);
  } catch (error) {
    t.skip(`FFmpeg fixture generation is unavailable: ${error.message}`);
    rmSync(root, { recursive: true, force: true });
    return;
  }
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { source, silent, clipped, short, offset } = fixtures;
  const quiet = await inspectAudioQuality(silent, { targets: { integratedLoudnessLUFS: -16, toleranceLU: 1 } });
  assert.equal(quiet.state, 'silent');
  assert.equal(quiet.passed, false);
  assert.equal(quiet.violations[0].name, 'integrated-loudness-unmeasurable');
  const clippedReport = await inspectAudioQuality(clipped, { targets: { maxTruePeakDBTP: -1.5 } });
  assert.equal(clippedReport.passed, false);
  assert.ok(clippedReport.measurements.truePeakDBTP > -1.5);
  const shortReport = await inspectAudioQuality(short);
  assert.notEqual(shortReport.state, 'silent');
  const offsetReport = await inspectAudioQuality(offset);
  assert.ok(offsetReport.streamDeltas.startSeconds > 0.1);
  assert.ok(Number.isFinite(offsetReport.streamDeltas.endSeconds));
  const absent = await inspectAudioQuality(source, { audioStream: 1, targets: { maxTruePeakDBTP: -1 } });
  assert.equal(absent.state, 'missing');
  assert.equal(absent.passed, false);
  assert.equal(absent.violations.at(-1).name, 'audio-stream-missing');
  const unavailable = await inspectAudioQuality(source, {
    ffmpeg: 'aivee-no-such-ffmpeg',
    targets: { maxTruePeakDBTP: -1 },
  });
  assert.equal(unavailable.status, 'tool-unavailable');
  assert.equal(unavailable.passed, false);
  assert.match(unavailable.diagnostics[0], /unavailable/);
  if (process.platform !== 'win32') {
    const noLoudnorm = join(root, 'ffmpeg-without-loudnorm');
    writeFileSync(noLoudnorm, '#!/bin/sh\nprintf "Filters available\n"\n');
    chmodSync(noLoudnorm, 0o700);
    const missingFilter = await inspectAudioQuality(source, {
      ffmpeg: noLoudnorm,
      targets: { maxTruePeakDBTP: -1 },
    });
    assert.equal(missingFilter.status, 'tool-unavailable');
    assert.match(missingFilter.diagnostics[0], /loudnorm filter is unavailable/);
  }
});

test('CLI prints measurement JSON and uses target failures for exit status', { timeout: 30_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aivee-audio-quality-'));
  let fixtures;
  try {
    fixtures = makeFixtures(root);
  } catch (error) {
    t.skip(`FFmpeg fixture generation is unavailable: ${error.message}`);
    rmSync(root, { recursive: true, force: true });
    return;
  }
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { aac, flac } = fixtures;
  const targets = join(root, 'targets.json');
  writeFileSync(targets, JSON.stringify({ integratedLoudnessLUFS: -16, toleranceLU: 0, maxTruePeakDBTP: -100 }));
  const fail = spawnSync(process.execPath, [cliPath, 'qa', 'audio', aac, targets], { encoding: 'utf8' });
  assert.equal(fail.status, 1, fail.stderr);
  assert.equal(JSON.parse(fail.stdout).passed, false);
  const reportOnly = spawnSync(process.execPath, [cliPath, 'qa', 'audio', flac], { encoding: 'utf8' });
  assert.equal(reportOnly.status, 0, reportOnly.stderr);
  assert.equal(JSON.parse(reportOnly.stdout).passed, null);
});

test('validates targets and propagates cancellation', async () => {
  await assert.rejects(
    inspectAudioQuality('unused.wav', { targets: { toleranceLU: 1 } }),
    /requires integratedLoudnessLUFS/,
  );
  await assert.rejects(inspectAudioQuality('unused.wav', { targets: { maxTruePeakDBTP: Number.NaN } }), /between/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(inspectAudioQuality('unused.wav', { signal: controller.signal }), { name: 'AbortError' });
});
