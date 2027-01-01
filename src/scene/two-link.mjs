const EPSILON = 1e-9;

export const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);
export const add = (a, b) => a.map((value, index) => value + b[index]);
export const subtract = (a, b) => a.map((value, index) => value - b[index]);
export const scale = (a, amount) => a.map((value) => value * amount);
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a) => Math.hypot(...a);

export function normalize(a, label = 'vector') {
  const magnitude = length(a);
  if (!Number.isFinite(magnitude) || magnitude <= EPSILON) throw new TypeError(`${label} is singular.`);
  return scale(a, 1 / magnitude);
}

export function frameQuaternion(xAxis, pole, label = 'link') {
  const x = normalize(xAxis, `${label} direction`);
  const projectedPole = subtract(pole, scale(x, dot(pole, x)));
  const y = normalize(projectedPole, `${label} pole projection`);
  const z = normalize(cross(x, y), `${label} frame`);
  const m00 = x[0],
    m01 = y[0],
    m02 = z[0];
  const m10 = x[1],
    m11 = y[1],
    m12 = z[1];
  const m20 = x[2],
    m21 = y[2],
    m22 = z[2];
  const trace = m00 + m11 + m22;
  let q;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s];
  }
  return normalize(q, `${label} quaternion`);
}

export function multiplyQuaternion(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

export function inverseQuaternion(q) {
  const squared = dot(q, q);
  return [-q[0] / squared, -q[1] / squared, -q[2] / squared, q[3] / squared];
}

export function rotateVector(q, value) {
  const u = q.slice(0, 3);
  const uv = cross(u, value);
  const uuv = cross(u, uv);
  return add(value, add(scale(uv, 2 * q[3]), scale(uuv, 2)));
}

export function hemisphere(q, previous) {
  return previous && dot(q, previous) < 0 ? scale(q, -1) : q;
}

/** Solve a fixed-positive-X two-link chain and return world upper/lower rotations. */
export function solveTwoLink(root, lengths, pole, target, time = 0) {
  const [upperLength, lowerLength] = lengths;
  const delta = subtract(target, root);
  const distance = length(delta);
  const min = Math.abs(upperLength - lowerLength);
  const max = upperLength + lowerLength;
  if (distance <= min + 1e-7 || distance >= max - 1e-7)
    return { time, target, rejected: 'target is at or outside the nonsingular two-link reach interval', distance };
  const axis = scale(delta, 1 / distance);
  let polePlane = subtract(pole, scale(axis, dot(pole, axis)));
  const poleMagnitude = length(polePlane);
  if (poleMagnitude <= 1e-7) return { time, target, rejected: 'pole is parallel to the target direction', distance };
  polePlane = scale(polePlane, 1 / poleMagnitude);
  const along = (upperLength ** 2 - lowerLength ** 2 + distance ** 2) / (2 * distance);
  const heightSquared = upperLength ** 2 - along ** 2;
  if (heightSquared <= 1e-12) return { time, target, rejected: 'elbow triangle is singular', distance };
  const elbow = add(root, add(scale(axis, along), scale(polePlane, Math.sqrt(heightSquared))));
  const upperWorld = frameQuaternion(subtract(elbow, root), polePlane, 'upper link');
  let lowerWorld;
  try {
    lowerWorld = frameQuaternion(subtract(target, elbow), polePlane, 'lower link');
  } catch {
    return { time, target, rejected: 'pole projection is singular on the lower link', distance };
  }
  const lowerLocal = multiplyQuaternion(inverseQuaternion(upperWorld), lowerWorld);
  return { time, target, elbow, upperWorld, lowerLocal, distance };
}
