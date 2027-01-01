import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, posix, resolve } from 'node:path';
import { isProjectRelativePath, resolveProjectSource } from '../project/composition-sources.mjs';
import { validateSceneChannels, validateSceneControls, validateSceneKeyframes } from './controls.mjs';
import { validateSceneModels } from './model-bindings.mjs';
import { validateScenePost } from './post.mjs';
import { resolveSceneRig, validateSceneRig } from './rig.mjs';
import { validateSceneSampling } from './sampling.mjs';

const require = createRequire(import.meta.url);
export const threeRuntime = require('./vendor/three-r180.json');
const defaultParameters = {
  rotationSpeed: { type: 'number', default: 0.8, min: -10, max: 10 },
  color: { type: 'string', default: '#ffa333', maxLength: 32 },
};
const scaffold = `// Derive the entire pose from source time, including when the timeline seeks backwards.
export function createScene({ THREE, scene, camera, parameters }) {
  const geometry = new THREE.BoxGeometry();
  const material = new THREE.MeshStandardMaterial({ color: parameters.color });
  const cube = new THREE.Mesh(geometry, material);
  scene.add(cube, new THREE.HemisphereLight(0xffffff, 0x404040, 2));
  const key = new THREE.DirectionalLight(0xffffff, 3);
  key.position.set(3, 5, 4);
  scene.add(key);
  camera.position.z = 4;

  return {
    renderAt(sourceTimeSeconds) {
      cube.rotation.set(0.35, sourceTimeSeconds * parameters.rotationSpeed, 0);
      cube.position.x = Math.sin(sourceTimeSeconds) * 0.6;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
`;

export function sceneError(code, detail, cause) {
  const error = new Error(`${code}: ${detail}`, { cause });
  error.code = code;
  return error;
}

function scenePath(id) {
  if (typeof id !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id) || id.length > 80)
    throw new TypeError('Scene id must be a kebab-case identifier of at most 80 characters.');
  return `scenes/${id}/scene.json`;
}

export function createScene3d(projectPath, id) {
  const source = scenePath(id);
  const root = resolve(projectPath);
  if (lstatSync(root).isSymbolicLink() || !statSync(join(root, 'meta.json'), { throwIfNoEntry: false })?.isFile())
    throw new TypeError('Scene init requires an AIVEE project directory.');
  const scenes = join(root, 'scenes');
  try {
    mkdirSync(scenes);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!lstatSync(scenes).isDirectory()) throw new TypeError('Scene directory must be a real directory.');
  }
  const directory = join(root, posix.dirname(source));
  mkdirSync(directory);
  try {
    writeFileSync(join(directory, 'scene.mjs'), scaffold, { flag: 'wx' });
    writeFileSync(
      join(root, source),
      `${JSON.stringify({ schemaVersion: 1, threeRevision: threeRuntime.revision, entry: 'scene.mjs', parameters: defaultParameters }, null, 2)}\n`,
      { flag: 'wx' },
    );
    return inspectScene3d(root, id);
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

export function inspectScene3d(projectPath, id) {
  const source = typeof id === 'string' && id.endsWith('.json') ? id : scenePath(id);
  const { bytes: _bytes, ...info } = readScene3d(projectPath, source);
  return info;
}

export function validateScene3d(projectPath, id) {
  return { valid: true, ...inspectScene3d(projectPath, id) };
}

export function validateSceneInstance(instance, label) {
  if (
    !isRecord(instance) ||
    Object.keys(instance).some(
      (key) => !['source', 'parameters', 'assets', 'animations', 'keyframes', 'post', 'sampling'].includes(key),
    )
  )
    throw new TypeError(
      `${label} scene3d must contain source and may define parameters, assets, animations, keyframes, post, and sampling.`,
    );
  if (!isLocalScenePath(instance.source) || !instance.source.endsWith('.json'))
    throw new TypeError(`${label} scene3d source must be a project-relative JSON path.`);
  if (instance.parameters !== undefined) validateParameterOverrides(instance.parameters, label);
  validateSceneModels(instance, label);
  if (instance.keyframes !== undefined) validateSceneKeyframes(instance.keyframes, label);
  if (instance.post !== undefined) validateScenePost(instance.post, `${label} scene3d.post`);
  if (instance.sampling !== undefined) validateSceneSampling(instance.sampling, `${label} scene3d.sampling`);
}

export function validateParameterOverrides(parameters, label) {
  if (!isRecord(parameters)) throw new TypeError(`${label} scene parameters must be an object.`);
  for (const [name, value] of Object.entries(parameters)) {
    if (!isParameterName(name) || !(typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value)))
      throw new TypeError(`${label} has invalid scene parameter ${JSON.stringify(name)}.`);
  }
}

function isLocalScenePath(path) {
  return (
    isProjectRelativePath(path) &&
    path
      .split('/')
      .every((part) => !/[. ]$/.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part))
  );
}

function isParameterName(name) {
  return /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name);
}

function isRecord(value) {
  if (value === null || typeof value !== 'object') return false;
  return [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

const matchesValue = {
  number: (value, spec) => Number.isFinite(value) && value >= spec.min && value <= spec.max,
  boolean: (value) => typeof value === 'boolean',
  string: (value, spec) => typeof value === 'string' && value.length <= spec.maxLength,
};

function validDeclaration(name, spec) {
  if (!isParameterName(name) || !isRecord(spec) || !Object.hasOwn(matchesValue, spec.type)) return false;
  const fields = ['type', 'default'];
  if (spec.type === 'number') {
    fields.push('min', 'max');
    if (!Number.isFinite(spec.min) || !Number.isFinite(spec.max) || spec.min > spec.max) return false;
  }
  if (spec.type === 'string') {
    fields.push('maxLength');
    if (!Number.isSafeInteger(spec.maxLength) || spec.maxLength < 0 || spec.maxLength > 16_384) return false;
  }
  return (
    Object.hasOwn(spec, 'default') &&
    Object.keys(spec).every((field) => fields.includes(field)) &&
    matchesValue[spec.type](spec.default, spec)
  );
}

export function resolveSceneParameters(declarations, overrides = {}) {
  for (const [key, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(declarations, key)) throw new TypeError(`Unknown scene parameter: ${key}.`);
    const spec = declarations[key];
    if (!matchesValue[spec.type](value, spec))
      throw new TypeError(`Scene parameter ${key} must satisfy its ${spec.type} declaration.`);
  }
  return {
    ...Object.fromEntries(Object.entries(declarations).map(([key, spec]) => [key, spec.default])),
    ...overrides,
  };
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function readSource(root, path, included, limit) {
  const fullPath = resolveProjectSource(root, path, included, (code, message) =>
    sceneError(code.replace('COMPOSITION_SOURCE', 'SCENE_SOURCE'), `${JSON.stringify(path)} ${message}.`),
  );
  if (statSync(fullPath).size > limit)
    throw sceneError('SCENE_SOURCE_TOO_LARGE', `${path} exceeds the ${limit}-byte limit.`);
  return readFileSync(fullPath);
}

export function readScene3d(projectPath, source, included) {
  if (!isLocalScenePath(source) || !source.endsWith('.json'))
    throw sceneError('SCENE_SOURCE_INVALID_PATH', 'Expected a project-relative scene descriptor path.');
  const root = resolve(projectPath);
  const descriptorBytes = readSource(root, source, included, 64 * 1024);
  let descriptor;
  try {
    descriptor = JSON.parse(descriptorBytes.toString('utf8'));
  } catch (error) {
    throw sceneError('SCENE_DESCRIPTOR_INVALID', `${source} must contain JSON.`, error);
  }
  if (
    !isRecord(descriptor) ||
    descriptor.schemaVersion !== 1 ||
    Object.keys(descriptor).some(
      (key) => !['schemaVersion', 'threeRevision', 'entry', 'parameters', 'controls', 'rig'].includes(key),
    ) ||
    !isRecord(descriptor.parameters) ||
    !Object.entries(descriptor.parameters).every(([key, spec]) => validDeclaration(key, spec))
  ) {
    throw sceneError('SCENE_DESCRIPTOR_INVALID', `${source} must define a v1 scene and valid parameter declarations.`);
  }
  if (descriptor.controls !== undefined) {
    try {
      validateSceneControls(descriptor.controls, source);
      validateSceneChannels(descriptor.controls, {}, source);
    } catch (error) {
      throw sceneError('SCENE_DESCRIPTOR_INVALID', error.message, error);
    }
  }
  if (descriptor.threeRevision !== threeRuntime.revision)
    throw sceneError('SCENE_REVISION_UNSUPPORTED', `${source} requires Three.js r${threeRuntime.revision}.`);
  if (!isLocalScenePath(descriptor.entry) || !/\.m?js$/.test(descriptor.entry))
    throw sceneError('SCENE_ENTRY_INVALID', `${source} must reference a local JavaScript module within its directory.`);
  const entry = posix.join(posix.dirname(source), descriptor.entry);
  const bytes = readSource(root, entry, included, 1024 * 1024);
  checkSingleModule(entry, bytes);
  const descriptorSha256 = sha256(descriptorBytes);
  const entrySha256 = sha256(bytes);
  let rig;
  let rigSha256;
  if (descriptor.rig !== undefined) {
    if (!isLocalScenePath(descriptor.rig) || !descriptor.rig.endsWith('.rig.json'))
      throw sceneError('SCENE_RIG_INVALID_PATH', `${source} rig must be a project-relative .rig.json path.`);
    const rigPath = posix.join(posix.dirname(source), descriptor.rig);
    try {
      const rigBytes = readSource(root, rigPath, included, 64 * 1024);
      rig = validateSceneRig(JSON.parse(rigBytes.toString('utf8')), rigPath);
      rigSha256 = sha256(rigBytes);
    } catch (error) {
      throw sceneError('SCENE_RIG_INVALID', `${rigPath}: ${error.message}`, error);
    }
    for (const joint of rig.joints) {
      const control = descriptor.controls?.find(({ id }) => id === joint.id);
      const controlQuaternion = control?.defaults.quaternion;
      const quaternionMatches =
        Array.isArray(controlQuaternion) &&
        controlQuaternion.length === 4 &&
        controlQuaternion.every(Number.isFinite) &&
        Math.abs(
          Math.abs(controlQuaternion.reduce((sum, value, index) => sum + value * joint.restQuaternion[index], 0)) - 1,
        ) <= 1e-5;
      if (
        control?.kind !== 'object' ||
        !quaternionMatches ||
        'scale' in control.defaults ||
        (joint.parent !== null && 'position' in control.defaults)
      )
        throw sceneError(
          'SCENE_RIG_CONTROL_MISMATCH',
          `${source} rig joint ${joint.id} needs a matching object quaternion control; non-root pivots cannot declare position or scale.`,
        );
    }
  }
  const sourceDigest = sha256(
    rigSha256
      ? `aivee-scene-v1\0${descriptorSha256}\0${entrySha256}\0${rigSha256}\0${threeRuntime.sha256}`
      : `aivee-scene-v1\0${descriptorSha256}\0${entrySha256}\0${threeRuntime.sha256}`,
  );
  return {
    source,
    entry,
    descriptor,
    ...(rig
      ? {
          rig,
          rigSha256,
          resolvedRig: resolveSceneRig(rig, descriptor, resolveSceneParameters(descriptor.parameters, {})),
        }
      : {}),
    sourceDigest,
    descriptorSha256,
    entrySha256,
    bytes,
  };
}

function checkSingleModule(entry, bytes) {
  const { parse } = require('acorn');
  try {
    const nodes = [
      parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), {
        ecmaVersion: 'latest',
        sourceType: 'module',
      }),
    ];
    while (nodes.length) {
      const node = nodes.pop();
      if (node.type === 'ImportDeclaration' || node.type === 'ImportExpression' || node.source?.type === 'Literal')
        throw new SyntaxError('Bundle a single scene module without imports or re-exports from other modules.');
      for (const child of Object.values(node)) {
        if (Array.isArray(child)) {
          for (const element of child) if (element?.type) nodes.push(element);
        } else if (child?.type) nodes.push(child);
      }
    }
  } catch (error) {
    throw sceneError('SCENE_ENTRY_INVALID', `${entry}: ${error.message}`, error);
  }
}

export function readTimelineScenes(projectPath, timeline, includedPaths, { includeBytes = false } = {}) {
  const included = includedPaths === undefined ? undefined : new Set(includedPaths);
  const sources = new Map();
  for (const track of timeline.tracks) {
    for (const { id, scene3d } of track.clips) {
      if (!scene3d) continue;
      let scene = sources.get(scene3d.source);
      if (!scene) {
        const { bytes, ...info } = readScene3d(projectPath, scene3d.source, included);
        scene = includeBytes ? { ...info, bytes } : info;
        sources.set(scene3d.source, scene);
      }
      const parameters = resolveSceneParameters(scene.descriptor.parameters, scene3d.parameters);
      if (scene.rig) resolveSceneRig(scene.rig, scene.descriptor, parameters);
      if (scene3d.keyframes !== undefined)
        validateSceneChannels(scene.descriptor.controls ?? [], scene3d.keyframes, `${track.id}/${id}`);
    }
  }
  return sources;
}
