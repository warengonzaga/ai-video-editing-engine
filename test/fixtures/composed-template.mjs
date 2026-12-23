import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createAssetProxy,
  createVideoProject,
  editTimelineFile,
  exportProjectTemplate,
  registerMediaAsset,
} from '../../src/index.mjs';

export function readTimeline(project) {
  return JSON.parse(readFileSync(join(project, 'timeline.json'), 'utf8'));
}

export function makeCompositionFixture(root) {
  const sourceDirectory = join(root, 'source');
  const source = createVideoProject(sourceDirectory, 'source-film', {
    width: 320,
    height: 180,
    fps: 24,
    durationSeconds: 4,
  });
  const variants = [
    ['placeholder', 'gray', 220],
    ['head', 'red', 440],
    ['body', 'blue', 660],
    ['override', 'lime', 880],
  ];
  const inputs = {};
  for (const [name, color, frequency] of variants) {
    // The override files remain available after moving the composed template away from its sources.
    const directory = name === 'override' ? root : sourceDirectory;
    const logo = join(directory, `${name}.png`);
    const sound = join(directory, `${name}.wav`);
    generate(['-f', 'lavfi', '-i', `color=c=${color}:s=320x180`, '-frames:v', '1', '-threads', '1', logo]);
    generate(['-f', 'lavfi', '-i', `sine=frequency=${frequency}:sample_rate=48000:duration=4`, sound]);
    inputs[name] = { headline: name, logo, sound };
  }
  const background = join(sourceDirectory, 'background.mp4');
  generate([
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=320x180:r=24:d=4',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-threads',
    '1',
    background,
  ]);
  registerMediaAsset(source, background, { id: 'background' });
  registerMediaAsset(source, inputs.placeholder.logo, { id: 'logo' });
  registerMediaAsset(source, inputs.placeholder.sound, { id: 'sound' });
  createAssetProxy(source, 'background', { maxDimension: 160 });
  const timelinePath = join(source, 'timeline.json');
  const timeline = readTimeline(source);
  const [video, audio, overlay] = timeline.tracks;
  const mediaClip = (id, assetId) => ({ id, assetId, sourceIn: 0, sourceOut: 4, timelineStart: 0, durationSeconds: 4 });
  video.clips.push(mediaClip('background', 'background'));
  audio.clips.push(mediaClip('sound', 'sound'));
  overlay.clips.push({
    id: 'headline',
    text: 'Original title',
    timelineStart: 0,
    durationSeconds: 4,
    x: 0.1,
    y: 0.1,
    width: 0.8,
    height: 0.2,
    fontSize: 20,
  });
  timeline.tracks.push(
    { id: 'logo-track', kind: 'video', order: 3, clips: [mediaClip('logo', 'logo')] },
    { id: 'shared-theme', kind: 'audio', order: 4, muted: true, clips: [mediaClip('theme', 'sound')] },
  );
  writeFileSync(timelinePath, JSON.stringify(timeline));
  editTimelineFile(timelinePath, {
    type: 'set-marker',
    marker: { id: 'source-edit', label: 'Source edit', timeSeconds: 1 },
  });

  const slots = [
    { id: 'headline', type: 'text', clipId: 'headline', default: 'Original title' },
    { id: 'logo', type: 'image', assetId: 'logo', clipIds: ['logo'] },
    { id: 'sound', type: 'audio', assetId: 'sound', clipIds: ['sound'] },
  ];
  const head = join(sourceDirectory, 'head-template');
  const body = join(sourceDirectory, 'body-template');
  const theme = { id: 'theme', type: 'audio', assetId: 'sound', clipIds: ['theme'] };
  exportProjectTemplate(source, head, { slots: [...slots, theme] });
  exportProjectTemplate(source, body, { slots });
  const manifestPath = join(sourceDirectory, 'composition.json');
  const manifest = {
    schemaVersion: 1,
    sections: [
      { id: 'head', template: 'head-template', inputs: { ...inputs.head, theme: inputs.head.sound } },
      { id: 'body', template: 'body-template', inputs: inputs.body },
    ],
    sharedTracks: [{ sectionId: 'head', trackId: 'shared-theme' }],
  };
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const cleanDirectory = join(root, 'clean');
  mkdirSync(cleanDirectory);
  return { sourceDirectory, head, body, manifestPath, manifest, cleanDirectory, inputs };
}

export function makeComposedMixFixture(root) {
  const fps = '30000/1001';
  const atFrame = (frame) => frame / (30000 / 1001);
  const sectionFrames = 120;
  const joinTime = atFrame(sectionFrames);
  const durationSeconds = atFrame(2 * sectionFrames);
  const source = createVideoProject(root, 'mix-source', { width: 320, height: 180, fps, durationSeconds: joinTime });
  for (const [id, frequency, duration] of [
    ['music', 220, 9],
    ['first-speech', 1000, 2],
    ['second-speech', 1400, 2],
    ['room-tone', 440, 5],
  ]) {
    const path = join(root, `${id}.wav`);
    generate([
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${frequency}:sample_rate=48000:duration=${duration}`,
      '-af',
      id.endsWith('speech') ? 'volume=5' : 'volume=0.8',
      path,
    ]);
    registerMediaAsset(source, path, { id });
  }
  for (const color of ['red', 'blue']) {
    const path = join(root, `${color}.png`);
    generate(['-f', 'lavfi', '-i', `color=c=${color}:s=320x180`, '-frames:v', '1', '-threads', '1', path]);
    registerMediaAsset(source, path, { id: color });
  }

  const timeline = readTimeline(source);
  const master = { integratedLoudnessLUFS: -18, truePeakDBTP: -1.5, loudnessRangeLU: 11 };
  const bedKeys = [
    { time: 0, volume: 0.8 },
    { time: 2, volume: 1 },
  ];
  const roomKeys = [
    { time: 0, volume: 0.5 },
    { time: 2, volume: 1 },
  ];
  const clip = (assetId, timelineStart, durationSeconds) => ({
    id: assetId,
    assetId,
    timelineStart,
    durationSeconds,
    sourceIn: 0,
    sourceOut: durationSeconds,
  });
  const picture = (color, start) => clip(color, start, joinTime);
  const speech = (assetId, start) => ({
    ...clip(assetId, start, atFrame(36)),
    volumeKeyframes: [
      { time: 0, volume: 0.8 },
      { time: 0.2, volume: 1 },
    ],
  });
  const ducking = (sourceTrackId, targetTrackId) => ({
    sourceTrackId,
    targetTrackId,
    attenuation: 0.25,
    attackSeconds: 0.08,
    releaseSeconds: 0.15,
  });
  const sidechain = (sourceTrackId, targetTrackId) => ({ sourceTrackId, targetTrackId, thresholdDb: -30, ratio: 8 });
  const section = (color, speechId, second) => ({
    ...timeline,
    tracks: [
      { id: 'picture', kind: 'video', order: 0, clips: [picture(color, 0)] },
      { id: 'bgm', kind: 'audio', order: 1, volumeKeyframes: bedKeys, clips: [clip('music', 0, joinTime)] },
      { id: 'speech', kind: 'audio', order: 2, clips: [speech(speechId, atFrame(30))] },
      {
        id: 'room',
        kind: 'audio',
        order: 3,
        ...(second ? { volumeKeyframes: roomKeys } : { volume: 0.5 }),
        clips: [clip('room-tone', 0, joinTime)],
      },
    ],
    audioMix: { ducking: [ducking('speech', 'room')], sidechain: [sidechain('speech', 'bgm')] },
    audioMastering: second ? master : { integratedLoudnessLUFS: -18 },
  });
  const first = section('red', 'first-speech', false);
  const second = section('blue', 'second-speech', true);
  const exportSection = (timeline, name) => {
    writeFileSync(join(source, 'timeline.json'), JSON.stringify(timeline));
    exportProjectTemplate(source, join(root, name));
  };
  exportSection(first, 'first-template');
  exportSection(second, 'second-template');
  const manifest = {
    schemaVersion: 1,
    sections: [
      { id: 'first', template: 'first-template' },
      { id: 'second', template: 'second-template' },
    ],
    sharedTracks: [{ sectionId: 'first', trackId: 'bgm', durationFrames: 2 * sectionFrames }],
  };
  const manifestPath = join(root, 'mix-composition.json');
  writeFileSync(manifestPath, JSON.stringify(manifest));

  const reference = {
    ...timeline,
    project: { ...timeline.project, durationSeconds },
    tracks: [
      { id: 'video', kind: 'video', order: 0, clips: [picture('red', 0), picture('blue', joinTime)] },
      { id: 'music', kind: 'audio', order: 1, volumeKeyframes: bedKeys, clips: [clip('music', 0, durationSeconds)] },
      { id: 'voice-a', kind: 'audio', order: 2, clips: [speech('first-speech', atFrame(30))] },
      { id: 'room-a', kind: 'audio', order: 3, volume: 0.5, clips: [clip('room-tone', 0, joinTime)] },
      { id: 'voice-b', kind: 'audio', order: 4, clips: [speech('second-speech', atFrame(150))] },
      {
        id: 'room-b',
        kind: 'audio',
        order: 5,
        volumeKeyframes: [
          { time: 0, volume: 0.5 },
          { time: joinTime, volume: 0.5 },
          { time: joinTime + 2, volume: 1 },
        ],
        clips: [clip('room-tone', joinTime, joinTime)],
      },
    ],
    audioMix: {
      ducking: [ducking('voice-a', 'room-a'), ducking('voice-b', 'room-b')],
      sidechain: [sidechain('voice-a', 'music'), sidechain('voice-b', 'music')],
    },
    audioMastering: master,
  };
  writeFileSync(join(source, 'timeline.json'), JSON.stringify(reference));
  return { manifestPath, manifest, source, first, second, exportSection, atFrame, joinTime, durationSeconds };
}

function generate(args) {
  execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-y', ...args], { windowsHide: true });
}
