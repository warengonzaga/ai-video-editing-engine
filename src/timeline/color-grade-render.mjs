import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runProcess } from '../render/process.mjs';
import { buildCorrectionCube, resolveClipColorGrade } from './color-grade.mjs';

const channels = ['r', 'g', 'b'];
const rgbFilter = (expression) => `lutrgb=${channels.map((channel, i) => `${channel}='${expression(i)}'`).join(':')}`;
const lookup = (path, interpolation) => `lut3d=file=${path}:interp=${interpolation}`;

function lutFilters(cube, path, { colorSpace, intensity = 1 }) {
  const filters = [];
  if (colorSpace === 'linear-srgb') {
    filters.push(
      rgbFilter(() => 'maxval*if(lte(val/maxval,0.04045),val/maxval/12.92,pow((val/maxval+0.055)/1.055,2.4))'),
    );
  }
  if (cube.min.some((min, i) => min !== 0 || cube.max[i] !== 1)) {
    // Normalize explicitly because FFmpeg's .cube reader does not apply the domain offset.
    filters.push(rgbFilter((i) => `clip((val-maxval*(${cube.min[i]}))/(${cube.max[i] - cube.min[i]}),0,maxval)`));
  }
  filters.push(lookup(path, 'trilinear'));
  if (colorSpace === 'linear-srgb') {
    filters.push(
      rgbFilter(() => 'maxval*if(lte(val/maxval,0.0031308),12.92*val/maxval,1.055*pow(val/maxval,1/2.4)-0.055)'),
    );
  }
  const chain = filters.join(',');
  return intensity === 1
    ? `,${chain}`
    : `,split[dry][wet];[wet]${chain}[graded];[graded][dry]blend=all_mode=normal:all_opacity=${intensity}`;
}

/** Plan and run grades before playback proxies so every range uses the same source frames. */
function* prepareColorGrades(root, timeline, luts, temporaryAssets) {
  const hasGrades = timeline.tracks.some((track) => track.clips.some((clip) => clip.colorGrade !== undefined));
  if (!hasGrades) return timeline;
  const next = structuredClone(timeline);
  const filters = new Map();
  const lutPaths = new Map();
  const gradedAssets = new Map();
  const directory = join(root, 'renders');
  const tempPath = (extension) => {
    mkdirSync(directory, { recursive: true });
    if (!lstatSync(directory).isDirectory())
      throw new Error('Color grade renders directory must be a regular directory.');
    return `renders/aive-grade-${randomUUID()}.${extension}`;
  };
  const writeCube = (contents) => {
    const path = tempPath('cube');
    const absolute = join(root, path);
    writeFileSync(absolute, contents, { flag: 'wx' });
    temporaryAssets.push(absolute);
    return path;
  };
  for (const track of next.tracks) {
    for (const clip of track.clips) {
      const grade = resolveClipColorGrade(next, clip);
      if (!grade) continue;
      const gradeKey = JSON.stringify(grade);
      if (!filters.has(gradeKey)) {
        const correction = buildCorrectionCube(grade);
        // Tetrahedral interpolation follows the cube diagonal for neutral RGB.
        let graph = correction ? `,${lookup(writeCube(correction), 'tetrahedral')}` : '';
        if (grade.lut && grade.lut.intensity !== 0) {
          const name = grade.lut.path;
          const cube = luts.get(name);
          if (!lutPaths.has(name)) lutPaths.set(name, writeCube(cube.contents));
          graph += lutFilters(cube, lutPaths.get(name), grade.lut);
        }
        filters.set(gradeKey, graph ? `format=gbrap16le${graph}` : '');
      }
      const graph = filters.get(gradeKey);
      delete clip.colorGrade;
      if (!graph) continue;
      const stream = clip.videoStreamIndex ?? 0;
      const key = JSON.stringify([clip.assetId, stream, gradeKey]);
      if (!gradedAssets.has(key)) {
        const source = next.assets.find((asset) => asset.id === clip.assetId);
        const image = source.type === 'image';
        const path = tempPath(image ? 'png' : 'mp4');
        const absolute = join(root, path);
        temporaryAssets.push(absolute);
        const id = `grade-${randomUUID()}`;
        const args = [
          '-nostdin',
          '-hide_banner',
          '-v',
          'error',
          '-n',
          '-copyts',
          '-start_at_zero',
          '-i',
          join(root, source.path),
          '-map',
          `0:v:${stream}`,
          '-an',
          '-vf',
          graph,
          ...(image
            ? ['-frames:v', '1', '-c:v', 'png', '-pix_fmt', 'rgba', '-update', '1']
            : [
                '-fps_mode',
                'passthrough',
                '-c:v',
                'libx264rgb',
                '-preset',
                'ultrafast',
                '-crf',
                '0',
                '-pix_fmt',
                'bgr24',
                '-colorspace',
                'rgb',
                '-color_primaries',
                'bt709',
                '-color_trc',
                'iec61966-2-1',
              ]),
          absolute,
        ];
        yield { args, clipId: clip.id };
        next.assets.push({
          id,
          path,
          type: image ? 'image' : 'video',
          hasAudio: false,
          durationSeconds: source.durationSeconds,
        });
        gradedAssets.set(key, id);
      }
      clip.assetId = gradedAssets.get(key);
      delete clip.videoStreamIndex;
    }
  }
  return next;
}

export function applyColorGradeProxies(root, timeline, luts, temporaryAssets) {
  const tasks = prepareColorGrades(root, timeline, luts, temporaryAssets);
  let task = tasks.next();
  while (!task.done) {
    const { args, clipId } = task.value;
    const result = spawnSync('ffmpeg', args, { cwd: root, encoding: 'utf8', windowsHide: true });
    if (result.status !== 0)
      throw new Error(`Could not color grade clip ${clipId}: ${result.error?.message ?? result.stderr.trim()}`);
    task = tasks.next();
  }
  return task.value;
}

export async function applyColorGradeProxiesAsync(root, timeline, luts, temporaryAssets, renderControl) {
  const tasks = prepareColorGrades(root, timeline, luts, temporaryAssets);
  let task = tasks.next();
  while (!task.done) {
    const { args, clipId } = task.value;
    try {
      await runProcess('ffmpeg', args, { cwd: root, signal: renderControl.signal, stdio: 'capture' });
    } catch (error) {
      renderControl.assertActive();
      throw new Error(`Could not color grade clip ${clipId}: ${error.message}`, { cause: error });
    }
    task = tasks.next();
  }
  return task.value;
}
