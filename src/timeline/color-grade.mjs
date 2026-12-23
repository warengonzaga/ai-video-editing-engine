const CURVE_CHANNELS = ['rgb', 'red', 'green', 'blue'];
const GRADE_FIELDS = ['exposure', 'temperature', 'tint', 'lift', 'gamma', 'gain', 'curves', 'selectiveHue', 'lut'];
const COLOR_SPACES = ['srgb', 'linear-srgb'];
const PRESET_ID = /^[a-z][a-z0-9-]*$/;

function object(value, fields, label) {
  if (
    !value ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) ||
    (fields && Object.keys(value).some((name) => !fields.includes(name)))
  )
    throw new TypeError(`${label} must be an object${fields ? ` with fields: ${fields.join(', ')}` : ''}.`);
}

function number(value, min, max, label) {
  if (!Number.isFinite(value) || value < min || value > max)
    throw new TypeError(`${label} must be a number from ${min} to ${max}.`);
}

export function validateColorGradePresets(presets) {
  if (presets === undefined) return;
  object(presets, undefined, 'Timeline colorGradePresets');
  for (const [id, grade] of Object.entries(presets)) {
    if (!PRESET_ID.test(id)) throw new TypeError(`Invalid color grade preset id: ${id}.`);
    validateGrade(grade, `Color grade preset ${id}`);
  }
}

export function validateClipColorGrade(clip, track, presets) {
  if (clip.colorGrade === undefined) return;
  const label = `Clip ${clip.id} colorGrade`;
  if (track.kind !== 'video') throw new TypeError(`${label} is supported only on video tracks.`);
  if (typeof clip.colorGrade === 'string') {
    if (!Object.hasOwn(presets ?? {}, clip.colorGrade))
      throw new TypeError(`${label} references unknown preset ${clip.colorGrade}.`);
  } else validateGrade(clip.colorGrade, label);
}

function validateGrade(grade, label) {
  object(grade, GRADE_FIELDS, label);
  for (const [field, min, max] of [
    ['exposure', -4, 4],
    ['temperature', -1, 1],
    ['tint', -1, 1],
  ]) {
    if (grade[field] !== undefined) number(grade[field], min, max, `${label}.${field}`);
  }
  for (const [field, min, max] of [
    ['lift', -1, 1],
    ['gamma', 0.1, 4],
    ['gain', 0, 4],
  ]) {
    if (grade[field] === undefined) continue;
    if (!Array.isArray(grade[field]) || grade[field].length !== 3)
      throw new TypeError(`${label}.${field} must be an RGB triplet.`);
    for (const value of grade[field]) number(value, min, max, `${label}.${field}`);
  }
  if (grade.curves !== undefined) {
    object(grade.curves, CURVE_CHANNELS, `${label}.curves`);
    for (const [channel, points] of Object.entries(grade.curves)) {
      const curve = `${label}.curves.${channel}`;
      if (!Array.isArray(points) || points.length < 2 || points.length > 32)
        throw new TypeError(`${curve} must have 2 to 32 [input, output] points.`);
      let previous = -1;
      for (const point of points) {
        if (!Array.isArray(point) || point.length !== 2)
          throw new TypeError(`${curve} points must be [input, output] pairs.`);
        const [input, output] = point;
        number(input, 0, 1, `${curve} input`);
        number(output, 0, 1, `${curve} output`);
        if (input <= previous) throw new TypeError(`${curve} inputs must increase strictly.`);
        previous = input;
      }
      if (points[0][0] !== 0 || points.at(-1)[0] !== 1)
        throw new TypeError(`${curve} must start at input 0 and end at input 1.`);
    }
  }
  if (grade.selectiveHue !== undefined) {
    if (!Array.isArray(grade.selectiveHue) || grade.selectiveHue.length > 8)
      throw new TypeError(`${label}.selectiveHue must be an array with at most 8 ranges.`);
    for (const range of grade.selectiveHue) {
      const name = `${label}.selectiveHue range`;
      object(range, ['centerDegrees', 'widthDegrees', 'hueDegrees', 'saturation'], name);
      number(range.centerDegrees, 0, 360, `${name}.centerDegrees`);
      number(range.widthDegrees, 30, 360, `${name}.widthDegrees`);
      if (range.hueDegrees !== undefined) number(range.hueDegrees, -180, 180, `${name}.hueDegrees`);
      if (range.saturation !== undefined) number(range.saturation, 0, 2, `${name}.saturation`);
    }
  }
  if (grade.lut !== undefined) {
    const lut = `${label}.lut`;
    object(grade.lut, ['path', 'intensity', 'colorSpace'], lut);
    const { path, intensity, colorSpace } = grade.lut;
    if (
      typeof path !== 'string' ||
      !/\.cube$/i.test(path) ||
      path
        .split('/')
        .some(
          (part) =>
            !part ||
            part === '.' ||
            part === '..' ||
            part !== part.normalize('NFC') ||
            /[\\:<>|"*?]|[. ]$/.test(part) ||
            [...part].some((char) => char.charCodeAt(0) < 32) ||
            /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part),
        )
    )
      throw new TypeError(`${lut}.path must be a safe project-relative .cube path using forward slashes.`);
    if (!COLOR_SPACES.includes(colorSpace)) throw new TypeError(`${lut}.colorSpace must be srgb or linear-srgb.`);
    if (intensity !== undefined) number(intensity, 0, 1, `${lut}.intensity`);
  }
}

export function resolveClipColorGrade(timeline, clip) {
  return typeof clip.colorGrade === 'string' ? timeline.colorGradePresets[clip.colorGrade] : clip.colorGrade;
}

export function rebaseColorGrade(grade, sectionPath) {
  return grade.lut === undefined ? grade : { ...grade, lut: { ...grade.lut, path: sectionPath(grade.lut.path) } };
}

const clamp = (value) => Math.max(0, Math.min(1, value));
const toLinear = (value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const toSrgb = (value) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);

function curveValue(points, value) {
  if (!points) return value;
  const right = points.findIndex(([input]) => input >= value);
  if (right === 0) return points[0][1];
  const [start, from] = points[right - 1];
  const [end, to] = points[right];
  return from + ((value - start) / (end - start)) * (to - from);
}

function adjustHue(rgb, ranges) {
  const max = Math.max(...rgb);
  const min = Math.min(...rgb);
  const chroma = max - min;
  if (chroma === 0) return rgb;
  const [r, g, b] = rgb;
  const sector = max === r ? (g - b) / chroma : max === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma;
  let hue = (sector * 60 + 360) % 360;
  let saturation = chroma / max;
  for (const range of ranges) {
    const distance = Math.abs(((hue - range.centerDegrees + 540) % 360) - 180);
    const weight = Math.max(0, 1 - distance / (range.widthDegrees / 2));
    hue = (hue + (range.hueDegrees ?? 0) * weight + 360) % 360;
    saturation = clamp(saturation * (1 + ((range.saturation ?? 1) - 1) * weight));
  }
  return [5, 3, 1].map((offset) => {
    const k = (offset + hue / 60) % 6;
    return max * (1 - saturation * Math.max(0, Math.min(k, 4 - k, 1)));
  });
}

export function buildCorrectionCube(grade) {
  const {
    exposure = 0,
    temperature = 0,
    tint = 0,
    lift = [0, 0, 0],
    gamma = [1, 1, 1],
    gain = [1, 1, 1],
    curves = {},
    selectiveHue = [],
  } = grade;
  const hasCorrections =
    exposure !== 0 ||
    temperature !== 0 ||
    tint !== 0 ||
    lift.some((value) => value !== 0) ||
    gamma.some((value) => value !== 1) ||
    gain.some((value) => value !== 1) ||
    Object.values(curves).some((points) => points.some(([input, output]) => input !== output)) ||
    selectiveHue.some((range) => (range.hueDegrees ?? 0) !== 0 || (range.saturation ?? 1) !== 1);
  if (!hasCorrections) return;
  const size = 33;
  const rows = [`LUT_3D_SIZE ${size}`];
  const balance = [temperature + tint / 2, -tint, -temperature + tint / 2].map((stops) => 2 ** (exposure + stops));
  const channels = CURVE_CHANNELS.slice(1).map((channel, index) =>
    Array.from({ length: size }, (_, sample) => {
      const corrected = clamp(toSrgb(toLinear(sample / (size - 1)) * balance[index]));
      const lifted = clamp(corrected + lift[index] * (1 - corrected));
      const graded = clamp(lifted ** (1 / gamma[index]) * gain[index]);
      return curveValue(curves[channel], curveValue(curves.rgb, graded));
    }),
  );
  const [red, green, blue] = channels;
  for (const b of blue) {
    for (const g of green) {
      for (const r of red) {
        const rgb = selectiveHue.length ? adjustHue([r, g, b], selectiveHue) : [r, g, b];
        rows.push(rgb.map((value) => value.toFixed(9)).join(' '));
      }
    }
  }
  return `${rows.join('\n')}\n`;
}
