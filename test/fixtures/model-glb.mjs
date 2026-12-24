// Synthetic fixture. The mesh, morph keys and PNG were authored for this test.
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4Za6s8UGDAUIBACYQBSk0yx2/AAAAAElFTkSuQmCC',
  'base64',
);

export function fixtureGlb(edit = () => {}) {
  const binary = [];
  const bufferViews = [];
  const accessors = [];
  let byteLength = 0;
  function view(bytes) {
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.length });
    const padding = Buffer.alloc((4 - (bytes.length % 4)) % 4);
    binary.push(bytes, padding);
    byteLength += bytes.length + padding.length;
    return bufferViews.length - 1;
  }
  function accessor(values, type, count, { componentType = 5126, ...range } = {}) {
    const bytes = Buffer.alloc(values.length * (componentType === 5126 ? 4 : 2));
    values.forEach((value, index) => {
      if (componentType === 5126) bytes.writeFloatLE(value, index * 4);
      else bytes.writeUInt16LE(value, index * 2);
    });
    accessors.push({ bufferView: view(bytes), componentType, type, count, ...range });
    return accessors.length - 1;
  }

  // At weight w, a 0.72 x 0.54 plane centered at x = -0.95 + 1.9*w.
  const position = accessor([-1.31, -0.27, 0, -0.59, -0.27, 0, -0.59, 0.27, 0, -1.31, 0.27, 0], 'VEC3', 4, {
    min: [-1.31, -0.27, 0],
    max: [-0.59, 0.27, 0],
  });
  const uv = accessor([0, 0, 1, 0, 1, 1, 0, 1], 'VEC2', 4);
  const morph = accessor([1.9, 0, 0, 1.9, 0, 0, 1.9, 0, 0, 1.9, 0, 0], 'VEC3', 4, {
    min: [1.9, 0, 0],
    max: [1.9, 0, 0],
  });
  const indices = accessor([0, 1, 2, 0, 2, 3], 'SCALAR', 6, { componentType: 5123 });
  const time = accessor([0, 1], 'SCALAR', 2, { min: [0], max: [1] });
  const weights = accessor([0, 1], 'SCALAR', 2);
  const image = view(png);
  const gltf = {
    asset: { version: '2.0', generator: 'AIVEE synthetic model test' },
    extensionsUsed: ['KHR_materials_unlit'],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Tile', mesh: 0 }],
    meshes: [
      {
        name: 'Tile mesh',
        weights: [0.125],
        primitives: [
          { attributes: { POSITION: position, TEXCOORD_0: uv }, indices, material: 0, targets: [{ POSITION: morph }] },
        ],
      },
    ],
    materials: [
      {
        name: 'Test texture',
        extensions: { KHR_materials_unlit: {} },
        pbrMetallicRoughness: {
          baseColorTexture: { index: 0 },
        },
      },
    ],
    images: [{ mimeType: 'image/png', bufferView: image }],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{ magFilter: 9728, minFilter: 9728 }],
    animations: [
      {
        name: 'Slide',
        channels: [{ sampler: 0, target: { node: 0, path: 'weights' } }],
        samplers: [{ input: time, output: weights }],
      },
    ],
    accessors,
    bufferViews,
    buffers: [{ byteLength }],
  };
  const bin = Buffer.concat(binary);
  edit(gltf, bin);
  const json = Buffer.from(JSON.stringify(gltf));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const bytes = Buffer.alloc(28 + jsonLength + bin.length);
  bytes.write('glTF', 0);
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(jsonLength, 12);
  bytes.write('JSON', 16);
  bytes.fill(0x20, 20, 20 + jsonLength);
  json.copy(bytes, 20);
  bytes.writeUInt32LE(bin.length, 20 + jsonLength);
  bytes.write('BIN', 24 + jsonLength);
  bin.copy(bytes, 28 + jsonLength);
  return bytes;
}

export const modelSceneSource = `
export function createScene({ THREE, scene, camera, parameters, loadModel }) {
  const model = loadModel('actor');
  if (!(model instanceof THREE.Group)) throw new Error('Expected an object from the capture Three.js runtime');
  camera.position.z = 4;
  model.position.y = parameters.y;
  scene.add(model);
  const tile = model.getObjectByName('Tile');
  return {
    renderAt() {
      window.modelWeights ??= {};
      window.modelWeights[parameters.y] = tile.morphTargetInfluences[0];
    },
    dispose() {},
  };
}
`;

export function modelScene(source, y = 0, overrides = {}) {
  return {
    source,
    parameters: { y },
    assets: { actor: { assetId: 'actor-model' } },
    animations: [
      {
        id: 'motion',
        target: 'actor',
        clip: 'Slide',
        startSeconds: 0.25,
        sourceOffsetSeconds: 0,
        rate: 1,
        loop: 'repeat',
        ...overrides,
      },
    ],
  };
}
