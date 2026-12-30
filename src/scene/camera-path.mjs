/** @typedef {{ position: [number, number, number], lookAt: [number, number, number], fov: number, focusDistance: number, rollDegrees: number }} CameraPathPose */
/** @typedef {{ time: number, value: CameraPathPose, cut?: boolean }} CameraPathKey */
/** @typedef {{ sourceTimeSeconds: number, value: CameraPathPose, shotStartKeyTime: number, nextCutKeyTime: number | null }} CameraPathSample */

const MAX_CAMERA_PATH_KEYS = 256;
const POSE_KEYS = new Set(['position', 'lookAt', 'fov', 'focusDistance', 'rollDegrees']);

function record(value) {
  return value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function finiteVector(value) {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

function invalid(label, detail) {
  throw new TypeError(`${label} camera path ${detail}.`);
}

function validatePose(pose, label, where) {
  if (!record(pose) || Object.keys(pose).some((key) => !POSE_KEYS.has(key)) || Object.keys(pose).length !== 5)
    invalid(label, `${where} must contain only position, lookAt, fov, focusDistance, and rollDegrees`);
  if (!finiteVector(pose.position) || !finiteVector(pose.lookAt))
    invalid(label, `${where} position and lookAt must be finite three-component vectors`);
  const direction = pose.lookAt.map((value, index) => value - pose.position[index]);
  const distance = Math.hypot(...direction);
  if (!Number.isFinite(distance) || distance < 1e-9) invalid(label, `${where} position and lookAt must differ`);
  if (Math.hypot(direction[0], direction[2]) <= distance * 1e-5)
    invalid(label, `${where} aim must not be near vertical for the fixed Y-up basis`);
  if (!Number.isFinite(pose.fov) || pose.fov <= 0 || pose.fov >= 180)
    invalid(label, `${where} fov must be between 0 and 180 degrees`);
  if (!Number.isFinite(pose.focusDistance) || pose.focusDistance <= 0)
    invalid(label, `${where} focusDistance must be positive`);
  if (!Number.isFinite(pose.rollDegrees)) invalid(label, `${where} rollDegrees must be finite`);
}

/** Validate a complete camera path key list or one camera path default pose. */
/** @param {CameraPathKey[]} keys @param {string} [label] */
export function validateCameraPath(keys, label = 'scene') {
  if (!Array.isArray(keys) || keys.length > MAX_CAMERA_PATH_KEYS)
    invalid(label, `requires an array of at most ${MAX_CAMERA_PATH_KEYS} keys`);
  let last = -1;
  for (const [index, key] of keys.entries()) {
    if (
      !record(key) ||
      Object.keys(key).some((field) => !['time', 'value', 'cut'].includes(field)) ||
      !Object.hasOwn(key, 'time') ||
      !Object.hasOwn(key, 'value') ||
      (Object.hasOwn(key, 'cut') && typeof key.cut !== 'boolean') ||
      !Number.isFinite(key.time) ||
      key.time < 0 ||
      key.time <= last
    )
      invalid(label, 'keys require finite, nonnegative, strictly increasing times and an optional boolean cut');
    if (index === 0 && (key.time !== 0 || key.cut === true)) invalid(label, 'must begin at time zero without a cut');
    validatePose(key.value, label, `key ${index}`);
    last = key.time;
  }
  if (keys.length && keys[0].time !== 0) invalid(label, 'must begin at time zero');
}

/** Sample an absolute source-time pose using bounded, shot-local shape-preserving Hermite curves. */
/** @param {CameraPathPose} defaultPose @param {CameraPathKey[]} keys @param {number} sourceTimeSeconds @returns {CameraPathPose} */
export function sampleCameraPath(defaultPose, keys, sourceTimeSeconds) {
  const valueAt = (pose, index) =>
    index < 3
      ? pose.position[index]
      : index < 6
        ? pose.lookAt[index - 3]
        : index === 6
          ? pose.fov
          : index === 7
            ? pose.focusDistance
            : pose.rollDegrees;
  const search = (time) => {
    let low = 0;
    let high = keys.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (keys[middle].time <= time) low = middle;
      else high = middle;
    }
    return low;
  };
  const slope = (from, to, axis) =>
    (valueAt(keys[to].value, axis) - valueAt(keys[from].value, axis)) / (keys[to].time - keys[from].time);
  const endpoint = (first, next, firstInterval, nextInterval) => {
    const current =
      ((2 * firstInterval + nextInterval) * first - firstInterval * next) / (firstInterval + nextInterval);
    if (Math.sign(current) !== Math.sign(first)) return 0;
    if (Math.sign(first) !== Math.sign(next) && Math.abs(current) > 3 * Math.abs(first)) return 3 * first;
    return current;
  };
  const derivative = (keyIndex, axis, shotStart, shotEnd) => {
    if (shotStart === shotEnd) return 0;
    if (keyIndex === shotStart) {
      const first = slope(shotStart, shotStart + 1, axis);
      if (shotEnd - shotStart === 1) return first;
      const before = keys[shotStart + 1].time - keys[shotStart].time;
      const after = keys[shotStart + 2].time - keys[shotStart + 1].time;
      return endpoint(first, slope(shotStart + 1, shotStart + 2, axis), before, after);
    }
    if (keyIndex === shotEnd) {
      const last = slope(shotEnd - 1, shotEnd, axis);
      if (shotEnd - shotStart === 1) return last;
      const before = keys[shotEnd].time - keys[shotEnd - 1].time;
      const after = keys[shotEnd - 1].time - keys[shotEnd - 2].time;
      return endpoint(last, slope(shotEnd - 2, shotEnd - 1, axis), before, after);
    }
    const before = slope(keyIndex - 1, keyIndex, axis);
    const after = slope(keyIndex, keyIndex + 1, axis);
    if (before === 0 || after === 0 || Math.sign(before) !== Math.sign(after)) return 0;
    const hBefore = keys[keyIndex].time - keys[keyIndex - 1].time;
    const hAfter = keys[keyIndex + 1].time - keys[keyIndex].time;
    const weightBefore = 2 * hAfter + hBefore;
    const weightAfter = hAfter + 2 * hBefore;
    return (weightBefore + weightAfter) / (weightBefore / before + weightAfter / after);
  };
  const interpolate = (left, right, leftTangent, rightTangent, duration, fraction) => {
    const squared = fraction * fraction;
    const cubed = squared * fraction;
    return (
      (2 * cubed - 3 * squared + 1) * left +
      (cubed - 2 * squared + fraction) * duration * leftTangent +
      (-2 * cubed + 3 * squared) * right +
      (cubed - squared) * duration * rightTangent
    );
  };
  if (!Number.isFinite(sourceTimeSeconds)) throw new TypeError('Camera path sample time must be finite.');
  if (!keys.length || sourceTimeSeconds < 0) return defaultPose;
  const leftIndex = search(sourceTimeSeconds);
  const left = keys[leftIndex];
  if (sourceTimeSeconds === left.time || leftIndex === keys.length - 1) return left.value;
  const right = keys[leftIndex + 1];
  if (right.cut || right.time <= left.time) return left.value;
  let shotStart = leftIndex;
  while (shotStart > 0 && !keys[shotStart].cut) shotStart--;
  if (!keys[shotStart].cut) shotStart = 0;
  let shotEnd = leftIndex + 1;
  while (shotEnd < keys.length - 1 && !keys[shotEnd + 1].cut) shotEnd++;
  const duration = right.time - left.time;
  const fraction = (sourceTimeSeconds - left.time) / duration;
  const linear = shotEnd - shotStart === 1;
  const values = Array.from({ length: 9 }, (_, index) => {
    const from = valueAt(left.value, index);
    const to = valueAt(right.value, index);
    if (linear) return from + (to - from) * fraction;
    return interpolate(
      from,
      to,
      derivative(leftIndex, index, shotStart, shotEnd),
      derivative(leftIndex + 1, index, shotStart, shotEnd),
      duration,
      fraction,
    );
  });
  const result = {
    position: values.slice(0, 3),
    lookAt: values.slice(3, 6),
    fov: values[6],
    focusDistance: values[7],
    rollDegrees: values[8],
  };
  const direction = result.lookAt.map((value, index) => value - result.position[index]);
  const distance = Math.hypot(...direction);
  if (
    !Number.isFinite(distance) ||
    distance < 1e-9 ||
    Math.hypot(direction[0], direction[2]) <= distance * 1e-5 ||
    !Number.isFinite(result.fov) ||
    result.fov <= 0 ||
    result.fov >= 180 ||
    !Number.isFinite(result.focusDistance) ||
    result.focusDistance <= 0 ||
    !Number.isFinite(result.rollDegrees)
  )
    throw new TypeError(`Camera path sample is invalid at source time ${sourceTimeSeconds}.`);
  return result;
}
