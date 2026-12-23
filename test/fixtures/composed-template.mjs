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

function generate(args) {
  execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-y', ...args], { windowsHide: true });
}
