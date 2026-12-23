import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { parseProbeOutput } from '../media/probe.mjs';
import { runProcess } from '../render/process.mjs';

const OPTIONS = new Set(['targets', 'audioStream', 'ffmpeg', 'ffprobe', 'signal']);
const TARGETS = new Set(['integratedLoudnessLUFS', 'toleranceLU', 'maxTruePeakDBTP', 'maxLoudnessRangeLU']);
const METRIC_KEYS = ['input_i', 'input_tp', 'input_lra'];

/** Measure decoded final-file loudness without changing the source file. */
export async function inspectAudioQuality(mediaPath, options = {}) {
  const source = resolve(mediaPath);
  const settings = normalizeOptions(options);
  const unavailable = checkTools(settings);
  if (unavailable) {
    return {
      schemaVersion: 1,
      kind: 'audio-quality',
      source,
      status: 'tool-unavailable',
      state: 'unmeasurable',
      passed: settings.targets ? false : null,
      measurements: emptyMeasurements(),
      targets: settings.targets,
      violations: settings.targets
        ? [{ name: 'measurement-unavailable', expected: 'FFmpeg and ffprobe', actual: null }]
        : [],
      diagnostics: [unavailable],
    };
  }

  const probeResult = await runProcess(
    settings.ffprobe,
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', source],
    { signal: settings.signal, stdio: 'capture' },
  );
  const media = parseProbeOutput(probeResult.stdout, source, { requireVideo: false });
  const stream = media.audioStreams[settings.audioStream];
  const identity = stream
    ? {
        ordinal: stream.index,
        streamIndex: stream.streamIndex,
        codec: stream.codec,
        channels: stream.channels,
        sampleRate: stream.sampleRate,
        startSeconds: stream.startSeconds,
        durationSeconds: stream.durationSeconds,
      }
    : null;
  const streamDeltas = stream ? calculateStreamDeltas(media, stream) : null;
  if (!stream) {
    const violations = requiredViolations(settings.targets, emptyMeasurements());
    if (settings.targets)
      violations.push({
        name: 'audio-stream-missing',
        expected: `audio stream ordinal ${settings.audioStream}`,
        actual: null,
      });
    return {
      schemaVersion: 1,
      kind: 'audio-quality',
      source: media.path,
      status: 'measured',
      state: 'missing',
      passed: settings.targets ? false : null,
      audioStream: null,
      streamDeltas: null,
      measurements: emptyMeasurements(),
      targets: settings.targets,
      violations,
      diagnostics: [],
    };
  }

  const result = await runProcess(
    settings.ffmpeg,
    [
      '-nostdin',
      '-hide_banner',
      '-v',
      'info',
      '-i',
      media.path,
      '-map',
      `0:a:${settings.audioStream}`,
      '-vn',
      '-sn',
      '-dn',
      '-af',
      'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json',
      '-f',
      'null',
      '-',
    ],
    { signal: settings.signal, stdio: 'capture' },
  );
  const decoded = parseLoudnormResult(result.stderr);
  const measurements = {
    integratedLoudnessLUFS: decoded.input_i,
    truePeakDBTP: decoded.input_tp,
    loudnessRangeLU: decoded.input_lra,
  };
  const silent = decoded.silent;
  const state = silent
    ? 'silent'
    : METRIC_KEYS.some((key) => measurements[metricName(key)] === null)
      ? 'unmeasurable'
      : 'measured';
  const violations = settings.targets ? evaluateTargets(settings.targets, measurements, state) : [];
  return {
    schemaVersion: 1,
    kind: 'audio-quality',
    source: media.path,
    status: 'measured',
    state,
    passed: settings.targets ? violations.length === 0 : null,
    audioStream: identity,
    streamDeltas,
    measurements,
    targets: settings.targets,
    violations,
    diagnostics: decoded.diagnostics,
  };
}

function normalizeOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new TypeError('Audio QA options must be an object.');
  for (const key of Object.keys(options))
    if (!OPTIONS.has(key)) throw new TypeError(`Unsupported audio QA option: ${key}.`);
  if (
    options.signal !== undefined &&
    (!options.signal ||
      typeof options.signal.aborted !== 'boolean' ||
      typeof options.signal.addEventListener !== 'function')
  )
    throw new TypeError('Audio QA signal must be an AbortSignal.');
  const audioStream = options.audioStream ?? 0;
  if (!Number.isSafeInteger(audioStream) || audioStream < 0)
    throw new TypeError('audioStream must be a non-negative safe integer.');
  let targets = null;
  if (options.targets !== undefined) {
    const input = options.targets;
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('targets must be an object.');
    for (const key of Object.keys(input))
      if (!TARGETS.has(key)) throw new TypeError(`Unsupported audio target: ${key}.`);
    if (input.integratedLoudnessLUFS !== undefined)
      finiteRange(input.integratedLoudnessLUFS, -70, 0, 'integratedLoudnessLUFS');
    if (input.toleranceLU !== undefined) finiteRange(input.toleranceLU, 0, 70, 'toleranceLU');
    if (input.maxTruePeakDBTP !== undefined) finiteRange(input.maxTruePeakDBTP, -100, 20, 'maxTruePeakDBTP');
    if (input.maxLoudnessRangeLU !== undefined) finiteRange(input.maxLoudnessRangeLU, 0, 100, 'maxLoudnessRangeLU');
    if (input.toleranceLU !== undefined && input.integratedLoudnessLUFS === undefined)
      throw new TypeError('toleranceLU requires integratedLoudnessLUFS.');
    if (Object.keys(input).length)
      targets = {
        ...input,
        ...(input.integratedLoudnessLUFS === undefined ? {} : { toleranceLU: input.toleranceLU ?? 0 }),
      };
  }
  return {
    targets,
    audioStream,
    ffmpeg: command(options.ffmpeg, 'ffmpeg'),
    ffprobe: command(options.ffprobe, 'ffprobe'),
    signal: options.signal,
  };
}

function checkTools(settings) {
  for (const [name, executable, args] of [
    ['ffprobe', settings.ffprobe, ['-version']],
    ['FFmpeg', settings.ffmpeg, ['-hide_banner', '-filters']],
  ]) {
    const checked = spawnSync(executable, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    if (checked.error || checked.status !== 0)
      return `${name} is unavailable: ${checked.error?.message ?? checked.stderr.trim()}`;
    if (name === 'FFmpeg' && !checked.stdout.split(/\r?\n/).some((line) => /\bloudnorm\b/.test(line)))
      return 'FFmpeg loudnorm filter is unavailable.';
  }
  return null;
}

function parseLoudnormResult(stderr) {
  const match = stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/g)?.at(-1);
  if (!match)
    return {
      input_i: null,
      input_tp: null,
      input_lra: null,
      silent: false,
      diagnostics: ['FFmpeg did not return loudnorm input measurements.'],
    };
  let json;
  try {
    json = JSON.parse(match);
  } catch {
    return {
      input_i: null,
      input_tp: null,
      input_lra: null,
      silent: false,
      diagnostics: ['FFmpeg returned invalid loudnorm JSON.'],
    };
  }
  const value = (key) => {
    const number = Number(json[key]);
    return Number.isFinite(number) ? number : null;
  };
  const input_i = value('input_i');
  const input_tp = value('input_tp');
  const input_lra = value('input_lra');
  return {
    input_i,
    input_tp,
    input_lra,
    silent: /"input_i"\s*:\s*"-inf"/.test(match) && /"input_tp"\s*:\s*"-inf"/.test(match),
    diagnostics:
      input_i === null || input_tp === null || input_lra === null
        ? ['One or more FFmpeg loudnorm measurements are unavailable.']
        : [],
  };
}

function evaluateTargets(targets, measurements, state) {
  const violations = [];
  if (targets.integratedLoudnessLUFS !== undefined) {
    const actual = measurements.integratedLoudnessLUFS;
    if (actual === null)
      violations.push({
        name: 'integrated-loudness-unmeasurable',
        expected: targets.integratedLoudnessLUFS,
        actual: null,
        state,
      });
    else if (Math.abs(actual - targets.integratedLoudnessLUFS) > (targets.toleranceLU ?? 0))
      violations.push({
        name: 'integrated-loudness-out-of-range',
        expected: { target: targets.integratedLoudnessLUFS, tolerance: targets.toleranceLU ?? 0 },
        actual,
      });
  }
  for (const [target, measurement, name] of [
    ['maxTruePeakDBTP', 'truePeakDBTP', 'true-peak'],
    ['maxLoudnessRangeLU', 'loudnessRangeLU', 'loudness-range'],
  ]) {
    if (targets[target] === undefined) continue;
    const actual = measurements[measurement];
    if (actual === null)
      violations.push({ name: `${name}-unmeasurable`, expected: targets[target], actual: null, state });
    else if (actual > targets[target]) violations.push({ name: `${name}-exceeded`, expected: targets[target], actual });
  }
  return violations;
}

function requiredViolations(targets, measurements) {
  if (!targets) return [];
  return evaluateTargets(targets, measurements, 'missing');
}

function calculateStreamDeltas(media, stream) {
  const containerStartSeconds = media.streamTiming.containerStartSeconds ?? 0;
  const audioEnd =
    stream.startSeconds === null || stream.durationSeconds === null
      ? null
      : stream.startSeconds + stream.durationSeconds;
  const containerEnd = containerStartSeconds + media.durationSeconds;
  return {
    startSeconds: stream.startSeconds === null ? null : round(stream.startSeconds - containerStartSeconds),
    endSeconds: audioEnd === null ? null : round(audioEnd - containerEnd),
  };
}

function metricName(key) {
  return key === 'input_i' ? 'integratedLoudnessLUFS' : key === 'input_tp' ? 'truePeakDBTP' : 'loudnessRangeLU';
}
function emptyMeasurements() {
  return { integratedLoudnessLUFS: null, truePeakDBTP: null, loudnessRangeLU: null };
}
function round(value) {
  return Number(value.toFixed(6));
}
function finiteRange(value, min, max, name) {
  if (!Number.isFinite(value) || value < min || value > max)
    throw new TypeError(`${name} must be between ${min} and ${max}.`);
}
function command(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${fallback} must be a non-empty command path.`);
  return value;
}
