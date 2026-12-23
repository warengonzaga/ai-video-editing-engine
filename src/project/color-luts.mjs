import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_CUBE_BYTES = 16 * 1024 * 1024;
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/** Read each LUT once and ensure portable manifests include every reference. */
export function readTimelineColorLuts(root, timeline, includedPaths) {
  const paths = new Set();
  const add = (grade) => {
    if (grade?.lut) paths.add(grade.lut.path);
  };
  for (const grade of Object.values(timeline.colorGradePresets ?? {})) add(grade);
  for (const track of timeline.tracks) for (const clip of track.clips) add(clip.colorGrade);
  if (paths.size === 0) return new Map();
  const included = includedPaths === undefined ? undefined : new Set(includedPaths);
  return new Map(
    [...paths].map((path) => {
      if (included && !included.has(path)) throw new Error(`Color LUT is missing from the portable project: ${path}`);
      return [path, readCube(root, path)];
    }),
  );
}

function readCube(root, path) {
  let current = root;
  const parts = path.split('/');
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = lstatSync(current, { throwIfNoEntry: false });
    if (!info) throw new Error(`Color LUT does not exist: ${path}`);
    if (info.isSymbolicLink()) throw new Error(`Color LUT path traverses a symbolic link: ${path}`);
    if (index + 1 < parts.length ? !info.isDirectory() : !info.isFile())
      throw new Error(`Color LUT must resolve to a regular file: ${path}`);
    if (index + 1 === parts.length && info.size > MAX_CUBE_BYTES)
      throw new RangeError(`Color LUT exceeds the 16 MiB limit: ${path}`);
  }

  const invalid = (detail) => new TypeError(`Invalid color LUT ${path}: ${detail}.`);
  const triplet = (fields, min, max) => {
    const values = fields.map(Number);
    if (
      fields.length !== 3 ||
      fields.some((field) => !DECIMAL.test(field)) ||
      values.some((value) => !Number.isFinite(value) || value < min || value > max)
    )
      throw invalid(`expected three finite values from ${min} to ${max}`);
    return values;
  };
  let size;
  let min;
  let max;
  let title = false;
  const rows = [];
  for (const line of readFileSync(current, 'utf8').split(/\r?\n/)) {
    if (/^\s*TITLE(?:\s|$)/.test(line)) {
      if (rows.length || title || !/^\s*TITLE\s+"[^"]*"\s*(?:#.*)?$/.test(line))
        throw invalid('expected at most one quoted TITLE before the RGB rows');
      title = true;
      continue;
    }
    const content = line.split('#', 1)[0].trim();
    if (!content) continue;
    const [keyword, ...values] = content.split(/\s+/);
    if (keyword === 'LUT_3D_SIZE' && size === undefined && /^\d+$/.test(values[0]) && values.length === 1) {
      size = Number(values[0]);
      if (size < 2 || size > 65) throw invalid('LUT_3D_SIZE must be from 2 to 65');
    } else if (keyword === 'DOMAIN_MIN' && !rows.length && min === undefined) min = triplet(values, -16, 16);
    else if (keyword === 'DOMAIN_MAX' && !rows.length && max === undefined) max = triplet(values, -16, 16);
    else if (keyword === 'LUT_3D_INPUT_RANGE' && !rows.length && min === undefined && max === undefined) {
      if (values.length !== 2) throw invalid('LUT_3D_INPUT_RANGE must have two values');
      min = triplet(Array(3).fill(values[0]), -16, 16);
      max = triplet(Array(3).fill(values[1]), -16, 16);
    } else {
      if (size === undefined || rows.length === size ** 3)
        throw invalid('expected one 3D cube with exactly size cubed RGB rows');
      rows.push(triplet([keyword, ...values], -16, 16).join(' '));
    }
  }
  if (size === undefined || rows.length !== size ** 3)
    throw invalid('expected one 3D cube with exactly size cubed RGB rows');
  min ??= [0, 0, 0];
  max ??= [1, 1, 1];
  if (max.some((value, index) => value - min[index] < 1e-6))
    throw invalid('the domain maximum must exceed the minimum by at least 0.000001 on each channel');
  return { min, max, contents: `LUT_3D_SIZE ${size}\n${rows.join('\n')}\n` };
}
