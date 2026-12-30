/** Quintic ease with zero endpoint velocity and acceleration. */
export const easeQuintic = (u) => {
  const t = Math.max(0, Math.min(1, u));
  return 10 * t ** 3 - 15 * t ** 4 + 6 * t ** 5;
};

/** Nonnegative foot lift envelope with zero velocity at touchdown and liftoff. */
export const swingArch = (u) => {
  const t = Math.max(0, Math.min(1, u));
  return 64 * t ** 3 * (1 - t) ** 3;
};

export function interpolateVector(from, to, amount) {
  return from.map((value, axis) => value + (to[axis] - value) * amount);
}
