import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { fixtureGlb, modelScene } from './model-glb.mjs';
import { assertTone, decodeFrames } from './render-media.mjs';

const run = promisify(execFile);
const width = 320;
const height = 180;
const fps = '24000/1001';
const seconds = (frame) => (frame * 1001) / 24000;
const rangeStartFrame = 3;
const rangeStart = seconds(rangeStartFrame);
const rangeFrames = 15;
const rangeEnd = seconds(rangeStartFrame + rangeFrames);
const sceneModule = `
export function createScene({ THREE, scene, parameters, loadModel, bindControl }) {
  const model = loadModel('actor');
  const rig = new THREE.Group();
  rig.position.y = parameters.y;
  scene.add(rig);
  rig.add(model);
  const geometry = new THREE.PlaneGeometry(0.5, 0.45);
  const material = new THREE.MeshLambertMaterial({ color: 0xffff00 });
  const marker = new THREE.Mesh(geometry, material);
  marker.position.set(0.95, 0, 0.15);
  model.add(marker);
  const light = new THREE.AmbientLight();
  scene.add(light);
  bindControl('actor', parameters.child ? model.getObjectByName('Tile') : model);
  bindControl('fill', light);
  return {
    renderAt() {
      light.intensity = 0;
      model.visible = false;
    },
    dispose() { geometry.dispose(); material.dispose(); },
  };
}
`;

export async function renderControlledSceneSmoke(root, src = new URL('../../src/', import.meta.url)) {
  const engine = await import(new URL('index.mjs', src));
  const bin = fileURLToPath(new URL('cli.mjs', src));
  const directory = join(root, 'controlled-scene');
  mkdirSync(directory);
  const cli = async (...args) => {
    try {
      return (
        await run(process.execPath, [bin, ...args], { cwd: directory, windowsHide: true, maxBuffer: 4 * 1024 * 1024 })
      ).stdout;
    } catch (error) {
      throw new Error(`Controlled scene CLI failed: ${error.stderr ?? error.message}`, { cause: error });
    }
  };
  const project = engine.createVideoProject(directory, 'controls', {
    width,
    height,
    fps,
    durationSeconds: seconds(20),
  });
  const model = join(directory, 'actor.glb');
  writeFileSync(model, fixtureGlb());
  await cli('asset', 'register', project, model, 'actor-model');
  engine.registerMediaAsset(project, join(root, 'mixed-scene-blue.mp4'), { id: 'blue' });
  engine.registerMediaAsset(project, join(root, 'mixed-scene-tone.wav'), { id: 'tone' });
  const scaffold = engine.createScene3d(project, 'controlled');
  const controls = [
    { id: 'camera', kind: 'camera', defaults: { position: [0, 0, 4], lookAt: [0, 0, 0], fov: 45 } },
    { id: 'fill', kind: 'ambientLight', defaults: { color: '#ffffff', intensity: 0.9 } },
    { id: 'actor', kind: 'object', defaults: { position: [0, 0, 0], visible: true } },
  ];
  writeFileSync(
    join(project, scaffold.source),
    JSON.stringify({
      ...scaffold.descriptor,
      controls,
      parameters: { y: { type: 'number', default: 0, min: -1, max: 1 }, child: { type: 'boolean', default: false } },
    }),
  );
  writeFileSync(join(project, scaffold.entry), sceneModule);
  const { source, sourceDigest } = engine.inspectScene3d(project, 'controlled');
  const timeline = engine.createProjectTimeline(project);
  for (const [track, assetId] of [
    [timeline.tracks[0], 'blue'],
    [timeline.tracks[1], 'tone'],
  ]) {
    track.clips.push({
      id: assetId,
      assetId,
      timelineStart: 0,
      durationSeconds: seconds(20),
      sourceIn: 0,
      sourceOut: seconds(20),
    });
  }
  const shot = {
    id: 'upper',
    timelineStart: seconds(2),
    compositionTimeOffsetSeconds: seconds(3),
    durationSeconds: seconds(16),
    scene3d: modelScene(source, 0.72),
  };
  const overlay = timeline.tracks[2];
  overlay.clips.push(shot);
  timeline.tracks.push(
    {
      id: 'lower-scene',
      order: 3,
      kind: 'overlay',
      clips: [{ ...shot, id: 'lower', scene3d: modelScene(source, -0.72) }],
    },
    engine.createCaptionTrack(
      {
        schemaVersion: 1,
        durationSeconds: seconds(20),
        words: [{ text: 'controls', start: rangeStart, end: rangeEnd }],
      },
      { trackId: 'caption', order: 4, fontSize: 20, wordHighlight: false },
    ),
  );
  const options = { workers: 1, trustedSceneDigests: [sourceDigest] };
  const optionsPath = join(directory, 'options.json');
  writeFileSync(optionsPath, JSON.stringify(options));
  const timelinePath = join(project, 'timeline.json');
  writeFileSync(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`);
  const render = async (name, projectPath, file, range = false) => {
    const output = join(directory, `${name}.mp4`);
    await cli(
      'timeline',
      range ? 'render-range' : 'render',
      projectPath,
      file,
      ...(range ? [String(rangeStart), String(rangeEnd)] : []),
      output,
      'draft',
      optionsPath,
    );
    const frameCount = range ? rangeFrames : name === 'composed' ? 40 : 20;
    assertAudio(output, seconds(frameCount));
    return decodeFrames(output, frameCount);
  };
  const baseline = await render('baseline', project, timelinePath);
  const edit = { type: 'set-scene-keyframes', trackId: overlay.id, clipId: shot.id };
  const cameraEdit = {
    ...edit,
    target: 'camera',
    property: 'position',
    keyframes: [
      { time: seconds(4), value: [0, 0, 4] },
      { time: seconds(8), value: [0, 0, 5.5] },
    ],
  };
  const variant = async (name, operation) => {
    const operationPath = join(directory, `${name}-op.json`);
    const editedPath = join(project, `${name}.json`);
    writeFileSync(operationPath, JSON.stringify(operation));
    await cli('timeline', 'edit', timelinePath, operationPath, editedPath);
    return editedPath;
  };
  const cameraPath = await variant('camera', cameraEdit);
  const lightPath = await variant('light', {
    ...edit,
    target: 'fill',
    property: 'intensity',
    keyframes: [{ time: seconds(5), value: 0.25 }],
  });
  const objectPath = await variant('object', {
    ...edit,
    target: 'actor',
    property: 'visible',
    keyframes: [{ time: seconds(5), value: false }],
  });
  copyFileSync(cameraPath, timelinePath);
  const cameraFull = await render('camera-full', project, timelinePath);
  const cameraRange = await render('camera-range', project, timelinePath, true);
  const light = await render('light-range', project, lightPath, true);
  const object = await render('object-range', project, objectPath, true);

  let landmarkError = 0;
  let otherShift = 0;
  for (const [index, depth] of [
    [0, 4],
    [2, 4.75],
    [4, 5.5],
    [7, 5.5],
  ]) {
    const frame = cameraRange[index];
    const predicted = width / 2 + (height * 0.95) / (2 * (depth - 0.15) * Math.tan(Math.PI / 8));
    landmarkError = Math.max(landmarkError, Math.abs(marker(frame).x - predicted));
    for (const edited of [frame, light[index], object[index]]) {
      const unaffected = marker(edited, false);
      const original = marker(baseline[rangeStartFrame + index], false);
      otherShift = Math.max(otherShift, Math.abs(unaffected.x - original.x));
      assert(Math.abs(unaffected.brightness - original.brightness) <= 4, 'The second occurrence keeps its light');
    }
  }
  assert(landmarkError <= 1.5, `Projected landmark error ${landmarkError} exceeds 1.5px`);
  assert(otherShift <= 1, `Editing the first occurrence moved the second by ${otherShift}px`);
  const bright = marker(baseline[7]).brightness;
  const dim = marker(light[4]).brightness;
  assert(bright - dim > 35 && marker(light[4]).count > 100, 'The first marker dims without disappearing');
  assert(marker(object[0]).count > 100 && marker(object[4]).count === 0, 'The first marker follows step visibility');
  assert(cameraFull[7][2] > 160, 'Video is visible under the scene');
  assert(
    cameraFull[7].some(
      (value, offset, data) => offset % 3 === 0 && value > 205 && data[offset + 1] > 205 && data[offset + 2] > 205,
    ),
    'Caption is visible',
  );
  const rangeError = compareFrames(cameraFull.slice(rangeStartFrame, rangeStartFrame + rangeFrames), cameraRange);

  const edited = JSON.parse(readFileSync(timelinePath, 'utf8'));
  const archive = join(directory, 'controls.aivee');
  await cli('project', 'save', project, archive);
  const { projectPath: relocated } = JSON.parse(
    await cli('project', 'open', archive, 'reopened', join(directory, 'relocated')),
  );
  const reopened = await render('relocated', relocated, join(relocated, 'timeline.json'), true);
  const relocatedError = compareFrames(cameraRange, reopened);

  engine.exportProjectTemplate(project, join(directory, 'template'));
  const spec = join(directory, 'compose.json');
  writeFileSync(
    spec,
    JSON.stringify({
      schemaVersion: 1,
      sections: [
        { id: 'first', template: 'template' },
        { id: 'second', template: 'template' },
      ],
    }),
  );
  const { template } = engine.composeProjectTemplates(spec, join(directory, 'composed-template'));
  const composedProject = join(template, 'project');
  const composedPath = join(composedProject, 'timeline.json');
  const composed = JSON.parse(readFileSync(composedPath, 'utf8'));
  const upper = composed.tracks
    .flatMap((track) => track.clips.map((clip) => ({ track, clip })))
    .filter(({ clip }) => clip.id.endsWith('-clip-upper'));
  assert.equal(upper.length, 2);
  assert.notEqual(upper[0].clip.scene3d.assets.actor.assetId, upper[1].clip.scene3d.assets.actor.assetId);
  for (const { track, clip } of upper) {
    const view = engine.inspectTimeline(
      composed,
      {
        schemaVersion: 1,
        view: 'scene-controls',
        trackId: track.id,
        clipId: clip.id,
        sourceTimeSeconds: seconds(11),
        target: 'camera',
        property: 'position',
      },
      { projectPath: composedProject },
    );
    assert.deepEqual(view.matches[0].controls[0].channels.position.keyframes, cameraEdit.keyframes);
  }
  engine.editTimelineFile(composedPath, {
    ...edit,
    trackId: upper[1].track.id,
    clipId: upper[1].clip.id,
    target: 'actor',
    property: 'visible',
    keyframes: [{ time: 0, value: false }],
  });
  const composedFrames = await render('composed', composedProject, composedPath);
  assert(marker(composedFrames[7]).count > 100 && marker(composedFrames[27]).count === 0);
  assert(Math.abs(marker(composedFrames[7], false).x - marker(composedFrames[27], false).x) <= 1);

  const conflict = join(directory, 'conflict.glb');
  writeFileSync(
    conflict,
    fixtureGlb((gltf) => {
      const animation = gltf.animations[0];
      animation.channels[0].target.path = 'translation';
      const accessor = gltf.accessors[animation.samplers[0].output];
      accessor.type = 'VEC3';
      accessor.bufferView = gltf.accessors[0].bufferView;
    }),
  );
  const asset = engine.registerMediaAsset(project, conflict, { id: 'conflict' });
  edited.assets.push(asset);
  edited.tracks[2].clips[0].scene3d.assets.actor.assetId = asset.id;
  edited.tracks[2].clips[0].scene3d.parameters.child = true;
  writeFileSync(timelinePath, JSON.stringify(edited));
  await assert.rejects(
    cli(
      'timeline',
      'render-range',
      project,
      timelinePath,
      String(rangeStart),
      String(seconds(8)),
      join(directory, 'conflict.mp4'),
      'draft',
      optionsPath,
    ),
    /actor.position conflicts with embedded animation/,
  );

  console.log(
    `Scene controls smoke passed (20/15/15/40 frames, max landmark error ${landmarkError.toFixed(3)}px, ` +
      `neighbor shift ${otherShift.toFixed(3)}px, brightness ${bright.toFixed(1)}→${dim.toFixed(1)}, ` +
      `range mean RGB ${rangeError.toFixed(3)}/255, relocated ${relocatedError.toFixed(3)}/255, verified audio duration).`,
  );
}

function marker(rgb, upper = true) {
  let sum = 0;
  let count = 0;
  let brightness = 0;
  for (let row = upper ? 23 : 105; row < (upper ? 77 : 158); row++) {
    for (let column = 188; column < 250; column++) {
      const offset = (row * width + column) * 3;
      const red = rgb[offset];
      const green = rgb[offset + 1];
      const blue = rgb[offset + 2];
      if (red < 55 || green < 55 || blue > 0.55 * Math.min(red, green)) continue;
      sum += column + 0.5;
      brightness += (red + green) / 2;
      count++;
    }
  }
  return { x: sum / count, brightness: brightness / count, count };
}

function compareFrames(expected, actual) {
  let worst = 0;
  for (const [index, frame] of expected.entries()) {
    const other = actual[index];
    const error = frame.reduce((sum, value, byte) => sum + Math.abs(value - other[byte]), 0) / frame.length;
    worst = Math.max(worst, error);
    for (const upper of [true, false]) assert(Math.abs(marker(frame, upper).x - marker(other, upper).x) <= 1);
  }
  assert(worst <= 2, `Worst frame mean RGB error ${worst} exceeds 2/255`);
  return worst;
}

function assertAudio(path, duration) {
  const actual = assertTone(path);
  assert(Math.abs(actual - duration) <= 0.05, `Audio duration ${actual}s differs from ${duration}s by over 50ms`);
}
