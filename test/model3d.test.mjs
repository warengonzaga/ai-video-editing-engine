import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  createProjectTimeline,
  createScene3d,
  createVideoProject,
  editTimelineFile,
  exportProjectTemplate,
  inspectModelAsset,
  inspectScene3d,
  listProjectAssets,
  openProjectPackage,
  previewTimelineEdit,
  registerMediaAsset,
  registerMediaAssetAsync,
  relinkProjectAssetAsync,
  renderTimelineAsync,
  saveProjectPackage,
  timelineFingerprint,
  undoTimelineFile,
  unregisterProjectAsset,
  validateTimeline,
} from '../src/index.mjs';
import { readTrustedScenes, sceneCaptureRevision } from '../src/scene/capture.mjs';
import { fixtureGlb, modelScene } from './fixtures/model-glb.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const run = promisify(execFile);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'aivee-model-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const project = createVideoProject(root, 'model', { durationSeconds: 2, width: 320, height: 180 });
  const file = join(root, 'actor.glb');
  writeFileSync(file, fixtureGlb());
  return { root, project, file, timelinePath: join(project, 'timeline.json') };
}

function withScene(project, timelinePath, scene) {
  const timeline = createProjectTimeline(project);
  delete scene.parameters;
  timeline.tracks[2].clips.push({ id: 'actor', timelineStart: 0, durationSeconds: 2, scene3d: scene });
  writeFileSync(timelinePath, JSON.stringify(timeline));
  return timeline;
}

test('model registration and bounded CLI/JS inspection are data-only and require no ffprobe', async (context) => {
  const { root, project, file, timelinePath } = fixture(context);
  const scaffold = createScene3d(project, 'example');
  writeFileSync(join(project, scaffold.entry), 'throw new Error("authored module executed");\n');
  writeFileSync(
    file,
    fixtureGlb((gltf) => {
      for (let index = 0; index < 34; index++) gltf.nodes.push({ name: 'a'.repeat(200) });
    }),
  );
  const env = { ...process.env, PATH: join(root, 'no-bin') };
  const call = (...args) => run(process.execPath, [cli, ...args], { env });
  const { stdout } = await call('asset', 'register', project, file, 'actor-model');
  const asset = JSON.parse(stdout);
  assert.deepEqual(asset, {
    id: 'actor-model',
    path: 'assets/actor-model.glb',
    type: 'model3d',
    sizeBytes: readFileSync(file).length,
    sha256: hash(readFileSync(file)),
  });
  const timeline = withScene(project, timelinePath, modelScene(scaffold.source));
  const info = inspectModelAsset(project, asset.id);
  assert.deepEqual(JSON.parse((await call('asset', 'inspect', project, asset.id)).stdout), info);
  assert.deepEqual(info.animations, [{ name: 'Slide', durationSeconds: 1, channels: 1 }]);
  assert.deepEqual(info.dependencies, { external: [], images: [{ mimeType: 'image/png', width: 2, height: 2 }] });
  assert.equal(info.nodes.length, 32);
  assert.equal(info.nodes[1].name.length, 128);
  assert.equal(info.counts.nodes, 35);
  assert.equal(info.truncated.nodes, true);
  await call('timeline', 'validate', timelinePath, project);
  assert.throws(() => unregisterProjectAsset(project, asset.id), /still used.*overlay-main\/actor/);
  await assert.rejects(renderTimelineAsync(project, timeline, join(root, 'blocked.mp4')), {
    code: 'SCENE_TRUST_REQUIRED',
  });
  const archive = join(root, 'model.aivee');
  await saveProjectPackage(project, archive);
  const opened = await openProjectPackage(archive, 'relocated', { projectsDirectory: join(root, 'opens') });
  assert.deepEqual(inspectModelAsset(opened.projectPath, asset.id), info);
  assert.equal(
    readFileSync(join(opened.projectPath, scaffold.entry), 'utf8'),
    'throw new Error("authored module executed");\n',
  );
});

test('invalid GLBs fail before publication and a valid external-image GLB makes zero requests', async (context) => {
  const { root, project, file, timelinePath } = fixture(context);
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(() => server.close());
  const external = fixtureGlb((gltf) => {
    gltf.images[0] = { uri: `http://127.0.0.1:${server.address().port}/texture.png` };
  });
  const chunk = fixtureGlb();
  chunk.writeUInt32LE(0x7fff_fffc, 12);
  const invalid = [
    [external, 'MODEL_EXTERNAL_RESOURCE'],
    [chunk, 'MODEL_GLB_INVALID'],
    [
      fixtureGlb((gltf) => {
        gltf.extensionsRequired = ['KHR_draco_mesh_compression'];
      }),
      'MODEL_UNSUPPORTED',
    ],
    [
      fixtureGlb((gltf) => {
        gltf.images[0].mimeType = 'image/webp';
      }),
      'MODEL_UNSUPPORTED',
    ],
    [
      fixtureGlb((gltf) => {
        gltf.images[0].bufferView = 99;
      }),
      'MODEL_GLB_INVALID',
    ],
    [
      fixtureGlb((gltf) => {
        gltf.bufferViews[0].byteLength = 16_000_000;
      }),
      'MODEL_GLB_INVALID',
    ],
    [
      fixtureGlb((gltf) => {
        gltf.accessors[0].byteOffset = 1;
      }),
      'MODEL_GLB_INVALID',
    ],
    [
      fixtureGlb((gltf) => {
        gltf.nodes[0].children = [0];
      }),
      'MODEL_GLB_INVALID',
    ],
    [
      fixtureGlb((gltf) => {
        gltf.nodes = Array.from({ length: 513 }, () => ({}));
      }),
      'MODEL_LIMIT',
    ],
    [
      fixtureGlb((gltf) => {
        gltf.asset.extras = { padding: ' '.repeat(1024 * 1024) };
      }),
      'MODEL_LIMIT',
    ],
    [
      fixtureGlb((gltf, bin) => {
        bin.writeUInt32BE(4097, gltf.bufferViews.at(-1).byteOffset + 16);
      }),
      'MODEL_LIMIT',
    ],
  ];
  invalid.push(
    [
      fixtureGlb((gltf, bin) => {
        const output = gltf.animations[0].samplers[0].output;
        bin.writeFloatLE(NaN, gltf.bufferViews[gltf.accessors[output].bufferView].byteOffset + 4);
      }),
      'MODEL_GLB_INVALID',
    ],
    [
      fixtureGlb((gltf, bin) => {
        const indices = gltf.meshes[0].primitives[0].indices;
        bin.writeUInt16LE(4, gltf.bufferViews[gltf.accessors[indices].bufferView].byteOffset);
      }),
      'MODEL_GLB_INVALID',
    ],
    [
      fixtureGlb((gltf) => {
        gltf.animations[0].parameters = [0, 1];
      }),
      'MODEL_UNSUPPORTED',
    ],
    [
      fixtureGlb((gltf) => {
        gltf.buffers[0].type = 'text';
      }),
      'MODEL_GLB_INVALID',
    ],
    [
      fixtureGlb((gltf) => {
        gltf.cameras = [{ type: 'perspective' }];
      }),
      'MODEL_GLB_INVALID',
    ],
    [
      fixtureGlb((gltf) => {
        const uv = gltf.accessors[gltf.meshes[0].primitives[0].attributes.TEXCOORD_0];
        Object.assign(gltf.bufferViews[uv.bufferView], { byteStride: 12, byteLength: 48 });
        uv.sparse = { count: 1, indices: { bufferView: 3, componentType: 5123 }, values: { bufferView: 4 } };
      }),
      'MODEL_UNSUPPORTED',
    ],
    [
      fixtureGlb((gltf) => {
        gltf.nodes.push({}, { mesh: 0, skin: 0 });
        gltf.scenes[0].nodes.push(1, 2);
        gltf.skins = [{ joints: [1] }];
        const { attributes } = gltf.meshes[0].primitives[0];
        attributes.JOINTS_0 = attributes.POSITION;
        attributes.WEIGHTS_0 = attributes.POSITION;
      }),
      'MODEL_UNSUPPORTED',
    ],
    [
      fixtureGlb((gltf) => {
        const index = gltf.accessors[0].bufferView;
        Object.assign(gltf.bufferViews[index], { byteStride: 16, byteLength: 60 });
      }),
      'MODEL_UNSUPPORTED',
    ],
  );
  const original = readFileSync(timelinePath);
  for (const [bytes, code] of invalid) {
    writeFileSync(file, bytes);
    await assert.rejects(registerMediaAssetAsync(project, file, { id: 'actor-model' }), {
      code,
      assetId: 'actor-model',
    });
    assert(!existsSync(join(project, 'assets/actor-model.glb')));
  }
  truncateSync(file, 32 * 1024 * 1024 + 1);
  assert.throws(() => registerMediaAsset(project, file), { code: 'MODEL_LIMIT', assetId: 'actor' });
  assert.equal(requests, 0);
  assert.deepEqual(listProjectAssets(project).assets, []);
  assert.deepEqual(readFileSync(timelinePath), original);
  if (process.platform !== 'win32') {
    const link = join(root, 'link.glb');
    symlinkSync(file, link);
    assert.throws(() => registerMediaAsset(project, link), { code: 'MODEL_SOURCE_SYMLINK', assetId: 'link' });
  }
});

test('binding edits, catalog changes and model files preserve trust and invalidate capture identity', async (context) => {
  const { root, project, file, timelinePath } = fixture(context);
  const asset = registerMediaAsset(project, file, { id: 'actor-model' });
  const scaffold = createScene3d(project, 'example');
  const scene = modelScene(scaffold.source);
  const timeline = withScene(project, timelinePath, scene);
  const digests = [inspectScene3d(project, 'example').sourceDigest];
  const captureIdentity = () =>
    sceneCaptureRevision(readTrustedScenes(project, JSON.parse(readFileSync(timelinePath)), digests));
  const originalRevision = captureIdentity();
  assert.equal(originalRevision.models[0].sha256, asset.sha256);
  const operation = {
    type: 'set-scene-binding',
    trackId: 'overlay-main',
    clipId: 'actor',
    bindingId: 'motion',
    animation: { ...scene.animations[0], sourceOffsetSeconds: 0.5 },
  };
  delete operation.animation.id;
  const preview = previewTimelineEdit(timeline, operation, { projectPath: project });
  assert.equal(preview.changes[0].after.scene3d.animations[0].sourceOffsetSeconds, 0.5);
  editTimelineFile(timelinePath, operation);
  const edited = JSON.parse(readFileSync(timelinePath));
  assert.notEqual(timelineFingerprint(edited), timelineFingerprint(timeline));
  undoTimelineFile(timelinePath);
  assert.equal(JSON.parse(readFileSync(timelinePath)).tracks[2].clips[0].scene3d.animations[0].sourceOffsetSeconds, 0);

  for (const animation of [
    { clip: 'Missing', code: 'MODEL_ANIMATION_NAME' },
    { sourceOffsetSeconds: 1.01, code: 'MODEL_ANIMATION_OFFSET' },
  ]) {
    const { code, ...fields } = animation;
    assert.throws(
      () =>
        previewTimelineEdit(
          timeline,
          { ...operation, animation: { ...operation.animation, ...fields } },
          { projectPath: project },
        ),
      { code, assetId: asset.id },
    );
  }
  for (const fields of [{ rate: 0 }, { loop: 'forever' }, { sourceOffsetSeconds: -1 }]) {
    const invalid = structuredClone(timeline);
    Object.assign(invalid.tracks[2].clips[0].scene3d.animations[0], fields);
    assert.throws(() => validateTimeline(invalid), /invalid or duplicate scene animation binding/);
  }
  const invalid = structuredClone(timeline);
  invalid.tracks[2].clips[0].scene3d.animations.push({ ...scene.animations[0], id: 'another' });
  assert.throws(() => validateTimeline(invalid), /invalid or duplicate scene animation binding/);
  invalid.assets[0].path = 'assets/../actor-model.glb';
  assert.throws(() => validateTimeline(invalid), { code: 'MODEL_PATH_INVALID', assetId: asset.id });

  writeFileSync(
    file,
    fixtureGlb((gltf) => {
      gltf.animations.push(gltf.animations[0]);
    }),
  );
  await assert.rejects(relinkProjectAssetAsync(project, asset.id, file), {
    code: 'MODEL_ANIMATION_NAME',
    assetId: asset.id,
  });
  assert.deepEqual(captureIdentity(), originalRevision);
  for (const mutate of [
    (gltf) => {
      gltf.nodes.push({ mesh: 0 });
      gltf.scenes.push({ nodes: [1] });
      gltf.animations[0].channels[0].target.node = 1;
    },
    (gltf) => {
      gltf.nodes.push({ mesh: 0 });
      gltf.nodes[0].children = [1];
    },
  ]) {
    writeFileSync(file, fixtureGlb(mutate));
    await assert.rejects(relinkProjectAssetAsync(project, asset.id, file), {
      code: 'MODEL_ANIMATION_TARGET',
      assetId: asset.id,
    });
  }
  assert.deepEqual(captureIdentity(), originalRevision);
  const modelPath = join(project, asset.path);
  writeFileSync(modelPath, readFileSync(file));
  await assert.rejects(saveProjectPackage(project, join(root, 'altered.aivee')), {
    code: 'MODEL_INTEGRITY',
    assetId: asset.id,
  });
  assert.throws(() => exportProjectTemplate(project, join(root, 'bad-template')), {
    code: 'MODEL_INTEGRITY',
    assetId: asset.id,
  });
  assert.throws(captureIdentity, { code: 'MODEL_INTEGRITY', assetId: asset.id });
  rmSync(modelPath);
  assert.throws(() => inspectModelAsset(project, asset.id), { code: 'MODEL_SOURCE_MISSING', assetId: asset.id });
  if (process.platform !== 'win32') {
    symlinkSync(file, modelPath);
    assert.throws(() => inspectModelAsset(project, asset.id), { code: 'MODEL_SOURCE_SYMLINK', assetId: asset.id });
    rmSync(modelPath);
    const sections = join(project, 'sections');
    mkdirSync(sections);
    symlinkSync(project, join(sections, 'escape'), 'dir');
    invalid.assets[0].path = 'sections/escape/assets/actor-model.glb';
    invalid.tracks[2].clips[0].scene3d.animations.pop();
    assert.throws(() => readTrustedScenes(project, invalid, digests), {
      code: 'MODEL_SOURCE_SYMLINK',
      assetId: asset.id,
    });
    rmSync(join(sections, 'escape'));
  }
  writeFileSync(
    file,
    fixtureGlb((gltf) => {
      gltf.asset.generator = 'AIVEE relink fixture';
    }),
  );
  const replacement = await relinkProjectAssetAsync(project, asset.id, file);
  assert.notEqual(replacement.sha256, asset.sha256);
  assert.notEqual(timelineFingerprint(JSON.parse(readFileSync(timelinePath))), timelineFingerprint(timeline));
  assert.notDeepEqual(captureIdentity(), originalRevision);
  assert.equal(inspectScene3d(project, 'example').sourceDigest, digests[0]);
});

test('templates and packages verify catalog-only models before publication', async (context) => {
  const { root, project, file, timelinePath } = fixture(context);
  const original = readFileSync(timelinePath);
  const asset = registerMediaAsset(project, file);
  writeFileSync(timelinePath, original);
  writeFileSync(
    join(project, asset.path),
    fixtureGlb((gltf) => {
      gltf.meshes[0].weights = [0.5];
    }),
  );
  const failure = { code: 'MODEL_INTEGRITY', assetId: asset.id };
  assert.throws(() => exportProjectTemplate(project, join(root, 'template')), failure);
  assert(!existsSync(join(root, 'template')));
  await assert.rejects(saveProjectPackage(project, join(root, 'catalog-only.aivee')), failure);
});
