import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const frameBytes = 320 * 180 * 3;

export function ffmpeg(args) {
  const result = spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', ...args], {
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr.toString());
  return result.stdout;
}

export function decodeFrames(path, count) {
  const rgb = ffmpeg(['-i', path, '-an', '-pix_fmt', 'rgb24', '-threads', '1', '-f', 'rawvideo', 'pipe:1']);
  assert.equal(rgb.length, count * frameBytes, `Expected ${count} decoded frames in ${path}`);
  return Array.from({ length: count }, (_, index) => rgb.subarray(index * frameBytes, (index + 1) * frameBytes));
}

export function assertTone(path) {
  const pcm = ffmpeg(['-i', path, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', 'pipe:1']);
  assert(pcm.length > 48000, 'Rendered audio spans the requested window');
  let crossings = 0;
  let energy = 0;
  let previous = 0;
  for (let sample = 4800; sample < 28800; sample++) {
    const value = pcm.readInt16LE(sample * 2);
    if (value > 0 && previous <= 0) crossings++;
    energy += value ** 2;
    previous = value;
  }
  assert(Math.abs(crossings * 2 - 440) <= 4 && energy > 1e9, 'Rendered audio contains the 440 Hz tone');
  return pcm.length / (48000 * 2);
}
