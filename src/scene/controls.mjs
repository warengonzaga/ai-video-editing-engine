import { sampleCameraPath, validateCameraPath } from './camera-path.mjs';

const MAX_TARGETS = 32;
const MAX_KEYS = 1024;
const MAX_OCCURRENCE_KEYS = 8192;
const identifier = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const properties = {
  camera: ['position', 'lookAt', 'fov', 'path'],
  ambientLight: ['color', 'intensity'],
  directionalLight: ['color', 'intensity', 'position'],
  object: ['position', 'quaternion', 'scale', 'visible'],
};

function record(value) {
  return value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function vector(value, length) {
  return Array.isArray(value) && value.length === length && Array.from(value).every(Number.isFinite);
}

const validValue = {
  position: (value) => vector(value, 3),
  lookAt: (value) => vector(value, 3),
  fov: (value) => Number.isFinite(value) && value > 0 && value < 180,
  color: (value) => typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value),
  intensity: (value) => Number.isFinite(value) && value >= 0,
  quaternion: (value) => vector(value, 4) && value.some((component) => component !== 0),
  scale: (value) => vector(value, 3),
  visible: (value) => typeof value === 'boolean',
  path: (value) => {
    try {
      validateCameraPath([{ time: 0, value }], 'camera default');
      return true;
    } catch {
      return false;
    }
  },
};

export function validateSceneControls(controls, label) {
  if (!Array.isArray(controls) || controls.length > MAX_TARGETS)
    throw new TypeError(`${label} controls must be an array of at most ${MAX_TARGETS} targets.`);
  const ids = new Set();
  for (const control of controls) {
    if (
      !record(control) ||
      Object.keys(control).some((key) => !['id', 'kind', 'defaults'].includes(key)) ||
      typeof control.id !== 'string' ||
      !identifier.test(control.id) ||
      ids.has(control.id) ||
      typeof control.kind !== 'string' ||
      !Object.hasOwn(properties, control.kind) ||
      (control.id === 'camera') !== (control.kind === 'camera') ||
      !record(control.defaults) ||
      Object.keys(control.defaults).length === 0
    )
      throw new TypeError(`${label} has an invalid or duplicate scene control ${JSON.stringify(control?.id)}.`);
    ids.add(control.id);
    for (const [property, value] of Object.entries(control.defaults)) {
      if (!properties[control.kind].includes(property) || !validValue[property](value))
        throw new TypeError(`${label} has an invalid default for ${control.id}.${property}.`);
    }
    if (control.kind === 'camera' && Object.hasOwn(control.defaults, 'path')) {
      if (Object.keys(control.defaults).length !== 1)
        throw new TypeError(`${label} camera path must be the camera's only declared property.`);
      validateCameraPath([{ time: 0, value: control.defaults.path }], label);
    }
  }
}

export function validateSceneKeyframes(keyframes, label) {
  if (!record(keyframes) || Object.keys(keyframes).length > MAX_TARGETS)
    throw new TypeError(`${label} scene3d keyframes must be keyed by at most ${MAX_TARGETS} targets.`);
  let count = 0;
  for (const [target, channels] of Object.entries(keyframes)) {
    if (!identifier.test(target) || !record(channels))
      throw new TypeError(`${label} has an invalid target: ${target}.`);
    for (const [property, keys] of Object.entries(channels)) {
      if (!Object.hasOwn(validValue, property) || !Array.isArray(keys) || keys.length > MAX_KEYS)
        throw new TypeError(`${label} ${target}.${property} must be a supported channel of at most ${MAX_KEYS} keys.`);
      if (property === 'path') {
        validateCameraPath(keys, `${label} ${target}.${property}`);
        count += keys.length;
        if (count > MAX_OCCURRENCE_KEYS)
          throw new TypeError(`${label} exceeds ${MAX_OCCURRENCE_KEYS} scene keyframes per occurrence.`);
        continue;
      }
      count += keys.length;
      if (count > MAX_OCCURRENCE_KEYS)
        throw new TypeError(`${label} exceeds ${MAX_OCCURRENCE_KEYS} scene keyframes per occurrence.`);
      let last = -1;
      for (const key of keys) {
        if (
          !record(key) ||
          Object.keys(key).length !== 2 ||
          !Object.hasOwn(key, 'time') ||
          !Object.hasOwn(key, 'value') ||
          !Number.isFinite(key.time) ||
          key.time < 0 ||
          key.time <= last ||
          !validValue[property](key.value)
        )
          throw new TypeError(
            `${label} ${target}.${property} requires valid values and strictly increasing nonnegative times.`,
          );
        last = key.time;
      }
    }
  }
}

export function assertSceneChannel(controls, target, property, label) {
  const control = controls.find(({ id }) => id === target);
  if (!control || typeof property !== 'string' || !Object.hasOwn(control.defaults, property))
    throw new TypeError(`${label} has no declared scene channel ${String(target)}.${String(property)}.`);
}

export function validateSceneChannels(controls, keyframes, label) {
  for (const [target, channels] of Object.entries(keyframes)) {
    if (!controls.some(({ id }) => id === target))
      throw new TypeError(`${label} has no declared scene target ${target}.`);
    for (const property of Object.keys(channels)) assertSceneChannel(controls, target, property, label);
  }
  const camera = controls.find(({ kind }) => kind === 'camera')?.defaults;
  if (camera && Object.hasOwn(camera, 'path')) {
    const channels = keyframes.camera ?? {};
    if (Object.keys(channels).some((property) => property !== 'path'))
      throw new TypeError(`${label} cannot mix camera path and legacy camera keyframe channels.`);
    validateCameraPath(channels.path ?? [], label);
    return;
  }
  if (!camera?.position || !camera.lookAt) return;
  const position = keyframes.camera?.position ?? [];
  const lookAt = keyframes.camera?.lookAt ?? [];
  const times = [...new Set([0, ...position.map(({ time }) => time), ...lookAt.map(({ time }) => time)])].sort(
    (a, b) => a - b,
  );
  const poseAt = (time, leftLimit = false) => [
    leftLimit && position[0]?.time === time
      ? camera.position
      : sampleSceneChannel('position', camera.position, position, time),
    leftLimit && lookAt[0]?.time === time ? camera.lookAt : sampleSceneChannel('lookAt', camera.lookAt, lookAt, time),
  ];
  const invalidDirection = () => new TypeError(`${label} camera position and lookAt must define a nonzero direction.`);
  if (camera.position.every((value, index) => value === camera.lookAt[index])) throw invalidDirection();
  for (const [index, time] of times.entries()) {
    const start = poseAt(time);
    if (start[0].every((value, axis) => value === start[1][axis])) throw invalidDirection();
    if (index === times.length - 1) break;
    const end = poseAt(times[index + 1], true);
    // A linear direction vanishes only if its endpoint vectors point in opposite directions or reach zero.
    const scale = Math.max(...[...start.flat(), ...end.flat()].map(Math.abs));
    const difference = ([from, to]) => to.map((value, axis) => value / scale - from[axis] / scale);
    const a = difference(start);
    const b = difference(end);
    const delta = a.map((value, axis) => b[axis] - value);
    const axis = delta.reduce(
      (largest, value, axis) => (Math.abs(value) > Math.abs(delta[largest]) ? axis : largest),
      0,
    );
    if (delta[axis] === 0) continue;
    const fraction = -a[axis] / delta[axis];
    if (
      fraction > 0 &&
      fraction < 1 &&
      a.every((value, axis) => {
        const endValue = b[axis];
        return (
          Math.abs(value * (1 - fraction) + endValue * fraction) <=
          8 * Number.EPSILON * Math.max(Math.abs(value), Math.abs(endValue))
        );
      })
    )
      throw invalidDirection();
  }
}

export { sampleCameraPath };

// Also serialized into the browser capture. Keep it independent of module scope.
export function sampleSceneChannel(property, fallback, keys, time) {
  function linearColor(hex) {
    return [1, 3, 5].map((index) => {
      const srgb = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
      return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    });
  }
  function normalize(value) {
    const scale = Math.max(...value.map(Math.abs));
    const scaled = value.map((component) => component / scale);
    const length = Math.hypot(...scaled);
    return scaled.map((component) => component / length);
  }
  function decode(value) {
    if (property === 'color') return linearColor(value);
    if (property === 'quaternion') return normalize(value);
    return value;
  }

  if (!keys.length || time < keys[0].time) return decode(fallback);
  let low = 0;
  let high = keys.length;
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (keys[middle].time <= time) low = middle;
    else high = middle;
  }
  const left = keys[low];
  const from = decode(left.value);
  if (time === left.time || high === keys.length || property === 'visible') return from;
  const right = keys[high];
  const to = decode(right.value);
  const fraction = (time - left.time) / (right.time - left.time);
  function lerp(a, b) {
    const delta = b - a;
    if (!Number.isFinite(delta)) return a * (1 - fraction) + b * fraction;
    return fraction <= 0.5 ? a + fraction * delta : b - (1 - fraction) * delta;
  }
  if (property !== 'quaternion')
    return Array.isArray(from) ? from.map((value, i) => lerp(value, to[i])) : lerp(from, to);

  const dot = from.reduce((sum, value, i) => sum + value * to[i], 0);
  const sign = dot < 0 ? -1 : 1;
  const angle = Math.acos(Math.min(1, Math.abs(dot)));
  if (angle < 1e-7) return normalize(from.map((value, i) => lerp(value, sign * to[i])));
  const a = Math.sin((1 - fraction) * angle) / Math.sin(angle);
  const b = Math.sin(fraction * angle) / Math.sin(angle);
  return normalize(from.map((value, i) => a * value + b * sign * to[i]));
}
