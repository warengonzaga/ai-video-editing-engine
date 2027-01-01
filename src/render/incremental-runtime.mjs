import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const engineRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function inspectIncrementalRuntime(projectPath, timeline, renderSpec, options = {}) {
  try {
    const root = realpathSync(projectPath);
    const browser = resolveBrowser();
    if (!browser) return { available: false, reason: 'runtime-unavailable' };
    const browserInfo = lstatSync(browser);
    if (!browserInfo.isFile() || browserInfo.isSymbolicLink())
      return { available: false, reason: 'runtime-unavailable' };

    const textFonts = new Set();
    for (const track of timeline.tracks) {
      if (track.visible === false) continue;
      for (const clip of track.clips) {
        if (clip.enabled === false) continue;
        if (clip.text !== undefined) {
          if (typeof clip.fontFamily !== 'string' || !clip.fontFamily.trim())
            return { available: false, reason: 'font-unverified' };
          textFonts.add(clip.fontFamily.trim());
        }
      }
    }
    const fontCacheRoot = options.scratchRoot ? resolve(options.scratchRoot) : join(root, 'renders');
    const fontCache = mkdtempSync(join(fontCacheRoot, '.aivee-font-cache-'));
    let fonts;
    try {
      fonts = [...textFonts].sort().map((family) => ({ family, ...resolveFont(family, fontCache) }));
    } finally {
      rmSync(fontCache, { recursive: true, force: true });
    }
    if (fonts.some((font) => !font.path || !font.sha256)) return { available: false, reason: 'font-unverified' };

    const assetDigests = {};
    for (const asset of timeline.assets) {
      if (!timeline.tracks.some((track) => track.clips.some((clip) => clip.assetId === asset.id))) continue;
      const path = resolve(root, ...asset.path.split('/'));
      const relativeAssetPath = relative(root, path);
      if (relativeAssetPath.startsWith('..') || resolve(root, relativeAssetPath) !== path)
        return { available: false, reason: 'unsafe-asset-path' };
      if (realpathSync(path) !== path) return { available: false, reason: 'unsafe-asset-path' };
      const info = lstatSync(path);
      if (!info.isFile() || info.isSymbolicLink()) return { available: false, reason: 'asset-unverified' };
      const digest = hashFile(path);
      if (asset.sha256 && digest !== asset.sha256) return { available: false, reason: 'asset-changed' };
      assetDigests[asset.id] = digest;
    }

    const hyperframesPath = require.resolve('hyperframes/package.json');
    const hyperframes = JSON.parse(readFileSync(hyperframesPath, 'utf8'));
    const gsapPath = require.resolve('gsap/package.json');
    const gsap = JSON.parse(readFileSync(gsapPath, 'utf8'));
    const projectRuntimeDigests = {};
    for (const relativePath of ['meta.json', 'hyperframes.json', 'assets/gsap.min.js']) {
      const path = join(root, ...relativePath.split('/'));
      const info = lstatSync(path);
      if (!info.isFile() || info.isSymbolicLink() || realpathSync(path) !== path)
        return { available: false, reason: 'project-runtime-unverified' };
      projectRuntimeDigests[relativePath] = hashFile(path);
    }
    const hyperframesRuntime = join(dirname(hyperframesPath), 'dist', 'hyperframe.runtime.iife.js');
    const runtimeRecord = {
      engineVersion: JSON.parse(readFileSync(join(engineRoot, 'package.json'), 'utf8')).version,
      engineSourceDigest: hashTree(join(engineRoot, 'src')),
      hyperframesVersion: hyperframes.version,
      hyperframesRuntimeDigest: existsSync(hyperframesRuntime) ? hashFile(hyperframesRuntime) : undefined,
      gsapVersion: gsap.version,
      gsapDigest: hashFile(require.resolve('gsap/dist/gsap.min.js')),
      projectRuntimeDigests,
      node: process.version,
      platform: process.platform,
      architecture: process.arch,
      browser: { path: browser, digest: hashFile(browser), version: commandOutput(browser, ['--version']) },
      ffmpeg: commandOutput('ffmpeg', ['-version']),
      ffprobe: commandOutput('ffprobe', ['-version']),
      capture: { mode: 'software', flags: ['no-browser-gpu'] },
      fonts,
      locale: process.env.LC_ALL ?? process.env.LANG ?? 'C',
      profile: renderSpec,
    };
    const runtimeDigest = sha256(JSON.stringify(stable(runtimeRecord)));
    return { available: true, runtimeDigest, assetDigests };
  } catch {
    return { available: false, reason: 'runtime-unavailable' };
  }
}

function resolveBrowser() {
  for (const candidate of [
    process.env.HYPERFRAMES_BROWSER_PATH,
    process.env.CHROME_PATH,
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
  ]) {
    if (candidate && existsSync(candidate)) return resolve(candidate);
  }
  try {
    const packagePath = require.resolve('hyperframes/package.json');
    const packageJson = JSON.parse(readFileSync(packagePath, 'utf8'));
    const bin = typeof packageJson.bin === 'string' ? packageJson.bin : packageJson.bin?.hyperframes;
    if (!bin) return undefined;
    const result = spawnSync(process.execPath, [resolve(dirname(packagePath), bin), 'browser', 'path'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    if (result.status !== 0) return undefined;
    const path = result.stdout.trim().split(/\r?\n/).at(-1)?.trim();
    return path && existsSync(path) ? resolve(path) : undefined;
  } catch {
    return undefined;
  }
}

function resolveFont(family, cache) {
  try {
    const path = execFileSync('fc-match', ['-f', '%{file}', family], {
      encoding: 'utf8',
      timeout: 5000,
      env: { ...process.env, XDG_CACHE_HOME: cache },
    }).trim();
    if (!path || !existsSync(path)) return {};
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink()) return {};
    return { path: resolve(path), sha256: hashFile(path) };
  } catch {
    return {};
  }
}

function commandOutput(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 5000 });
  if (result.status !== 0) throw new Error(`${command} is unavailable.`);
  return `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
}

function hashTree(directory) {
  const records = [];
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Engine source contains a link.');
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) records.push([relative(directory, path).split('\\').join('/'), hashFile(path)]);
    }
  };
  visit(directory);
  return sha256(JSON.stringify(records));
}

function hashFile(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, stable(value[key])]),
    );
  if (typeof value === 'number' && !Number.isFinite(value))
    throw new TypeError('Runtime record contains a non-finite number.');
  return value;
}
