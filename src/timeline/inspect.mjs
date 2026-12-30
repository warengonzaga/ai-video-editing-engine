import { frameRateNumber } from '../media/frame-rate.mjs';
import { sampleCameraPath } from '../scene/camera-path.mjs';
import { readSceneReviewState } from '../scene/capture.mjs';
import { assertSceneChannel, sampleSceneChannel } from '../scene/controls.mjs';
import { timelineFingerprint } from './fingerprint.mjs';
import { validateTimeline } from './validate.mjs';

/** Return a compact, deterministic editing overview for agents and review tools. */
export function inspectTimeline(timeline, query, { projectPath } = {}) {
  validateTimeline(timeline);
  if (query !== undefined) return inspectTimelineQuery(timeline, query, projectPath);
  const assets = new Map(timeline.assets.map((asset) => [asset.id, asset]));
  const tracks = [...timeline.tracks]
    .sort((left, right) => left.order - right.order)
    .map((track) => {
      const clips = [...track.clips]
        .sort(
          (left, right) =>
            left.timelineStart - right.timelineStart || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
        )
        .map((clip) => inspectClip(track, clip, assets.get(clip.assetId)));
      return {
        id: track.id,
        kind: track.kind,
        order: track.order,
        ...(track.name === undefined ? {} : { name: track.name }),
        ...(track.visible === undefined ? {} : { visible: track.visible }),
        ...(track.muted === undefined ? {} : { muted: track.muted }),
        ...(track.solo === undefined ? {} : { solo: track.solo }),
        ...(track.locked === undefined ? {} : { locked: track.locked }),
        ...(track.volume === undefined ? {} : { volume: track.volume }),
        ...(track.volumeKeyframes === undefined ? {} : { volumeKeyframes: structuredClone(track.volumeKeyframes) }),
        ...(track.audioEffects === undefined ? {} : { audioEffects: structuredClone(track.audioEffects) }),
        ...(track.allowOverlap === undefined ? {} : { allowOverlap: track.allowOverlap }),
        clipCount: clips.length,
        clips,
      };
    });

  const clipCounts = Object.fromEntries(
    ['video', 'audio', 'overlay'].map((kind) => [
      kind,
      tracks.filter((track) => track.kind === kind).reduce((total, track) => total + track.clipCount, 0),
    ]),
  );
  return {
    schemaVersion: 1,
    project: {
      id: timeline.project.id,
      width: timeline.project.width,
      height: timeline.project.height,
      fps: timeline.project.fps,
      durationSeconds: timeline.project.durationSeconds,
      ...(timeline.project.sourceFit === undefined ? {} : { sourceFit: timeline.project.sourceFit }),
      ...(timeline.project.backgroundColor === undefined ? {} : { backgroundColor: timeline.project.backgroundColor }),
    },
    ...(timeline.colorGradePresets === undefined
      ? {}
      : { colorGradePresets: structuredClone(timeline.colorGradePresets) }),
    ...(timeline.audioMix === undefined ? {} : { audioMix: structuredClone(timeline.audioMix) }),
    ...(timeline.audioMastering === undefined ? {} : { audioMastering: structuredClone(timeline.audioMastering) }),
    ...(timeline.lineage === undefined ? {} : { lineage: structuredClone(timeline.lineage) }),
    markers: [...(timeline.markers ?? [])]
      .sort(
        (left, right) => left.timeSeconds - right.timeSeconds || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
      )
      .map((marker) => structuredClone(marker)),
    summary: {
      assetCount: timeline.assets.length,
      trackCount: tracks.length,
      clipCount: Object.values(clipCounts).reduce((total, count) => total + count, 0),
      clipCounts,
      markerCount: timeline.markers?.length ?? 0,
    },
    assets: timeline.assets.map((asset) => ({
      id: asset.id,
      path: asset.path,
      ...(asset.type === undefined ? {} : { type: asset.type }),
      ...(asset.type === 'model3d' ? { sha256: asset.sha256, sizeBytes: asset.sizeBytes } : {}),
      ...(asset.durationSeconds === undefined ? {} : { durationSeconds: asset.durationSeconds }),
      ...(asset.width === undefined ? {} : { width: asset.width }),
      ...(asset.height === undefined ? {} : { height: asset.height }),
      ...(asset.frameRate === undefined ? {} : { frameRate: asset.frameRate }),
      ...(asset.hasAudio === undefined ? {} : { hasAudio: asset.hasAudio }),
      ...(asset.videoStreams === undefined ? {} : { videoStreams: structuredClone(asset.videoStreams) }),
      ...(asset.audioStreams === undefined ? {} : { audioStreams: structuredClone(asset.audioStreams) }),
      ...(asset.streamTiming === undefined ? {} : { streamTiming: structuredClone(asset.streamTiming) }),
      ...(asset.proxies === undefined ? {} : { proxies: structuredClone(asset.proxies) }),
    })),
    tracks,
  };
}

function inspectTimelineQuery(timeline, query, projectPath) {
  if (!query || typeof query !== 'object' || Array.isArray(query) || query.schemaVersion !== 1) {
    throw new TypeError('Timeline inspection query must be an object with schemaVersion 1.');
  }
  const fingerprint = timelineFingerprint(timeline);
  if (query.view === 'summary') {
    assertQueryFields(query, ['schemaVersion', 'view']);
    const clipCounts = Object.fromEntries(
      ['video', 'audio', 'overlay'].map((kind) => [
        kind,
        timeline.tracks.filter((track) => track.kind === kind).reduce((total, track) => total + track.clips.length, 0),
      ]),
    );
    return {
      schemaVersion: 1,
      view: 'summary',
      timelineSha256: fingerprint,
      totalMatches: Object.values(clipCounts).reduce((total, count) => total + count, 0),
      truncated: false,
      continuation: null,
      summary: {
        assetCount: timeline.assets.length,
        trackCount: timeline.tracks.length,
        clipCount: Object.values(clipCounts).reduce((total, count) => total + count, 0),
        clipCounts,
        markerCount: timeline.markers?.length ?? 0,
      },
      project: {
        id: timeline.project.id,
        width: timeline.project.width,
        height: timeline.project.height,
        fps: timeline.project.fps,
        durationSeconds: timeline.project.durationSeconds,
        ...(timeline.project.sourceFit === undefined ? {} : { sourceFit: timeline.project.sourceFit }),
        ...(timeline.project.backgroundColor === undefined
          ? {}
          : { backgroundColor: timeline.project.backgroundColor }),
      },
    };
  }
  if (query.view === 'detail' || query.view === 'scene-controls') {
    const sceneControls = query.view === 'scene-controls';
    const fields = ['schemaVersion', 'view', 'trackId', 'clipId'];
    if (sceneControls) fields.push('sourceTimeSeconds', 'target', 'property');
    assertQueryFields(query, fields);
    if (typeof query.trackId !== 'string' || !query.trackId || typeof query.clipId !== 'string' || !query.clipId) {
      throw new TypeError(`Timeline ${query.view} query requires non-empty trackId and clipId.`);
    }
    const track = timeline.tracks.find((candidate) => candidate.id === query.trackId);
    if (!track) throw new Error(`Unknown track ${query.trackId}.`);
    const clip = track.clips.find((candidate) => candidate.id === query.clipId);
    if (!clip) throw new Error(`Unknown clip ${query.clipId} on track ${query.trackId}.`);
    if (sceneControls) return inspectSceneControls(timeline, track, clip, query, fingerprint, projectPath);
    const match = inspectQueryMatch(track, clip);
    return {
      schemaVersion: 1,
      view: 'detail',
      timelineSha256: fingerprint,
      totalMatches: 1,
      truncated: false,
      continuation: null,
      matches: [match],
      assets:
        clip.assetId === undefined
          ? []
          : [inspectAssetSummary(timeline.assets.find((candidate) => candidate.id === clip.assetId))],
    };
  }
  if (query.view !== 'window')
    throw new TypeError('Timeline inspection view must be summary, detail, window, or scene-controls.');
  assertQueryFields(query, ['schemaVersion', 'view', 'startFrame', 'endFrame', 'limit', 'continuation']);
  if (
    !Number.isSafeInteger(query.startFrame) ||
    query.startFrame < 0 ||
    !Number.isSafeInteger(query.endFrame) ||
    query.endFrame <= query.startFrame
  ) {
    throw new TypeError('Timeline window requires safe integer bounds with 0 <= startFrame < endFrame.');
  }
  const limit = query.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new TypeError('Timeline inspection limit must be an integer from 1 to 200.');
  }
  const queryKey = JSON.stringify({
    schemaVersion: 1,
    view: 'window',
    startFrame: query.startFrame,
    endFrame: query.endFrame,
    limit,
  });
  const offset = decodeContinuation(query.continuation, fingerprint, queryKey);
  const fps = frameRateNumber(timeline.project.fps);
  const startSeconds = query.startFrame / fps;
  const endSeconds = query.endFrame / fps;
  const candidates = timeline.tracks
    .slice()
    .sort((left, right) => left.order - right.order || compareText(left.id, right.id))
    .flatMap((track) =>
      track.clips
        .filter((clip) => clip.timelineStart < endSeconds && clip.timelineStart + clip.durationSeconds > startSeconds)
        .sort((left, right) => left.timelineStart - right.timelineStart || compareText(left.id, right.id))
        .map((clip) => ({ track, clip })),
    );
  if (offset > candidates.length) throw new TypeError('Timeline continuation offset is invalid.');
  const matches = candidates.slice(offset, offset + limit).map(({ track, clip }) => inspectQueryMatch(track, clip));
  const nextOffset = offset + matches.length;
  const continuation =
    nextOffset < candidates.length
      ? encodeContinuation({ schemaVersion: 1, fingerprint, queryKey, offset: nextOffset })
      : null;
  return {
    schemaVersion: 1,
    view: 'window',
    timelineSha256: fingerprint,
    totalMatches: candidates.length,
    truncated: continuation !== null,
    continuation,
    matches,
    assets: [
      ...new Map(
        matches
          .filter((match) => match.clip.assetId !== null)
          .map((match) => [
            match.clip.assetId,
            inspectAssetSummary(timeline.assets.find((asset) => asset.id === match.clip.assetId)),
          ]),
      ).values(),
    ],
  };
}

function inspectSceneControls(timeline, track, clip, query, fingerprint, projectPath) {
  const { sourceTimeSeconds, target, property } = query;
  if (!projectPath) throw new TypeError('Scene control inspection requires projectPath.');
  if (!clip.scene3d) throw new TypeError(`${track.id}/${clip.id} does not contain a scene3d.`);
  if (!Number.isFinite(sourceTimeSeconds) || sourceTimeSeconds < 0)
    throw new TypeError('Scene control inspection requires a finite nonnegative sourceTimeSeconds.');
  if ((target === undefined) !== (property === undefined))
    throw new TypeError('Specify both target and property to inspect exact scene keyframes.');
  const { source, keyframes = {} } = clip.scene3d;
  const { scenes, revision: sceneRevision } = readSceneReviewState(projectPath, {
    ...timeline,
    tracks: [{ ...track, clips: [clip] }],
  });
  const controls = scenes.get(source).descriptor.controls ?? [];
  if (target !== undefined) assertSceneChannel(controls, target, property, `${track.id}/${clip.id}`);
  return {
    schemaVersion: 1,
    view: 'scene-controls',
    timelineSha256: fingerprint,
    sceneRevision,
    totalMatches: 1,
    truncated: false,
    continuation: null,
    matches: [
      {
        trackId: track.id,
        clipId: clip.id,
        source,
        sourceTimeSeconds,
        compositionTimeOffsetSeconds: clip.compositionTimeOffsetSeconds ?? 0,
        controls: controls
          .filter(({ id }) => target === undefined || id === target)
          .map(({ id, kind, defaults }) => ({
            id,
            kind,
            channels: Object.fromEntries(
              Object.entries(defaults)
                .filter(([name]) => property === undefined || name === property)
                .map(([name, value]) => {
                  const keys = Object.hasOwn(keyframes, id) ? (keyframes[id][name] ?? []) : [];
                  const cameraPath = id === 'camera' && name === 'path';
                  const pathIndex = cameraPath ? keys.findLastIndex((key) => key.time <= sourceTimeSeconds) : -1;
                  const shotStartKeyTime = cameraPath
                    ? (keys.slice(0, pathIndex + 1).findLast((key) => key.cut)?.time ?? keys[0]?.time ?? 0)
                    : undefined;
                  const nextCutKeyTime = cameraPath
                    ? (keys.slice(Math.max(0, pathIndex + 1)).find((key) => key.cut)?.time ?? null)
                    : undefined;
                  return [
                    name,
                    {
                      defaultValue: structuredClone(value),
                      effectiveValue: structuredClone(
                        cameraPath
                          ? sampleCameraPath(value, keys, sourceTimeSeconds)
                          : sampleSceneChannel(name, value, keys, sourceTimeSeconds),
                      ),
                      keyCount: keys.length,
                      firstKeyTime: keys[0]?.time ?? null,
                      lastKeyTime: keys.at(-1)?.time ?? null,
                      ...(cameraPath
                        ? { sampledAtSourceTime: sourceTimeSeconds, shotStartKeyTime, nextCutKeyTime }
                        : {}),
                      ...(property === undefined ? {} : { keyframes: structuredClone(keys) }),
                    },
                  ];
                }),
            ),
          })),
      },
    ],
  };
}

function inspectQueryMatch(track, clip) {
  return {
    track: inspectTrack(track),
    clip: inspectClip(track, clip, null, true),
  };
}

function inspectTrack(track) {
  const result = { id: track.id, kind: track.kind, order: track.order };
  for (const field of [
    'name',
    'visible',
    'muted',
    'solo',
    'locked',
    'volume',
    'volumeKeyframes',
    'audioEffects',
    'allowOverlap',
  ]) {
    if (track[field] !== undefined) result[field] = structuredClone(track[field]);
  }
  return result;
}

function inspectAssetSummary(asset) {
  const result = { id: asset.id };
  for (const field of [
    'type',
    'durationSeconds',
    'width',
    'height',
    'frameRate',
    'hasAudio',
    'videoStreams',
    'audioStreams',
  ]) {
    if (asset[field] === undefined) continue;
    if (field === 'videoStreams') {
      result[field] = asset[field].map((stream) =>
        selectFields(stream, [
          'index',
          'streamIndex',
          'codec',
          'width',
          'height',
          'frameRate',
          'startSeconds',
          'durationSeconds',
          'timeBase',
        ]),
      );
    } else if (field === 'audioStreams') {
      result[field] = asset[field].map((stream) =>
        selectFields(stream, [
          'index',
          'streamIndex',
          'codec',
          'channels',
          'channelLayout',
          'sampleRate',
          'startSeconds',
          'durationSeconds',
          'timeBase',
          'language',
          'title',
        ]),
      );
    } else {
      result[field] = structuredClone(asset[field]);
    }
  }
  return result;
}

function selectFields(value, fields) {
  return Object.fromEntries(
    fields.filter((field) => value[field] !== undefined).map((field) => [field, structuredClone(value[field])]),
  );
}

function assertQueryFields(query, allowed) {
  for (const field of Object.keys(query)) {
    if (!allowed.includes(field)) throw new TypeError(`Unknown timeline inspection query field ${field}.`);
  }
}

function encodeContinuation(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function decodeContinuation(token, fingerprint, queryKey) {
  if (token === undefined) return 0;
  if (typeof token !== 'string' || !token) throw new TypeError('Timeline continuation must be a non-empty string.');
  let value;
  try {
    value = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    throw new TypeError('Timeline continuation is invalid.');
  }
  if (value?.schemaVersion !== 1 || !Number.isSafeInteger(value.offset) || value.offset < 0) {
    throw new TypeError('Timeline continuation is invalid.');
  }
  if (value.fingerprint !== fingerprint)
    throw new Error('Timeline continuation is stale because the timeline fingerprint changed.');
  if (value.queryKey !== queryKey) throw new Error('Timeline continuation does not match this query.');
  return value.offset;
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function inspectClip(track, clip, asset, complete = false) {
  const result = {
    id: clip.id,
    assetId: clip.assetId ?? null,
    ...(clip.enabled === undefined ? {} : { enabled: clip.enabled }),
    mediaType:
      track.kind === 'overlay'
        ? clip.scene3d
          ? 'scene3d'
          : clip.text === undefined
            ? 'composition'
            : 'text'
        : (asset?.type ?? track.kind),
    timeline: {
      startSeconds: clip.timelineStart,
      endSeconds: roundInspectionSeconds(clip.timelineStart + clip.durationSeconds),
      durationSeconds: clip.durationSeconds,
    },
  };
  if (track.kind !== 'overlay') {
    result.source = {
      inSeconds: clip.sourceIn,
      outSeconds: clip.sourceOut,
      ...(clip.playbackRate === undefined ? {} : { playbackRate: clip.playbackRate }),
      ...(clip.speedRamp === undefined ? {} : { speedRamp: clip.speedRamp }),
      ...(clip.reverse === undefined ? {} : { reverse: clip.reverse }),
      ...(clip.videoStreamIndex === undefined ? {} : { videoStreamIndex: clip.videoStreamIndex }),
    };
  }
  if (complete && clip.audioStreamIndex !== undefined) result.audioStreamIndex = clip.audioStreamIndex;
  for (const field of [
    'text',
    'x',
    'y',
    'width',
    'height',
    'fontFamily',
    'fontSize',
    'fontWeight',
    'lineHeight',
    'verticalAlign',
    'paddingPixels',
    'color',
    'backgroundColor',
    'textAlign',
    'textOutline',
    'textShadow',
    'wordTimings',
    'wordHighlightColor',
    'wordHighlightAnimation',
    'emphasisWords',
    'emphasisColor',
    'emphasisWeight',
    'volume',
    'fadeInSeconds',
    'fadeOutSeconds',
    'bubble',
    'audioEffects',
    'volumeKeyframes',
    'transitionIn',
    'transitionOut',
    'blendMode',
    'keyframes',
    'colorGrade',
    'effects',
    'regionEffects',
    'mask',
    'sourceFit',
  ]) {
    if (clip[field] !== undefined) result[field] = structuredClone(clip[field]);
  }
  if (clip.scene3d) {
    const { keyframes, ...scene } = clip.scene3d;
    result.scene3d = structuredClone(scene);
  }
  if (complete) {
    for (const field of ['composition', 'compositionTimeOffsetSeconds', 'fit', 'wordWrap', 'wordsPerLine']) {
      if (clip[field] !== undefined) result[field] = structuredClone(clip[field]);
    }
  }
  return result;
}

function roundInspectionSeconds(seconds) {
  return Number(seconds.toFixed(6));
}
