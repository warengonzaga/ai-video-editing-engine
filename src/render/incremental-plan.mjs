import { createHash } from 'node:crypto';
import { normalizeFrameRate } from '../media/frame-rate.mjs';

const PLAN_SCHEMA = 'incremental-plan-v1';
const FRAME_TOLERANCE = 0.000001;
const DEFAULT_SPAN_FRAMES = 120;

export function planCapture({ timeline, renderSpec, profile, dependencies = {} }) {
  if (!timeline || typeof timeline !== 'object' || !timeline.project) return ineligible('invalid-timeline');
  if (!profile || typeof profile !== 'object') return ineligible('unsupported-profile');
  if (profile.format !== 'png-sequence' || profile.quality !== 'draft' || profile.workers !== 1)
    return ineligible('unsupported-profile');
  if (renderSpec?.useProxies || renderSpec?.colorProfile || renderSpec?.encoder)
    return ineligible('unsupported-profile');
  if (!isOpaqueSdr(timeline.project.backgroundColor)) return ineligible('unsupported-profile');
  if (timeline.project.width * timeline.project.height > 4_000_000) return ineligible('unsupported-profile');
  if (timeline.audioMastering) return ineligible('unsupported-profile');
  if (timeline.tracks.some((track) => track.kind === 'audio' && track.clips.length > 0))
    return ineligible('unsupported-profile');

  const fpsText = normalizeFrameRate(timeline.project.fps);
  const [fpsNumerator, fpsDenominator] = typeof fpsText === 'number' ? [fpsText, 1] : fpsText.split('/').map(Number);
  const fps = { numerator: fpsNumerator, denominator: fpsDenominator };
  const exactFrameCount = (timeline.project.durationSeconds * fps.numerator) / fps.denominator;
  const frameCount = Math.round(exactFrameCount);
  if (!Number.isSafeInteger(frameCount) || frameCount <= 0 || Math.abs(exactFrameCount - frameCount) > FRAME_TOLERANCE)
    return ineligible('non-frame-aligned-duration');

  const active = [];
  const safeCuts = new Set([0, frameCount]);
  for (let boundary = DEFAULT_SPAN_FRAMES; boundary < frameCount; boundary += DEFAULT_SPAN_FRAMES)
    safeCuts.add(boundary);
  for (const [trackIndex, track] of timeline.tracks.entries()) {
    if (track.kind === 'audio' || track.visible === false) continue;
    for (const [clipIndex, clip] of track.clips.entries()) {
      if (clip.enabled === false) continue;
      const asset = timeline.assets.find((entry) => entry.id === clip.assetId);
      if (!isCertifiedStaticClip(clip)) return ineligible('unsupported-visual');
      const start = frameIndex(clip.timelineStart, fps, frameCount);
      const end = frameIndex(clip.timelineStart + clip.durationSeconds, fps, frameCount);
      if (start === undefined || end === undefined) return ineligible('unsafe-boundary');
      safeCuts.add(start);
      safeCuts.add(end);
      active.push({ track, clip, asset, start, end, trackIndex, clipIndex });
    }
  }

  const cuts = [...safeCuts].sort((a, b) => a - b);
  const staticRuns = [];
  for (let index = 0; index < cuts.length - 1; index++) {
    const runStart = cuts[index];
    const runEnd = cuts[index + 1];
    if (runEnd <= runStart) continue;
    const visibleClips = active
      .filter((entry) => entry.start <= runStart && entry.end >= runEnd)
      .sort(
        (left, right) =>
          left.track.order - right.track.order ||
          left.clip.timelineStart - right.clip.timelineStart ||
          left.trackIndex - right.trackIndex ||
          left.clipIndex - right.clipIndex,
      )
      .map(({ track, clip, trackIndex }, occurrence) => ({
        clipId: clip.id,
        trackIndex,
        trackKind: track.kind,
        occurrence,
        visual: staticVisualClip(clip),
      }));
    const stateKey = createHash('sha256')
      .update(
        JSON.stringify(
          stableValue({
            schema: 'static-visual-state-v1',
            environmentDigest: dependencies.environmentDigest,
            canvas: {
              width: timeline.project.width,
              height: timeline.project.height,
              fps,
              backgroundColor: timeline.project.backgroundColor,
            },
            visibleClips: visibleClips.map(({ clipId, trackIndex, ...visual }) => visual),
          }),
        ),
      )
      .digest('hex');
    staticRuns.push({ start: runStart, end: runEnd, stateKey, visibleClips });
  }
  const spans = [];
  let start = 0;
  while (start < frameCount) {
    const target = Math.min(frameCount, start + DEFAULT_SPAN_FRAMES);
    const end = cuts.find((cut) => cut >= target) ?? frameCount;
    const dependenciesForSpan = active
      .filter((entry) => entry.start < end && entry.end > start)
      .map(({ track, clip, asset, start: clipStart, end: clipEnd }) => ({
        track: { kind: track.kind, order: track.order, visible: track.visible, muted: track.muted },
        clip: canonicalClip(clip),
        asset: asset
          ? {
              type: asset.type,
              path: asset.path,
              sha256: dependencies.assetDigests?.[asset.id] ?? asset.sha256,
            }
          : undefined,
        coverage: { start: clipStart, end: clipEnd },
      }));
    const spanInput = {
      schema: PLAN_SCHEMA,
      environmentDigest: dependencies.environmentDigest,
      start,
      end,
      fps,
      dependencies: dependenciesForSpan,
    };
    const key = createHash('sha256')
      .update(JSON.stringify(stableValue(spanInput)))
      .digest('hex');
    spans.push({
      start,
      end,
      readStart: start,
      readEnd: end,
      width: timeline.project.width,
      height: timeline.project.height,
      fps,
      key,
      staticRuns: staticRuns.filter((run) => run.start >= start && run.end <= end),
    });
    start = end;
  }

  if (!isExactCover(spans, frameCount)) return ineligible('unsafe-boundary');
  const revision =
    dependencies.revision ??
    createHash('sha256')
      .update(JSON.stringify(stableValue({ timeline, renderSpec })))
      .digest('hex');
  const jobKey = createHash('sha256')
    .update(
      JSON.stringify(stableValue({ schema: PLAN_SCHEMA, revision, renderSpec, spans: spans.map(({ key }) => key) })),
    )
    .digest('hex');
  return { eligible: true, reason: undefined, revision, jobKey, fps, frameCount, spans, staticRuns };
}

function isCertifiedStaticClip(clip) {
  if (
    clip.scene3d ||
    clip.keyframes ||
    clip.fadeInSeconds ||
    clip.fadeOutSeconds ||
    clip.transitionIn ||
    clip.transitionOut
  )
    return false;
  if (clip.text !== undefined) {
    return (
      typeof clip.fontFamily === 'string' &&
      Boolean(clip.fontFamily.trim()) &&
      !clip.wordTimings &&
      !clip.mask &&
      !clip.masks &&
      !clip.effects &&
      !clip.regionEffects &&
      !clip.colorGrade &&
      !clip.blendMode
    );
  }
  return false;
}

function canonicalClip(clip) {
  const result = {};
  for (const key of Object.keys(clip).sort()) {
    if (key === 'id' || key === 'assetId') continue;
    result[key] = clip[key];
  }
  return result;
}

function staticVisualClip(clip) {
  const result = {};
  for (const key of Object.keys(clip).sort()) {
    if (['id', 'timelineStart', 'durationSeconds'].includes(key)) continue;
    result[key] = clip[key];
  }
  return result;
}

function frameIndex(seconds, fps, frameCount) {
  const exact = (seconds * fps.numerator) / fps.denominator;
  const rounded = Math.round(exact);
  if (
    !Number.isSafeInteger(rounded) ||
    rounded < 0 ||
    rounded > frameCount ||
    Math.abs(exact - rounded) > FRAME_TOLERANCE
  )
    return undefined;
  return rounded;
}

function isOpaqueSdr(color) {
  return typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);
}

function isExactCover(spans, frameCount) {
  let cursor = 0;
  for (const span of spans) {
    if (span.start !== cursor || span.end <= span.start || span.readStart > span.start || span.readEnd < span.end)
      return false;
    cursor = span.end;
  }
  return cursor === frameCount;
}

function ineligible(reason) {
  return {
    eligible: false,
    reason,
    revision: undefined,
    jobKey: undefined,
    fps: undefined,
    frameCount: undefined,
    spans: [],
  };
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, stableValue(value[key])]),
    );
  }
  if (typeof value === 'number' && !Number.isFinite(value))
    throw new TypeError('Incremental inputs cannot contain non-finite numbers.');
  return value;
}
