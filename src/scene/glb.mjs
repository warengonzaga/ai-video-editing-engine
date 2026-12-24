import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { dirname, parse, resolve } from 'node:path';
import { crc32 } from 'node:zlib';
import { resolveProjectSource } from '../project/composition-sources.mjs';

export const MAX_GLB_BYTES = 32 * 1024 * 1024;
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_DECODED_BYTES = 128 * 1024 * 1024;
const MAX_ACCESSOR_ELEMENTS = 4_000_000;
const MAX_IMAGE_EDGE = 4096;
const SUMMARY_ITEMS = 32;
const limits = {
  buffers: 1,
  bufferViews: 4096,
  accessors: 4096,
  images: 32,
  textures: 64,
  samplers: 64,
  materials: 256,
  meshes: 256,
  nodes: 512,
  skins: 32,
  animations: 64,
  scenes: 16,
  cameras: 32,
};
const shapes = { SCALAR: [1, 1], VEC2: [2, 1], VEC3: [3, 1], VEC4: [4, 1], MAT2: [2, 2], MAT3: [3, 3], MAT4: [4, 4] };
const componentBytes = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const supportedExtension = 'KHR_materials_unlit';

export function modelError(code, id, message, cause) {
  return Object.assign(new Error(`${code}: model ${JSON.stringify(id)} ${message}.`, { cause }), { code, assetId: id });
}

function check(condition, id, message, code = 'MODEL_GLB_INVALID') {
  if (!condition) throw modelError(code, id, message);
}

function uint(value, max) {
  return Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validateModelRecord(asset) {
  check(
    typeof asset.id === 'string' && /^[a-z][a-z0-9-]*$/.test(asset.id),
    asset.id,
    'requires a valid asset id',
    'MODEL_RECORD_INVALID',
  );
  check(
    typeof asset.path === 'string' &&
      /^(?:sections\/[a-z][a-z0-9-]*\/)*assets\/[a-z][a-z0-9-]*\.glb$/.test(asset.path) &&
      !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\.glb$/i.test(asset.path.split('/').at(-1)),
    asset.id,
    'requires a portable project-relative .glb asset path',
    'MODEL_PATH_INVALID',
  );
  check(
    uint(asset.sizeBytes, MAX_GLB_BYTES) &&
      asset.sizeBytes >= 20 &&
      typeof asset.sha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(asset.sha256) &&
      asset.proxies === undefined,
    asset.id,
    'requires byte length and SHA-256 without proxies',
    'MODEL_RECORD_INVALID',
  );
}

export function checkModelSource(path, id, { directory = false } = {}) {
  let current = path;
  while (current !== parse(current).root) {
    const info = lstatSync(current, { throwIfNoEntry: false });
    check(info, id, 'file is missing', 'MODEL_SOURCE_MISSING');
    if (info.isSymbolicLink()) {
      // macOS exposes its system temporary directories through these fixed aliases.
      const systemAlias =
        process.platform === 'darwin' &&
        current !== path &&
        (current === '/var' || current === '/tmp') &&
        realpathSync(current) === `/private${current}`;
      check(systemAlias, id, 'source traverses a symbolic link', 'MODEL_SOURCE_SYMLINK');
      break;
    }
    if (current === path && !directory) {
      check(info.isFile(), id, 'source must be a regular file', 'MODEL_PATH_INVALID');
      check(info.size <= MAX_GLB_BYTES, id, 'file exceeds the 32 MiB limit', 'MODEL_LIMIT');
    } else {
      check(info.isDirectory(), id, 'source must traverse regular directories', 'MODEL_PATH_INVALID');
    }
    current = dirname(current);
  }
}

export function readGlbFile(path, id, expected) {
  let descriptor;
  try {
    descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const info = fstatSync(descriptor);
    check(info.isFile(), id, 'source must be a regular file', 'MODEL_PATH_INVALID');
    check(info.size <= MAX_GLB_BYTES, id, 'file exceeds the 32 MiB limit', 'MODEL_LIMIT');
    check(!expected || expected.sizeBytes === info.size, id, 'byte length has changed', 'MODEL_INTEGRITY');
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = readSync(descriptor, bytes, offset, bytes.length - offset, offset);
      check(read > 0, id, 'changed while being read', 'MODEL_INTEGRITY');
      offset += read;
    }
    check(fstatSync(descriptor).size === bytes.length, id, 'changed while being read', 'MODEL_INTEGRITY');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    check(!expected || expected.sha256 === sha256, id, 'SHA-256 has changed', 'MODEL_INTEGRITY');
    return { bytes, sha256, ...parseGlb(bytes, id) };
  } catch (error) {
    if (error.assetId) throw error;
    const code = { ENOENT: 'MODEL_SOURCE_MISSING', ELOOP: 'MODEL_SOURCE_SYMLINK' }[error.code] ?? 'MODEL_SOURCE_READ';
    throw modelError(code, id, 'could not read the GLB file', error);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

export function readProjectModel(projectPath, asset, included) {
  validateModelRecord(asset);
  const root = resolve(projectPath);
  const path = resolveProjectSource(root, asset.path, included, (code, message) =>
    modelError(code.replace('COMPOSITION_SOURCE', 'MODEL_SOURCE'), asset.id, `${asset.path} ${message}`),
  );
  checkModelSource(path, asset.id);
  return readGlbFile(path, asset.id, asset);
}

function parseGlb(bytes, id) {
  check(
    bytes.length >= 20 &&
      bytes.readUInt32LE(0) === 0x46546c67 &&
      bytes.readUInt32LE(4) === 2 &&
      bytes.readUInt32LE(8) === bytes.length,
    id,
    'has an invalid GLB 2.0 header',
  );
  function chunk(offset, type) {
    check(offset + 8 <= bytes.length, id, 'has a truncated chunk header');
    const length = bytes.readUInt32LE(offset);
    const end = offset + 8 + length;
    check(
      length % 4 === 0 && end <= bytes.length && bytes.readUInt32LE(offset + 4) === type,
      id,
      'has an invalid chunk size or type',
    );
    return bytes.subarray(offset + 8, end);
  }
  const json = chunk(12, 0x4e4f534a);
  check(json.length <= MAX_JSON_BYTES, id, 'JSON exceeds the 1 MiB limit', 'MODEL_LIMIT');
  const binOffset = 20 + json.length;
  const bin = binOffset < bytes.length ? chunk(binOffset, 0x004e4942) : Buffer.alloc(0);
  check(
    binOffset === bytes.length || binOffset + 8 + bin.length === bytes.length,
    id,
    'has unexpected trailing chunks',
  );

  let gltf;
  try {
    gltf = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
  } catch (error) {
    throw modelError('MODEL_GLB_INVALID', id, 'has invalid UTF-8 JSON', error);
  }
  check(
    record(gltf) && gltf.asset?.version === '2.0' && [undefined, '2.0'].includes(gltf.asset.minVersion),
    id,
    'requires glTF asset version 2.0',
  );
  validateJson(gltf, id);
  for (const [key, limit] of Object.entries(limits)) {
    if (!Object.hasOwn(gltf, key)) gltf[key] = [];
    check(Array.isArray(gltf[key]) && gltf[key].every(record), id, `has invalid ${key}`);
    check(gltf[key].length <= limit, id, `exceeds the ${key} count limit (${limit})`, 'MODEL_LIMIT');
  }
  const bufferLength = gltf.buffers[0]?.byteLength;
  check(
    gltf.buffers.length === 1 &&
      gltf.buffers[0].type === undefined &&
      uint(bufferLength, bin.length) &&
      bufferLength > 0 &&
      bin.length - bufferLength <= 3 &&
      bin.subarray(bufferLength).every((byte) => byte === 0),
    id,
    'requires a single embedded BIN buffer with valid padding',
  );
  const viewBytes = validateViews(gltf.bufferViews, bufferLength, id);
  const { decodedBytes, readScalar } = validateAccessors(gltf, bin, id);
  const { images, textureBytes } = validateTextures(gltf, bin, id);
  const graph = validateSceneGraph(gltf, readScalar, id);
  const totalDecodedBytes = viewBytes + decodedBytes + textureBytes + graph.expandedBytes;
  check(totalDecodedBytes <= MAX_DECODED_BYTES, id, 'exceeds the 128 MiB decoded data budget', 'MODEL_LIMIT');
  const animations = readAnimations(gltf, readScalar, graph, id);
  const metadata = {
    counts: Object.fromEntries(Object.keys(limits).map((key) => [key, gltf[key].length])),
    truncated: {},
    dependencies: { external: [], images },
  };
  for (const key of ['nodes', 'meshes', 'skins', 'materials', 'animations']) {
    const entries = key === 'animations' ? animations : gltf[key].map(({ name }) => ({ name: name ?? null }));
    metadata.truncated[key] = entries.length > SUMMARY_ITEMS || entries.some(({ name }) => name?.length > 128);
    metadata[key] = entries
      .slice(0, SUMMARY_ITEMS)
      .map(({ name, ...rest }) => ({ name: name?.slice(0, 128) ?? null, ...rest }));
  }
  return { metadata, animations, decodedBytes: totalDecodedBytes };
}

function validateJson(gltf, id) {
  for (const key of ['extensionsUsed', 'extensionsRequired']) {
    const values = gltf[key];
    check(
      values === undefined || (Array.isArray(values) && values.every((value) => value === supportedExtension)),
      id,
      `declares an unsupported extension in ${key}`,
      'MODEL_UNSUPPORTED',
    );
  }
  const pending = [{ value: gltf, depth: 0 }];
  while (pending.length) {
    const { value, depth } = pending.pop();
    if (value === null || typeof value !== 'object') continue;
    check(depth <= 48, id, 'exceeds the JSON depth limit (48)', 'MODEL_LIMIT');
    for (const [key, child] of Object.entries(value)) {
      if (key === 'uri') throw modelError('MODEL_EXTERNAL_RESOURCE', id, 'contains a URI');
      if (key === 'extensions') {
        check(
          record(child) && Object.keys(child).every((name) => name === supportedExtension),
          id,
          'contains an unsupported extension or codec',
          'MODEL_UNSUPPORTED',
        );
      }
      if (key === 'name') check(typeof child === 'string', id, 'contains a non-string name');
      check(!['__proto__', 'prototype', 'constructor'].includes(key), id, 'contains an unsafe property name');
      if (typeof child === 'number') check(Number.isFinite(child), id, 'contains a non-finite number');
      if (child !== null && typeof child === 'object') pending.push({ value: child, depth: depth + 1 });
    }
  }
}

function validateViews(views, bufferLength, id) {
  let size = 0;
  for (const view of views) {
    const offset = view.byteOffset ?? 0;
    check(
      view.buffer === 0 &&
        uint(offset, bufferLength) &&
        uint(view.byteLength, bufferLength - offset) &&
        view.byteLength > 0,
      id,
      'has an out-of-bounds buffer view',
    );
    check(
      view.byteStride === undefined ||
        (uint(view.byteStride, 252) && view.byteStride >= 4 && view.byteStride % 4 === 0),
      id,
      'has an invalid buffer view stride',
    );
    size += view.byteLength;
    check(size <= MAX_DECODED_BYTES, id, 'exceeds the 128 MiB buffer view budget', 'MODEL_LIMIT');
  }
  return size;
}

function referenced(array, index, id, field) {
  check(uint(index, array.length - 1), id, `has an invalid ${field} reference`);
  return array[index];
}

function validateAccessors(gltf, bin, id) {
  let decodedBytes = 0;
  function span(reference, offset, count, itemBytes, alignment, strided = true) {
    const view = referenced(gltf.bufferViews, reference, id, 'buffer view');
    const base = view.byteOffset ?? 0;
    const stride = view.byteStride ?? itemBytes;
    check(
      uint(offset, view.byteLength) &&
        offset % alignment === 0 &&
        (base + offset) % alignment === 0 &&
        stride >= itemBytes &&
        stride % alignment === 0 &&
        (strided || view.byteStride === undefined) &&
        offset + (count - 1) * stride + itemBytes <= view.byteLength,
      id,
      'has an out-of-bounds or unaligned accessor',
    );
    if (stride !== itemBytes) {
      check(
        (offset % stride) + itemBytes <= stride && (Math.floor(offset / stride) + count) * stride <= view.byteLength,
        id,
        'requires complete r180-compatible interleaved accessor rows',
        'MODEL_UNSUPPORTED',
      );
    }
    return { start: base + offset, stride };
  }
  const layouts = gltf.accessors.map((accessor) => {
    const { type, componentType, count, sparse } = accessor;
    const size = componentBytes[componentType];
    check(
      Object.hasOwn(shapes, type) &&
        Object.hasOwn(componentBytes, componentType) &&
        Number.isInteger(componentType) &&
        uint(count, MAX_ACCESSOR_ELEMENTS) &&
        count > 0,
      id,
      'has an invalid or oversized accessor',
    );
    const [rows, columns] = shapes[type];
    const alignment = columns > 1 ? Math.max(4, size) : size;
    const itemBytes = Math.ceil((rows * size) / alignment) * alignment * columns;
    decodedBytes += itemBytes * count;
    check(decodedBytes <= MAX_DECODED_BYTES, id, 'exceeds the 128 MiB accessor budget', 'MODEL_LIMIT');
    const base =
      accessor.bufferView === undefined
        ? undefined
        : span(accessor.bufferView, accessor.byteOffset ?? 0, count, itemBytes, alignment);
    check(base || accessor.byteOffset === undefined, id, 'has an accessor offset without a buffer view');
    function checkFloats(layout, elements) {
      if (!layout || componentType !== 5126) return;
      for (let element = 0; element < elements; element++) {
        const offset = layout.start + element * layout.stride;
        for (let component = 0; component < rows * columns; component++) {
          check(Number.isFinite(bin.readFloatLE(offset + component * 4)), id, 'has a non-finite float accessor value');
        }
      }
    }
    checkFloats(base, count);
    if (sparse === undefined) return { base };
    check(
      columns === 1 && (!base || base.stride === itemBytes),
      id,
      'cannot decode sparse matrices or interleaved sparse accessors with r180',
      'MODEL_UNSUPPORTED',
    );
    check(
      record(sparse) &&
        uint(sparse.count, count) &&
        sparse.count > 0 &&
        record(sparse.indices) &&
        record(sparse.values) &&
        [5121, 5123, 5125].includes(sparse.indices.componentType),
      id,
      'has an invalid sparse accessor',
    );
    const indexSize = componentBytes[sparse.indices.componentType];
    const indices = span(
      sparse.indices.bufferView,
      sparse.indices.byteOffset ?? 0,
      sparse.count,
      indexSize,
      indexSize,
      false,
    );
    const values = span(
      sparse.values.bufferView,
      sparse.values.byteOffset ?? 0,
      sparse.count,
      itemBytes,
      alignment,
      false,
    );
    checkFloats(values, sparse.count);
    const indexAt = (position) => bin.readUIntLE(indices.start + position * indexSize, indexSize);
    let previous = -1;
    for (let index = 0; index < sparse.count; index++) {
      const value = indexAt(index);
      check(value > previous && value < count, id, 'has invalid sparse accessor indices');
      previous = value;
    }
    return { base, values, indexAt, sparseCount: sparse.count };
  });
  function* readScalar(index) {
    const { count, componentType } = gltf.accessors[index];
    const readValue =
      componentType === 5126
        ? (offset) => bin.readFloatLE(offset)
        : (offset) => bin.readUIntLE(offset, componentBytes[componentType]);
    const { base, values, indexAt, sparseCount } = layouts[index];
    let sparseIndex = 0;
    let next = sparseCount ? indexAt(0) : -1;
    for (let element = 0; element < count; element++) {
      if (element === next) {
        yield readValue(values.start + sparseIndex * values.stride);
        next = ++sparseIndex < sparseCount ? indexAt(sparseIndex) : -1;
      } else {
        yield base ? readValue(base.start + element * base.stride) : 0;
      }
    }
  }
  return { decodedBytes, readScalar };
}

function validateTextures(gltf, bin, id) {
  const images = gltf.images.map(({ bufferView, mimeType }) => {
    check(
      ['image/png', 'image/jpeg'].includes(mimeType),
      id,
      'requires embedded PNG or JPEG images',
      'MODEL_UNSUPPORTED',
    );
    const view = referenced(gltf.bufferViews, bufferView, id, 'image buffer view');
    check(view.byteStride === undefined, id, 'has a strided image buffer view');
    const start = view.byteOffset ?? 0;
    const [width, height] = imageDimensions(bin.subarray(start, start + view.byteLength), mimeType, id);
    check(
      width > 0 && height > 0 && width <= MAX_IMAGE_EDGE && height <= MAX_IMAGE_EDGE,
      id,
      'exceeds the texture dimension limit (4096 by 4096)',
      'MODEL_LIMIT',
    );
    return { mimeType, width, height };
  });
  let textureBytes = 0;
  for (const texture of gltf.textures) {
    const { width, height } = referenced(images, texture.source, id, 'texture image');
    if (texture.sampler !== undefined) referenced(gltf.samplers, texture.sampler, id, 'texture sampler');
    textureBytes += width * height * 8;
  }
  for (const material of gltf.materials) {
    const pbr = material.pbrMetallicRoughness;
    for (const info of [
      pbr?.baseColorTexture,
      pbr?.metallicRoughnessTexture,
      material.normalTexture,
      material.occlusionTexture,
      material.emissiveTexture,
    ]) {
      if (info !== undefined) referenced(gltf.textures, info?.index, id, 'material texture');
    }
  }
  return { images, textureBytes };
}

function imageDimensions(bytes, mimeType, id) {
  if (mimeType === 'image/png') {
    check(
      bytes.length >= 33 &&
        bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
        bytes.readUInt32BE(8) === 13 &&
        bytes.toString('ascii', 12, 16) === 'IHDR',
      id,
      'has an invalid PNG header',
    );
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    check(
      width > 0 && height > 0 && width <= MAX_IMAGE_EDGE && height <= MAX_IMAGE_EDGE,
      id,
      'exceeds the texture dimension limit (4096 by 4096)',
      'MODEL_LIMIT',
    );
    let offset = 8;
    let hasData = false;
    while (offset + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(offset);
      const end = offset + 12 + length;
      check(end <= bytes.length, id, 'has a truncated PNG chunk');
      const type = bytes.toString('ascii', offset + 4, offset + 8);
      check(type !== 'acTL', id, 'uses an animated PNG texture', 'MODEL_UNSUPPORTED');
      check(
        crc32(bytes.subarray(offset + 4, end - 4)) === bytes.readUInt32BE(end - 4),
        id,
        'has an invalid PNG checksum',
      );
      if (type === 'IDAT' && length > 0) hasData = true;
      if (type === 'IEND' && hasData && length === 0 && end === bytes.length) return [width, height];
      offset = end;
    }
    throw modelError('MODEL_GLB_INVALID', id, 'has an incomplete PNG texture');
  }
  check(
    bytes.length >= 4 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9 && bytes.readUInt16BE(0) === 0xffd8,
    id,
    'has an invalid JPEG header',
  );
  let offset = 2;
  while (offset + 4 <= bytes.length && bytes[offset++] === 0xff) {
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) break;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) break;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8)
      return [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
    offset += length;
  }
  throw modelError('MODEL_GLB_INVALID', id, 'has no supported JPEG frame header');
}

function validateSceneGraph(gltf, readScalar, id) {
  let primitiveCount = 0;
  let expandedBytes = 0;
  const maxima = new Map();
  const morphCounts = gltf.meshes.map((mesh) => {
    check(
      Array.isArray(mesh.primitives) && mesh.primitives.length > 0 && mesh.primitives.every(record),
      id,
      'has a mesh without primitives',
    );
    primitiveCount += mesh.primitives.length;
    check(primitiveCount <= 512, id, 'exceeds the mesh primitive limit (512)', 'MODEL_LIMIT');
    const targetCount = mesh.primitives[0].targets?.length ?? 0;
    check(uint(targetCount, 32), id, 'exceeds the morph target limit (32)', 'MODEL_LIMIT');
    for (const primitive of mesh.primitives) {
      check(record(primitive.attributes) && uint(primitive.mode ?? 4, 6), id, 'has invalid mesh attributes or mode');
      const position = referenced(gltf.accessors, primitive.attributes.POSITION, id, 'POSITION accessor');
      check(position.type === 'VEC3' && position.componentType === 5126, id, 'requires float VEC3 positions');
      for (const index of Object.values(primitive.attributes)) {
        const attribute = referenced(gltf.accessors, index, id, 'mesh attribute accessor');
        check(attribute.count === position.count, id, 'has mismatched mesh attribute counts');
      }
      let drawCount = position.count;
      if (primitive.indices !== undefined) {
        const indices = referenced(gltf.accessors, primitive.indices, id, 'mesh index accessor');
        check(
          indices.type === 'SCALAR' &&
            [5121, 5123, 5125].includes(indices.componentType) &&
            !indices.normalized &&
            gltf.bufferViews[indices.bufferView]?.byteStride === undefined,
          id,
          'has an invalid mesh index accessor',
        );
        if (!maxima.has(primitive.indices)) {
          let max = 0;
          for (const vertex of readScalar(primitive.indices)) max = Math.max(max, vertex);
          maxima.set(primitive.indices, max);
        }
        check(maxima.get(primitive.indices) < position.count, id, 'has a mesh index outside the vertex range');
        drawCount = indices.count;
      }
      if ([5, 6].includes(primitive.mode)) expandedBytes += Math.max(0, drawCount - 2) * 3 * 4;
      if (primitive.material !== undefined) referenced(gltf.materials, primitive.material, id, 'mesh material');
      const targets = primitive.targets ?? [];
      check(
        Array.isArray(targets) && targets.length === targetCount && targets.every(record),
        id,
        'has inconsistent morph targets',
      );
      if (targets.length) {
        const normal = targets.some((target) => Object.hasOwn(target, 'NORMAL'));
        // RGBA32F morph array texture with conservative row padding and GPU storage.
        expandedBytes += Math.ceil((position.count * (normal ? 2 : 1)) / 4096) * 4096 * targets.length * 32;
      }
      for (const target of targets) {
        check(
          Object.hasOwn(target, 'POSITION') && Object.keys(target).every((key) => ['POSITION', 'NORMAL'].includes(key)),
          id,
          'requires POSITION in every morph target with optional NORMAL',
          'MODEL_UNSUPPORTED',
        );
        for (const index of Object.values(target)) {
          const attribute = referenced(gltf.accessors, index, id, 'morph target accessor');
          check(
            attribute.count === position.count && attribute.type === 'VEC3' && attribute.componentType === 5126,
            id,
            'has an invalid morph target accessor',
          );
        }
      }
    }
    validateVector(mesh.weights, targetCount, id, 'mesh weights');
    return targetCount;
  });
  for (const skin of gltf.skins) {
    check(
      Array.isArray(skin.joints) &&
        skin.joints.length > 0 &&
        skin.joints.length <= 128 &&
        new Set(skin.joints).size === skin.joints.length,
      id,
      'has an invalid or oversized skin joint list',
    );
    for (const joint of skin.joints) referenced(gltf.nodes, joint, id, 'skin joint');
    if (skin.skeleton !== undefined) referenced(gltf.nodes, skin.skeleton, id, 'skin skeleton');
    if (skin.inverseBindMatrices !== undefined) {
      const matrices = referenced(gltf.accessors, skin.inverseBindMatrices, id, 'inverse bind matrices');
      check(
        matrices.type === 'MAT4' && matrices.componentType === 5126 && matrices.count >= skin.joints.length,
        id,
        'has invalid inverse bind matrices',
      );
    }
  }
  for (const camera of gltf.cameras) {
    const { type, perspective, orthographic } = camera;
    if (type === 'perspective') {
      check(
        Number.isFinite(perspective?.yfov) &&
          perspective.yfov > 0 &&
          perspective.yfov < Math.PI &&
          Number.isFinite(perspective.znear) &&
          perspective.znear > 0 &&
          (perspective.zfar === undefined ||
            (Number.isFinite(perspective.zfar) && perspective.zfar > perspective.znear)) &&
          (perspective.aspectRatio === undefined ||
            (Number.isFinite(perspective.aspectRatio) && perspective.aspectRatio > 0)),
        id,
        'has an invalid perspective camera',
      );
    } else {
      check(
        type === 'orthographic' &&
          Number.isFinite(orthographic?.xmag) &&
          orthographic.xmag > 0 &&
          Number.isFinite(orthographic.ymag) &&
          orthographic.ymag > 0 &&
          Number.isFinite(orthographic.znear) &&
          orthographic.znear >= 0 &&
          Number.isFinite(orthographic.zfar) &&
          orthographic.zfar > orthographic.znear,
        id,
        'has an invalid orthographic camera',
      );
    }
  }
  const parents = new Set();
  const skinnedMeshes = new Set();
  const rigidMeshes = new Set();
  for (const node of gltf.nodes) {
    if (node.mesh !== undefined) {
      referenced(gltf.meshes, node.mesh, id, 'node mesh');
      (node.skin === undefined ? rigidMeshes : skinnedMeshes).add(node.mesh);
    }
    if (node.camera !== undefined) referenced(gltf.cameras, node.camera, id, 'node camera');
    if (node.skin !== undefined) {
      referenced(gltf.skins, node.skin, id, 'node skin');
      const mesh = referenced(gltf.meshes, node.mesh, id, 'skinned node mesh');
      check(
        mesh.primitives.every(
          ({ attributes }) => attributes.JOINTS_0 !== undefined && attributes.WEIGHTS_0 !== undefined,
        ),
        id,
        'requires joints and weights on a skinned mesh',
      );
    }
    validateVector(node.weights, morphCounts[node.mesh] ?? 0, id, 'node weights');
    for (const [field, count] of [
      ['matrix', 16],
      ['translation', 3],
      ['rotation', 4],
      ['scale', 3],
    ]) {
      validateVector(node[field], count, id, field);
    }
    const children = node.children ?? [];
    check(Array.isArray(children), id, 'has invalid children');
    for (const child of children) {
      referenced(gltf.nodes, child, id, 'child node');
      check(!parents.has(child), id, 'has a node with more than one parent');
      parents.add(child);
    }
  }
  for (const index of skinnedMeshes) {
    check(
      !rigidMeshes.has(index),
      id,
      'cannot share one mesh between skinned and rigid nodes in r180',
      'MODEL_UNSUPPORTED',
    );
  }
  const visited = new Set();
  function visit(index, depth) {
    check(depth <= 64, id, 'exceeds the node depth limit (64)', 'MODEL_LIMIT');
    visited.add(index);
    for (const child of gltf.nodes[index].children ?? []) visit(child, depth + 1);
  }
  for (const index of gltf.nodes.keys()) if (!parents.has(index)) visit(index, 1);
  check(visited.size === gltf.nodes.length, id, 'has a cyclic node graph');
  const scene = referenced(gltf.scenes, gltf.scene ?? 0, id, 'default scene');
  for (const { nodes = [] } of gltf.scenes) {
    check(Array.isArray(nodes) && new Set(nodes).size === nodes.length, id, 'has invalid scene roots');
    for (const node of nodes) {
      referenced(gltf.nodes, node, id, 'scene root');
      check(!parents.has(node), id, 'has a scene root with a parent');
    }
  }
  const visible = [...(scene.nodes ?? [])];
  for (let index = 0; index < visible.length; index++) visible.push(...(gltf.nodes[visible[index]].children ?? []));
  check(
    visible.some((index) => gltf.nodes[index].mesh !== undefined),
    id,
    'has no embedded geometry in its default scene',
  );
  const morphNodes = new Set();
  function hasMorphChild(index) {
    return (gltf.nodes[index].children ?? []).some(
      (child) => morphCounts[gltf.nodes[child].mesh] > 0 || hasMorphChild(child),
    );
  }
  for (const index of visible) if (hasMorphChild(index)) morphNodes.add(index);
  const mappedPrimitives = visible.reduce(
    (count, index) => count + (gltf.meshes[gltf.nodes[index].mesh]?.primitives.length ?? 0),
    0,
  );
  check(mappedPrimitives <= 2048, id, 'exceeds the default scene primitive instance limit (2048)', 'MODEL_LIMIT');
  return { visible: new Set(visible), morphNodes, expandedBytes };
}

function validateVector(value, length, id, field) {
  check(
    value === undefined || (Array.isArray(value) && value.length === length && value.every(Number.isFinite)),
    id,
    `has an invalid ${field} vector`,
  );
}

function readAnimations(gltf, readScalar, { visible, morphNodes }, id) {
  const durations = new Map();
  let samples = 0;
  let channelCount = 0;
  const types = { translation: 'VEC3', rotation: 'VEC4', scale: 'VEC3', weights: 'SCALAR' };
  return gltf.animations.map(({ name, channels, samplers, parameters }) => {
    check(parameters === undefined, id, 'contains a legacy animation parameter map', 'MODEL_UNSUPPORTED');
    let unsupportedReason;
    check(
      Array.isArray(channels) &&
        channels.length > 0 &&
        channels.every(record) &&
        Array.isArray(samplers) &&
        samplers.length > 0 &&
        samplers.length <= 512 &&
        samplers.every(record),
      id,
      'has invalid animation channels or samplers',
    );
    channelCount += channels.length;
    check(channelCount <= 1024, id, 'exceeds the animation channel limit (1024)', 'MODEL_LIMIT');
    const targets = new Set();
    let durationSeconds = 0;
    for (const { sampler, target } of channels) {
      const { input, output, interpolation = 'LINEAR' } = referenced(samplers, sampler, id, 'animation sampler');
      const node = referenced(gltf.nodes, target?.node, id, 'animation target node');
      const path = target.path;
      if (!visible.has(target.node)) unsupportedReason ??= 'targets a node outside the default scene';
      else if (path === 'weights' && morphNodes.has(target.node))
        unsupportedReason ??= 'targets a morph node with a descendant morph mesh';
      const targetKey = `${target.node}:${path}`;
      check(
        Object.hasOwn(types, path) &&
          !targets.has(targetKey) &&
          ['LINEAR', 'STEP', 'CUBICSPLINE'].includes(interpolation),
        id,
        'has an invalid or duplicate animation target',
      );
      targets.add(targetKey);
      const time = referenced(gltf.accessors, input, id, 'animation time accessor');
      const value = referenced(gltf.accessors, output, id, 'animation output accessor');
      check(
        gltf.bufferViews[time.bufferView]?.byteStride === undefined &&
          gltf.bufferViews[value.bufferView]?.byteStride === undefined,
        id,
        'has strided animation accessors',
      );
      const weightCount = path === 'weights' ? (gltf.meshes[node.mesh]?.primitives[0].targets?.length ?? 0) : 1;
      check(
        time.type === 'SCALAR' &&
          time.componentType === 5126 &&
          !time.normalized &&
          value.type === types[path] &&
          value.componentType === 5126 &&
          !value.normalized &&
          weightCount > 0 &&
          value.count === time.count * weightCount * (interpolation === 'CUBICSPLINE' ? 3 : 1),
        id,
        'has incompatible animation input and output accessors',
      );
      samples += value.count;
      check(samples <= MAX_ACCESSOR_ELEMENTS, id, 'exceeds the animation sample budget', 'MODEL_LIMIT');
      if (!durations.has(input)) {
        let last = -1;
        for (const seconds of readScalar(input)) {
          check(Number.isFinite(seconds) && seconds >= 0 && seconds > last, id, 'has invalid animation key times');
          last = seconds;
        }
        durations.set(input, last);
      }
      durationSeconds = Math.max(durationSeconds, durations.get(input));
    }
    return {
      name: name ?? null,
      durationSeconds,
      channels: channels.length,
      ...(unsupportedReason ? { unsupportedReason } : {}),
    };
  });
}
