import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { hashFileSync } from '../files.mjs';
import { frameRateNumber } from '../media/frame-rate.mjs';
import { frameToSeconds } from '../media/frame-time.mjs';
import { validateTranscript } from '../transcript/validate.mjs';
import { normalizeCaptionToken } from './captions.mjs';
import { previewTimelineEdit } from './edit.mjs';
import { timelineFingerprint } from './fingerprint.mjs';
import { timelineForRender } from './track-state.mjs';
import { validateTimeline } from './validate.mjs';

export const TIMELINE_CUE_LIMITS = Object.freeze({
  shots: 64,
  cues: 128,
  bindings: 256,
  tokensPerPhrase: 32,
  transcriptWords: 10_000,
  timingDocumentBytes: 2 * 1024 * 1024,
});

const SHA256 = /^[a-f0-9]{64}$/;
const KEY_EPSILON = 1e-8;

/** Resolve explicit marker, caption, transcript, and audio anchors to project frames. */
export function resolveTimelineCues(timeline, request, { projectPath, requestPath } = {}) {
  validateTimeline(timeline);
  validateRequest(request);
  const fps = timeline.project.fps;
  const renderable = timelineForRender(timeline);
  const inputFiles = new Map();
  const cueRequestSha256 = digestJson(request);
  if (requestPath) addRequestInput(inputFiles, requestPath, projectPath, cueRequestSha256);

  const shots = resolveShots(timeline, request.shots, fps);
  const cues = request.cues.map((cue) => resolveCue(timeline, renderable, cue, fps, projectPath, inputFiles));
  const cueById = new Map(cues.map((cue) => [cue.id, cue]));
  const resolvedBindings = request.bindings.map((binding) => {
    const cue = cueById.get(binding.cueId);
    if (!cue) throw new TypeError(`Binding references unknown cue ${binding.cueId}.`);
    const occurrence = findOccurrence(timeline, binding.trackId, binding.clipId);
    if (occurrence.track.kind !== 'overlay' || !occurrence.clip.scene3d)
      throw new TypeError(`Binding ${binding.trackId}/${binding.clipId} must target a scene3d occurrence.`);
    if (occurrence.track.visible === false || occurrence.clip.enabled === false)
      throw new TypeError(`Binding ${binding.trackId}/${binding.clipId} targets a hidden or disabled occurrence.`);
    const targetFrame = cue.projectFrame + (binding.offsetFrames ?? 0);
    if (!Number.isSafeInteger(targetFrame) || targetFrame < 0 || targetFrame >= projectFrameCount(timeline, fps))
      throw new RangeError(
        `Binding ${binding.trackId}/${binding.clipId} resolves outside the drawable project frames.`,
      );
    const projectSeconds = frameToSeconds(targetFrame, fps);
    const clip = occurrence.clip;
    const sceneSourceSeconds = (clip.compositionTimeOffsetSeconds ?? 0) + projectSeconds - clip.timelineStart;
    const sourceEnd = (clip.compositionTimeOffsetSeconds ?? 0) + clip.durationSeconds;
    if (
      projectSeconds < clip.timelineStart - KEY_EPSILON ||
      projectSeconds >= clip.timelineStart + clip.durationSeconds - KEY_EPSILON
    )
      throw new RangeError(
        `Binding ${binding.trackId}/${binding.clipId} target frame is outside the scene occurrence.`,
      );
    if (sceneSourceSeconds < 0 || sceneSourceSeconds >= sourceEnd)
      throw new RangeError(
        `Binding ${binding.trackId}/${binding.clipId} target source time is outside the scene occurrence.`,
      );
    const channel = clip.scene3d.keyframes?.[binding.target]?.[binding.property];
    if (!Array.isArray(channel) || binding.keyIndex >= channel.length)
      throw new TypeError(`Binding ${binding.target}.${binding.property}[${binding.keyIndex}] does not exist.`);
    const keySha256 = keyChannelIdentity(binding.target, binding.property, channel, binding.keyIndex);
    if (binding.expectedKeySha256 !== undefined && binding.expectedKeySha256 !== keySha256)
      throw new Error(
        `Binding key identity changed for ${binding.trackId}/${binding.clipId} ${binding.target}.${binding.property}[${binding.keyIndex}].`,
      );
    return {
      trackId: binding.trackId,
      clipId: binding.clipId,
      target: binding.target,
      property: binding.property,
      keyIndex: binding.keyIndex,
      cueId: cue.id,
      cueFrame: cue.projectFrame,
      targetFrame,
      targetSeconds: projectSeconds,
      sceneSourceSeconds,
      persistentKeySha256: keySha256,
      ...(binding.expectedKeySha256 === undefined ? {} : { expectedKeySha256: binding.expectedKeySha256 }),
    };
  });

  return {
    schemaVersion: 1,
    view: 'timeline-cues',
    timelineSha256: timelineFingerprint(timeline),
    cueRequestSha256,
    fps,
    shots,
    cues,
    bindings: resolvedBindings,
    proofFrameSuggestions: proofFrameSuggestions(cues, projectFrameCount(timeline, fps)),
    cueInputs: [...inputFiles.values()].sort((left, right) => left.path.localeCompare(right.path)),
    diagnostics: [],
  };
}

/** Compile cue bindings into existing, explicitly reviewable scene-keyframe edits. */
export function planTimelineCues(timeline, request, options = {}) {
  const resolution = resolveTimelineCues(timeline, request, options);
  const grouped = new Map();
  const claimed = new Set();
  for (const binding of resolution.bindings) {
    const address = `${binding.trackId}/${binding.clipId}/${binding.target}/${binding.property}/${binding.keyIndex}`;
    if (claimed.has(address)) throw new TypeError(`Conflicting cue bindings target ${address}.`);
    claimed.add(address);
    const channelId = `${binding.trackId}/${binding.clipId}/${binding.target}/${binding.property}`;
    const group = grouped.get(channelId) ?? {
      trackId: binding.trackId,
      clipId: binding.clipId,
      target: binding.target,
      property: binding.property,
      keyframes: structuredClone(
        findOccurrence(timeline, binding.trackId, binding.clipId).clip.scene3d.keyframes[binding.target][
          binding.property
        ],
      ),
      bindings: [],
    };
    group.keyframes[binding.keyIndex] = { ...group.keyframes[binding.keyIndex], time: binding.sceneSourceSeconds };
    group.bindings.push(binding);
    grouped.set(channelId, group);
  }

  const operations = [];
  for (const group of grouped.values()) {
    const keys = group.keyframes;
    for (let index = 1; index < keys.length; index++) {
      if (keys[index].time <= keys[index - 1].time + KEY_EPSILON)
        throw new TypeError(
          `Cue retiming would reorder or collide keys in ${group.trackId}/${group.clipId} ${group.target}.${group.property}.`,
        );
    }
    if (group.target === 'camera' && group.property === 'path' && keys[0]?.time !== 0)
      throw new TypeError(
        `Cue retiming cannot move the required camera path key at source time zero in ${group.trackId}/${group.clipId}.`,
      );
    const original = findOccurrence(timeline, group.trackId, group.clipId).clip.scene3d.keyframes[group.target][
      group.property
    ];
    if (JSON.stringify(original) !== JSON.stringify(keys)) {
      operations.push({
        type: 'set-scene-keyframes',
        trackId: group.trackId,
        clipId: group.clipId,
        target: group.target,
        property: group.property,
        keyframes: keys,
      });
    }
  }

  if (operations.length === 0)
    return {
      schemaVersion: 1,
      type: 'timeline-cue-plan',
      reviewRequired: true,
      changed: false,
      baseTimelineSha256: resolution.timelineSha256,
      cueRequestSha256: resolution.cueRequestSha256,
      resolution,
      operations: [],
      preview: null,
    };

  const preview = previewTimelineEdit(timeline, operations, { projectPath: options.projectPath, includePlan: true });
  const reviewPlan = {
    ...preview.reviewPlan,
    cueRequestSha256: resolution.cueRequestSha256,
    cueInputs: resolution.cueInputs,
  };
  return {
    schemaVersion: 1,
    type: 'timeline-cue-plan',
    reviewRequired: true,
    changed: true,
    baseTimelineSha256: resolution.timelineSha256,
    cueRequestSha256: resolution.cueRequestSha256,
    resolution,
    operations,
    preview: { ...preview, reviewPlan },
  };
}

function validateRequest(request) {
  exact(request, ['schemaVersion', 'shots', 'cues', 'bindings'], 'cue request');
  if (request.schemaVersion !== 1) throw new TypeError('Cue request schemaVersion must be 1.');
  for (const [name, value, maximum] of [
    ['shots', request.shots, TIMELINE_CUE_LIMITS.shots],
    ['cues', request.cues, TIMELINE_CUE_LIMITS.cues],
    ['bindings', request.bindings, TIMELINE_CUE_LIMITS.bindings],
  ]) {
    if (!Array.isArray(value) || value.length > maximum)
      throw new RangeError(`Cue request ${name} must contain at most ${maximum} entries.`);
  }
  uniqueIds(request.shots, 'shot');
  uniqueIds(request.cues, 'cue');
  const shotIds = new Set(request.shots.map(({ id }) => id));
  const cueIds = new Set(request.cues.map(({ id }) => id));
  for (const shot of request.shots) {
    exact(shot, ['id', 'startMarkerId', 'endMarkerId'], `shot ${shot?.id ?? ''}`);
    if (!/^[a-z][a-z0-9-]*$/.test(shot.startMarkerId ?? '') || !/^[a-z][a-z0-9-]*$/.test(shot.endMarkerId ?? ''))
      throw new TypeError(`Shot ${shot.id} needs valid startMarkerId and endMarkerId values.`);
  }
  for (const cue of request.cues) {
    exact(cue, ['id', 'source', 'phrase', 'edge', 'occurrence'], `cue ${cue?.id ?? ''}`);
    validateCueSource(cue);
  }
  const addresses = new Set();
  for (const binding of request.bindings) {
    exact(
      binding,
      ['trackId', 'clipId', 'target', 'property', 'keyIndex', 'cueId', 'offsetFrames', 'expectedKeySha256'],
      'cue binding',
    );
    for (const field of ['trackId', 'clipId', 'target', 'property', 'cueId'])
      if (typeof binding[field] !== 'string' || !binding[field])
        throw new TypeError(`Cue binding ${field} must be a non-empty string.`);
    if (!cueIds.has(binding.cueId)) throw new TypeError(`Cue binding references unknown cue ${binding.cueId}.`);
    if (!Number.isSafeInteger(binding.keyIndex) || binding.keyIndex < 0)
      throw new TypeError('Cue binding keyIndex must be a non-negative safe integer.');
    if (binding.offsetFrames !== undefined && !Number.isSafeInteger(binding.offsetFrames))
      throw new TypeError('Cue binding offsetFrames must be a safe integer.');
    if (binding.expectedKeySha256 !== undefined && !SHA256.test(binding.expectedKeySha256))
      throw new TypeError('Cue binding expectedKeySha256 must be a lowercase SHA-256 digest.');
    const address = `${binding.trackId}/${binding.clipId}/${binding.target}/${binding.property}/${binding.keyIndex}`;
    if (addresses.has(address)) throw new TypeError(`Cue request contains conflicting bindings for ${address}.`);
    addresses.add(address);
  }
  if (shotIds.size !== request.shots.length || cueIds.size !== request.cues.length)
    throw new TypeError('Cue and shot identifiers must be unique.');
}

function validateCueSource(cue) {
  exact(
    cue.source,
    [
      'kind',
      'markerId',
      'trackId',
      'clipId',
      'assetId',
      'sourceSha256',
      'streamIndex',
      'transcriptPath',
      'transcriptSha256',
      'sourceSeconds',
    ],
    `cue ${cue.id} source`,
  );
  const source = cue.source;
  if (source.kind === 'marker') {
    exact(source, ['kind', 'markerId'], `cue ${cue.id} marker source`);
    if (!/^[a-z][a-z0-9-]*$/.test(source.markerId ?? '')) throw new TypeError(`Cue ${cue.id} markerId is invalid.`);
    if (cue.phrase !== undefined || cue.edge !== undefined || cue.occurrence !== undefined)
      throw new TypeError(`Marker cue ${cue.id} does not accept phrase, edge, or occurrence.`);
    return;
  }
  if (source.kind === 'caption') {
    exact(source, ['kind', 'trackId', 'clipId'], `cue ${cue.id} caption source`);
    requireOccurrenceIds(source, cue.id);
    validatePhraseCue(cue);
    return;
  }
  if (source.kind === 'transcript') {
    exact(
      source,
      ['kind', 'trackId', 'clipId', 'assetId', 'sourceSha256', 'streamIndex', 'transcriptPath', 'transcriptSha256'],
      `cue ${cue.id} transcript source`,
    );
    requireAudioIdentity(source, cue.id);
    if (typeof source.transcriptPath !== 'string' || !source.transcriptPath)
      throw new TypeError(`Cue ${cue.id} transcriptPath is required.`);
    requireDigest(source.transcriptSha256, `Cue ${cue.id} transcriptSha256`);
    validatePhraseCue(cue);
    return;
  }
  if (source.kind === 'audio') {
    exact(
      source,
      ['kind', 'trackId', 'clipId', 'assetId', 'sourceSha256', 'streamIndex', 'sourceSeconds'],
      `cue ${cue.id} audio source`,
    );
    requireAudioIdentity(source, cue.id);
    if (typeof source.sourceSeconds !== 'number' || !Number.isFinite(source.sourceSeconds) || source.sourceSeconds < 0)
      throw new TypeError(`Cue ${cue.id} sourceSeconds must be finite and nonnegative.`);
    if (cue.phrase !== undefined || cue.edge !== undefined || cue.occurrence !== undefined)
      throw new TypeError(`Audio cue ${cue.id} does not accept phrase, edge, or occurrence.`);
    return;
  }
  throw new TypeError(`Cue ${cue.id} source.kind must be marker, caption, transcript, or audio.`);
}

function validatePhraseCue(cue) {
  if (!Array.isArray(cue.phrase) || cue.phrase.length < 1 || cue.phrase.length > TIMELINE_CUE_LIMITS.tokensPerPhrase)
    throw new TypeError(`Cue ${cue.id} phrase must contain 1 to ${TIMELINE_CUE_LIMITS.tokensPerPhrase} tokens.`);
  for (const token of cue.phrase)
    if (typeof token !== 'string' || !normalizeCaptionToken(token))
      throw new TypeError(`Cue ${cue.id} phrase contains an empty normalized token.`);
  if (!['start', 'end'].includes(cue.edge)) throw new TypeError(`Cue ${cue.id} edge must be start or end.`);
  if (cue.occurrence !== undefined && (!Number.isSafeInteger(cue.occurrence) || cue.occurrence < 1))
    throw new TypeError(`Cue ${cue.id} occurrence must be a positive one-based integer.`);
}

function requireOccurrenceIds(source, cueId) {
  if (typeof source.trackId !== 'string' || !source.trackId || typeof source.clipId !== 'string' || !source.clipId)
    throw new TypeError(`Cue ${cueId} needs trackId and clipId.`);
}

function requireAudioIdentity(source, cueId) {
  requireOccurrenceIds(source, cueId);
  if (typeof source.assetId !== 'string' || !source.assetId) throw new TypeError(`Cue ${cueId} needs assetId.`);
  requireDigest(source.sourceSha256, `Cue ${cueId} sourceSha256`);
  if (!Number.isSafeInteger(source.streamIndex) || source.streamIndex < 0)
    throw new TypeError(`Cue ${cueId} streamIndex must be a non-negative safe integer.`);
}

function resolveShots(timeline, requestedShots, fps) {
  const markers = new Map((timeline.markers ?? []).map((marker) => [marker.id, marker]));
  const shots = requestedShots
    .map((shot) => {
      const start = markers.get(shot.startMarkerId);
      const end = markers.get(shot.endMarkerId);
      if (!start || !end) throw new TypeError(`Shot ${shot.id} references a missing timeline marker.`);
      if (end.timeSeconds <= start.timeSeconds) throw new RangeError(`Shot ${shot.id} must end after it starts.`);
      const startFrame = ceilProjectFrame(start.timeSeconds, fps);
      const endFrameExclusive = ceilProjectFrame(end.timeSeconds, fps);
      if (endFrameExclusive <= startFrame) throw new RangeError(`Shot ${shot.id} is shorter than one visible frame.`);
      return {
        id: shot.id,
        startMarkerId: start.id,
        endMarkerId: end.id,
        startSeconds: start.timeSeconds,
        endSeconds: end.timeSeconds,
        startFrame,
        endFrameExclusive,
        previewStartSeconds: frameToSeconds(startFrame, fps),
        previewEndSeconds: frameToSeconds(endFrameExclusive, fps),
        windowQuery: { schemaVersion: 1, view: 'window', startFrame, endFrame: endFrameExclusive, limit: 200 },
      };
    })
    .sort((left, right) => left.startSeconds - right.startSeconds || left.id.localeCompare(right.id));
  for (let index = 1; index < shots.length; index++)
    if (shots[index].startSeconds < shots[index - 1].endSeconds - KEY_EPSILON)
      throw new TypeError(`Named shots ${shots[index - 1].id} and ${shots[index].id} overlap.`);
  return shots;
}

function resolveCue(timeline, renderable, cue, fps, projectPath, inputFiles) {
  const source = cue.source;
  let projectSeconds;
  let sourceEvidence = { kind: source.kind };
  if (source.kind === 'marker') {
    const marker = (timeline.markers ?? []).find(({ id }) => id === source.markerId);
    if (!marker) throw new TypeError(`Cue ${cue.id} references missing marker ${source.markerId}.`);
    projectSeconds = marker.timeSeconds;
    sourceEvidence = { kind: 'marker', markerId: marker.id, markerTimeSeconds: marker.timeSeconds };
  } else if (source.kind === 'caption') {
    const { track, clip } = findOccurrence(renderable, source.trackId, source.clipId);
    if (track.kind !== 'overlay' || typeof clip.text !== 'string' || !Array.isArray(clip.wordTimings))
      throw new TypeError(`Cue ${cue.id} must reference an active text overlay with explicit wordTimings.`);
    const words = validateWordSequence(clip.wordTimings, cue.id);
    const match = findPhrase(words, cue, `caption ${source.trackId}/${source.clipId}`);
    projectSeconds = clip.timelineStart + match.seconds;
    sourceEvidence = {
      kind: 'caption',
      trackId: track.id,
      clipId: clip.id,
      occurrence: match.occurrence,
      words: match.words,
    };
  } else if (source.kind === 'transcript') {
    const audio = resolveAudioOccurrence(timeline, renderable, source, cue.id, projectPath, inputFiles);
    const transcript = readTranscript(source, projectPath, inputFiles, cue.id);
    if (transcript.granularity === 'cue')
      throw new TypeError(`Cue ${cue.id} needs a word-level transcript; cue granularity is not word timing.`);
    if (transcript.words.length > TIMELINE_CUE_LIMITS.transcriptWords)
      throw new RangeError(`Cue ${cue.id} transcript exceeds ${TIMELINE_CUE_LIMITS.transcriptWords} words.`);
    const match = findPhrase(
      validateWordSequence(transcript.words, `transcript ${source.transcriptPath}`),
      cue,
      `transcript ${source.transcriptPath}`,
    );
    projectSeconds = audio.clip.timelineStart + (match.seconds - audio.clip.sourceIn) / (audio.clip.playbackRate ?? 1);
    if (match.start < audio.clip.sourceIn - KEY_EPSILON || match.end > audio.clip.sourceOut + KEY_EPSILON)
      throw new RangeError(`Cue ${cue.id} word timing crosses the trimmed audio source range.`);
    sourceEvidence = {
      kind: 'transcript',
      trackId: audio.track.id,
      clipId: audio.clip.id,
      assetId: audio.asset.id,
      streamIndex: audio.streamIndex,
      sourceSha256: audio.asset.sha256,
      transcriptPath: source.transcriptPath,
      transcriptSha256: source.transcriptSha256,
      occurrence: match.occurrence,
      words: match.words,
    };
  } else {
    const audio = resolveAudioOccurrence(timeline, renderable, source, cue.id, projectPath, inputFiles);
    if (
      source.sourceSeconds < audio.clip.sourceIn - KEY_EPSILON ||
      source.sourceSeconds >= audio.clip.sourceOut - KEY_EPSILON
    )
      throw new RangeError(`Cue ${cue.id} sourceSeconds is outside the selected audio trim.`);
    projectSeconds =
      audio.clip.timelineStart + (source.sourceSeconds - audio.clip.sourceIn) / (audio.clip.playbackRate ?? 1);
    sourceEvidence = {
      kind: 'audio',
      trackId: audio.track.id,
      clipId: audio.clip.id,
      assetId: audio.asset.id,
      streamIndex: audio.streamIndex,
      sourceSha256: audio.asset.sha256,
      sourceSeconds: source.sourceSeconds,
    };
  }
  if (
    !Number.isFinite(projectSeconds) ||
    projectSeconds < 0 ||
    projectSeconds > timeline.project.durationSeconds + KEY_EPSILON
  )
    throw new RangeError(`Cue ${cue.id} resolves outside the project duration.`);
  const projectFrame = ceilProjectFrame(projectSeconds, fps);
  return {
    id: cue.id,
    source: sourceEvidence,
    projectSeconds,
    projectFrame,
    drawable: projectFrame < projectFrameCount(timeline, fps),
    visibleSeconds: frameToSeconds(projectFrame, fps),
    ...(cue.edge ? { edge: cue.edge } : {}),
  };
}

function resolveAudioOccurrence(timeline, renderable, source, cueId, projectPath, inputFiles) {
  const { track, clip } = findOccurrence(renderable, source.trackId, source.clipId);
  if (track.kind !== 'audio' || clip.assetId !== source.assetId)
    throw new TypeError(`Cue ${cueId} must reference the selected registered audio occurrence.`);
  if (clip.reverse === true || clip.speedRamp !== undefined)
    throw new TypeError(`Cue ${cueId} does not support reverse playback or speed ramps.`);
  const asset = timeline.assets.find(({ id }) => id === source.assetId);
  if (!asset || !['audio', 'video'].includes(asset.type) || asset.hasAudio === false)
    throw new TypeError(`Cue ${cueId} asset ${source.assetId} has no usable audio stream.`);
  if (asset.sha256 !== source.sourceSha256)
    throw new Error(`Cue ${cueId} source digest is stale for asset ${source.assetId}.`);
  if (!Array.isArray(asset.audioStreams) || asset.audioStreams.length === 0)
    throw new TypeError(`Cue ${cueId} requires probed audio stream metadata for asset ${source.assetId}.`);
  const selected = asset.audioStreams[clip.audioStreamIndex ?? 0];
  if (!selected) throw new TypeError(`Cue ${cueId} selected audio stream is unavailable.`);
  const actualStreamIndex = selected.streamIndex;
  if (source.streamIndex !== actualStreamIndex)
    throw new Error(
      `Cue ${cueId} streamIndex ${source.streamIndex} does not match selected audio stream ${actualStreamIndex}.`,
    );
  if (
    selected.startSeconds !== undefined &&
    selected.startSeconds !== null &&
    Math.abs(selected.startSeconds) > KEY_EPSILON
  )
    throw new TypeError(`Cue ${cueId} does not support nonzero selected audio stream start offsets.`);
  if (
    asset.streamTiming?.audioStartSeconds !== undefined &&
    asset.streamTiming.audioStartSeconds !== null &&
    Math.abs(asset.streamTiming.audioStartSeconds) > KEY_EPSILON
  )
    throw new TypeError(`Cue ${cueId} does not support nonzero audio stream start offsets.`);
  if (
    asset.streamTiming?.containerStartSeconds !== undefined &&
    asset.streamTiming.containerStartSeconds !== null &&
    Math.abs(asset.streamTiming.containerStartSeconds) > KEY_EPSILON
  )
    throw new TypeError(`Cue ${cueId} does not support nonzero container start offsets.`);
  if (!projectPath) throw new TypeError(`Cue ${cueId} audio source verification requires projectPath.`);
  const assetFile = readProjectFile(projectPath, asset.path, undefined, `audio asset ${asset.id}`, false);
  if (assetFile.sha256 !== asset.sha256) throw new Error(`Cue ${cueId} audio asset ${asset.id} has changed on disk.`);
  inputFiles.set(asset.path, { path: asset.path, sha256: asset.sha256 });
  return { track, clip, asset, streamIndex: actualStreamIndex };
}

function readTranscript(source, projectPath, inputFiles, cueId) {
  if (!projectPath) throw new TypeError(`Cue ${cueId} transcript verification requires projectPath.`);
  const file = readProjectFile(
    projectPath,
    source.transcriptPath,
    source.transcriptSha256,
    `transcript ${cueId}`,
    true,
  );
  inputFiles.set(source.transcriptPath, { path: source.transcriptPath, sha256: source.transcriptSha256 });
  let transcript;
  try {
    transcript = JSON.parse(file.bytes.toString('utf8'));
  } catch (error) {
    throw new TypeError(`Cue ${cueId} transcript JSON is invalid: ${error.message}`);
  }
  validateTranscript(transcript);
  return transcript;
}

function validateWordSequence(words, label) {
  if (words.length > TIMELINE_CUE_LIMITS.transcriptWords)
    throw new RangeError(`${label} word timings exceed ${TIMELINE_CUE_LIMITS.transcriptWords} entries.`);
  let previousEnd = -Infinity;
  return words.map((word, index) => {
    if (
      !word ||
      typeof word.text !== 'string' ||
      !Number.isFinite(word.start) ||
      !Number.isFinite(word.end) ||
      word.start < previousEnd ||
      word.end <= word.start
    )
      throw new TypeError(`${label} word timing ${index + 1} is missing, non-monotonic, or overlapping.`);
    const token = normalizeCaptionToken(word.text);
    if (!token) throw new TypeError(`${label} word timing ${index + 1} has an empty normalized token.`);
    previousEnd = word.end;
    return { text: word.text, token, start: word.start, end: word.end };
  });
}

function findPhrase(words, cue, label) {
  const wanted = cue.phrase.map((token) => normalizeCaptionToken(token));
  const matches = [];
  for (let index = 0; index <= words.length - wanted.length; index++)
    if (wanted.every((token, offset) => words[index + offset].token === token))
      matches.push({
        index,
        start: words[index].start,
        end: words[index + wanted.length - 1].end,
        words: words.slice(index, index + wanted.length).map(({ text, start, end }) => ({ text, start, end })),
      });
  if (!matches.length) throw new Error(`Cue ${cue.id} phrase was not found in ${label}.`);
  if (cue.occurrence === undefined && matches.length > 1)
    throw new Error(
      `Cue ${cue.id} phrase is ambiguous in ${label}; candidates: ${matches.map(({ index }) => index + 1).join(', ')}. Supply occurrence.`,
    );
  const selected = matches[(cue.occurrence ?? 1) - 1];
  if (!selected)
    throw new RangeError(
      `Cue ${cue.id} occurrence ${cue.occurrence} exceeds ${matches.length} phrase matches in ${label}.`,
    );
  return {
    ...selected,
    occurrence: matches.indexOf(selected) + 1,
    seconds: cue.edge === 'end' ? selected.end : selected.start,
  };
}

function addRequestInput(inputFiles, requestPath, projectPath, cueRequestSha256) {
  if (!projectPath) throw new TypeError('requestPath requires projectPath.');
  const relativePath = projectRelativePath(projectPath, requestPath, true);
  const file = readProjectFile(projectPath, relativePath, undefined, 'cue request', true);
  let parsed;
  try {
    parsed = JSON.parse(file.bytes.toString('utf8'));
  } catch (error) {
    throw new TypeError(`Cue request JSON is invalid: ${error.message}`);
  }
  if (digestJson(parsed) !== cueRequestSha256) throw new Error('Cue request changed between reading and planning.');
  inputFiles.set(relativePath, { path: relativePath, sha256: file.sha256 });
}

function readProjectFile(projectPath, relativePath, expectedSha256, label, bounded) {
  const root = resolve(projectPath);
  const safePath = projectRelativePath(root, relativePath);
  const parts = safePath.split('/');
  let current = root;
  for (const part of parts.slice(0, -1)) {
    current = join(current, part);
    if (!existsSync(current) || lstatSync(current).isSymbolicLink() || !statSync(current).isDirectory())
      throw new TypeError(`${label} path has a missing or unsafe parent directory.`);
  }
  const path = join(root, ...parts);
  if (!existsSync(path) || lstatSync(path).isSymbolicLink() || !statSync(path).isFile())
    throw new TypeError(`${label} must be a regular project-local file.`);
  const size = statSync(path).size;
  if (bounded && size > TIMELINE_CUE_LIMITS.timingDocumentBytes)
    throw new RangeError(`${label} exceeds the ${TIMELINE_CUE_LIMITS.timingDocumentBytes}-byte limit.`);
  const sha256 = hashFileSync(path);
  if (expectedSha256 && sha256 !== expectedSha256)
    throw new Error(`${label} SHA-256 does not match the supplied approval.`);
  return { bytes: bounded ? readFileSync(path) : undefined, sha256, path };
}

function projectRelativePath(projectPath, inputPath, allowAbsolute = false) {
  if (typeof inputPath !== 'string' || !inputPath || inputPath.includes('\\') || inputPath.includes('\0'))
    throw new TypeError('Cue input paths must be project-relative paths.');
  const root = resolve(projectPath);
  if (!allowAbsolute && inputPath.startsWith('/')) throw new TypeError('Cue input path must be project-relative.');
  const candidate = resolve(root, inputPath);
  const rel = relative(root, candidate);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith(sep) || /^[A-Za-z]:/.test(rel))
    throw new TypeError('Cue input path must remain inside the project and name a file.');
  if (
    (!allowAbsolute || !inputPath.startsWith('/')) &&
    inputPath.split('/').some((part) => part === '..' || part === '.' || !part)
  )
    throw new TypeError('Cue input path must be a normalized relative path without traversal.');
  return rel.split(sep).join('/');
}

function findOccurrence(timeline, trackId, clipId) {
  const track = timeline.tracks.find(({ id }) => id === trackId);
  if (!track) throw new TypeError(`Unknown cue track ${trackId}.`);
  const clip = track.clips.find(({ id }) => id === clipId);
  if (!clip) throw new TypeError(`Unknown cue clip ${clipId} on track ${trackId}.`);
  return { track, clip };
}

function keyChannelIdentity(target, property, keys, keyIndex) {
  const structure = keys.map((key, index) => {
    if (index !== keyIndex) return key;
    const { time: _time, ...persistentKey } = key;
    return persistentKey;
  });
  return createHash('sha256').update(JSON.stringify({ target, property, keyIndex, structure })).digest('hex');
}

function proofFrameSuggestions(cues, totalFrames) {
  return [
    ...new Set(
      cues
        .flatMap(({ projectFrame }) => [projectFrame - 1, projectFrame, projectFrame + 1])
        .filter((frame) => frame >= 0 && frame < totalFrames),
    ),
  ].sort((left, right) => left - right);
}

function projectFrameCount(timeline, fps) {
  return Math.ceil(timeline.project.durationSeconds * frameRateNumber(fps) - 1e-8);
}
function ceilProjectFrame(seconds, fps) {
  return Math.ceil(seconds * frameRateNumber(fps) - 1e-8);
}
function digestJson(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function requireDigest(value, label) {
  if (typeof value !== 'string' || !SHA256.test(value))
    throw new TypeError(`${label} must be a lowercase SHA-256 digest.`);
}
function uniqueIds(entries, label) {
  const seen = new Set();
  for (const entry of entries) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !/^[a-z][a-z0-9-]*$/.test(entry.id ?? '') ||
      seen.has(entry.id)
    )
      throw new TypeError(`${label} ids must be unique lowercase kebab-case identifiers.`);
    seen.add(entry.id);
  }
}
function exact(value, fields, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} must be an object.`);
  for (const field of Object.keys(value))
    if (!fields.includes(field)) throw new TypeError(`${label} has unsupported field ${field}.`);
}
