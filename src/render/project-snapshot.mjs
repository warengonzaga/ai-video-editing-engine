import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

/** Copy the minimum self-contained project inputs used by AIVEE's static renderer. */
export async function createProjectSnapshot(sourcePath, timeline, destinationRoot, control = {}) {
  const sourceRoot = resolve(sourcePath);
  const destination = resolve(destinationRoot);
  await mkdir(destination, { recursive: true, mode: 0o700 });
  for (const filename of ['meta.json', 'hyperframes.json']) {
    control.assertActive?.();
    const source = join(sourceRoot, filename);
    const info = await lstat(source);
    if (!info.isFile() || info.isSymbolicLink()) reject(control, `Project ${filename} is not a regular file.`);
    await copyFile(source, join(destination, filename));
  }
  control.assertActive?.();
  const gsapSource = join(sourceRoot, 'assets', 'gsap.min.js');
  const gsapInfo = await lstat(gsapSource);
  if (!gsapInfo.isFile() || gsapInfo.isSymbolicLink())
    reject(control, 'Project GSAP runtime is unavailable or unsafe.');
  await mkdir(join(destination, 'assets'), { recursive: true, mode: 0o700 });
  await copyFile(gsapSource, join(destination, 'assets', 'gsap.min.js'));
  control.assertActive?.();
  for (const asset of timeline.assets ?? []) {
    control.assertActive?.();
    if (!(timeline.tracks ?? []).some((track) => track.clips.some((clip) => clip.assetId === asset.id))) continue;
    if (!asset.path || asset.path.startsWith('/') || asset.path.includes('\\'))
      reject(control, 'Project asset path is unsafe.');
    const source = resolve(sourceRoot, ...asset.path.split('/'));
    const rel = relative(sourceRoot, source);
    if (rel.startsWith('..') || isAbsolute(rel)) reject(control, 'Project asset path escapes the project root.');
    const info = await lstat(source);
    if (!info.isFile() || info.isSymbolicLink()) reject(control, `Project asset ${asset.id} is not a regular file.`);
    const target = join(destination, ...asset.path.split('/'));
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await copyFile(source, target);
  }
  await writeFile(join(destination, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`, {
    flag: 'wx',
    mode: 0o600,
  });
  return destination;
}

function reject(control, message) {
  throw control.onInvalid ? control.onInvalid(message) : new Error(message);
}

/** Hash the exact regular files copied into a static-render project snapshot. */
export async function projectSnapshotManifest(projectPath, timeline) {
  const root = resolve(projectPath);
  const files = new Set(['meta.json', 'hyperframes.json', 'assets/gsap.min.js']);
  for (const asset of timeline.assets ?? []) {
    if (!(timeline.tracks ?? []).some((track) => track.clips.some((clip) => clip.assetId === asset.id))) continue;
    if (!asset.path || asset.path.startsWith('/') || asset.path.includes('\\'))
      throw new Error('Project asset path is unsafe.');
    const source = resolve(root, ...asset.path.split('/'));
    const rel = relative(root, source);
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Project asset path escapes the project root.');
    files.add(asset.path);
  }
  const manifest = {};
  for (const filename of [...files].sort()) {
    const path = join(root, ...filename.split('/'));
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Project input ${filename} is not a regular file.`);
    manifest[filename] = createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  }
  return manifest;
}
