import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yazl from 'yazl';
import { modelError, validateModelRecord } from '../scene/glb.mjs';
import { readTimelineModels } from '../scene/model-bindings.mjs';
import { readTimelineScenes } from '../scene/sources.mjs';
import { validateTimeline } from '../timeline/validate.mjs';
import { readTimelineColorLuts } from './color-luts.mjs';
import { validateCompositionSources } from './composition-sources.mjs';

const require = createRequire(import.meta.url);
const yauzl = require('yauzl');
const FORMAT_VERSION = 1;
const MAX_ENTRIES = 10_000;
const MAX_ENTRY_BYTES = 2 * 1024 ** 3;
const MAX_TOTAL_BYTES = 8 * 1024 ** 3;
const MAX_MANIFEST_BYTES = 16 * 1024 ** 2;
const MAX_PROJECT_JSON_BYTES = 16 * 1024 ** 2;
const SECRET_NAME = /^(?:\.env(?:\..*)?|.*(?:credentials?|secrets?|private[-_.]?key|id_rsa|id_ed25519|token).*)$/i;
const SECRET_CONFIG_NAME = /^(?:\.npmrc|\.pypirc|\.netrc|\.dockerconfigjson)$/i;
const SECRET_CONTENT =
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bgh[pousr]_[A-Za-z0-9_]{30,}\b|(?:api[_-]?key|access[_-]?token|client[_-]?secret|_authToken)\s*[=:]\s*["']?[^\s"']{12,}/i;

function safeRelativePath(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0')) return false;
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false;
  return value
    .split('/')
    .every(
      (part) =>
        part &&
        part !== '.' &&
        part !== '..' &&
        !part.includes(':') &&
        !/[. ]$/.test(part) &&
        part === part.normalize('NFC') &&
        !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part),
    );
}

async function projectFiles(projectPath) {
  const root = resolve(projectPath);
  if (lstatSync(root).isSymbolicLink()) throw new Error('Project directory cannot be a symbolic link.');
  if (!existsSync(join(root, 'meta.json')) || !existsSync(join(root, 'timeline.json')))
    throw new Error(`Not an AIVEE project: ${root}`);
  const files = [];
  async function walk(directory) {
    for (const name of readdirSync(directory).sort()) {
      const fullPath = join(directory, name);
      const path = relative(root, fullPath).split(sep).join('/');
      const info = lstatSync(fullPath);
      if (info.isSymbolicLink()) throw new Error(`Project contains a symbolic link: ${path}`);
      if (info.isDirectory()) {
        if (!isExcludedPath(`${path}/`)) await walk(fullPath);
        continue;
      }
      if (!info.isFile()) throw new Error(`Project contains an unsupported file type: ${path}`);
      if (isExcludedPath(path)) continue;
      if (SECRET_NAME.test(name) || SECRET_CONFIG_NAME.test(name) || (await containsSecretContent(fullPath, name)))
        throw new Error(`Refusing to package a file that may contain credentials: ${path}`);
      if (files.length >= MAX_ENTRIES) throw new RangeError(`Project exceeds the ${MAX_ENTRIES} file limit.`);
      if (info.size > MAX_ENTRY_BYTES) throw new RangeError(`Project file exceeds the 2 GiB file limit: ${path}`);
      files.push({ path, fullPath, size: info.size, mode: info.mode & 0o777, sha256: await hashFile(fullPath) });
    }
  }
  await walk(root);
  for (const required of ['meta.json', 'timeline.json'])
    if (!files.some((file) => file.path === required)) throw new Error(`Project is missing ${required}.`);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

function isExcludedPath(path) {
  return path
    .split('/')
    .some(
      (part) =>
        /^aivee-capture\.tmp-/.test(part) ||
        /^(?:renders|\.git|node_modules)$/i.test(part) ||
        /(?:^|[-_.])cache(?:$|[-_.])/i.test(part) ||
        /^(?:\.DS_Store|Thumbs\.db)$/i.test(part) ||
        part.endsWith('.swp') ||
        part.endsWith('~'),
    );
}

function readTextCandidate(path) {
  const size = statSync(path).size;
  if (size > 2 * 1024 * 1024) return '';
  const bytes = readFileSync(path);
  if (bytes.includes(0)) return '';
  return bytes.toString('utf8');
}

async function containsSecretContent(path, name) {
  const knownText = /\.(?:cjs|css|csv|html?|ini|js|json|jsx|md|mjs|srt|svg|toml|ts|tsx|txt|vtt|xml|ya?ml)$/i.test(name);
  if (!knownText) return SECRET_CONTENT.test(readTextCandidate(path));
  let overlap = '';
  for await (const chunk of createReadStream(path)) {
    const text = overlap + chunk.toString('utf8');
    if (SECRET_CONTENT.test(text)) return true;
    overlap = text.slice(-1024);
  }
  return false;
}

function readProjectJson(path, label) {
  if (statSync(path).size > MAX_PROJECT_JSON_BYTES)
    throw new RangeError(`${label} exceeds the 16 MiB project JSON limit.`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function portableModelRecords(root, timeline) {
  const path = join(root, 'assets', 'manifest.json');
  const models = timeline.assets.filter(({ type }) => type === 'model3d');
  const extras = [];
  if (existsSync(path) && !lstatSync(path).isSymbolicLink() && !lstatSync(dirname(path)).isSymbolicLink()) {
    const catalog = readProjectJson(path, 'Asset catalog');
    const registered = Array.isArray(catalog?.assets) ? catalog.assets : [];
    for (const asset of registered) {
      if (asset?.type !== 'model3d') continue;
      validateModelRecord(asset);
      const current = models.find(({ id }) => id === asset.id);
      if (!current) extras.push(asset);
      else if (current.path !== asset.path || current.sha256 !== asset.sha256 || current.sizeBytes !== asset.sizeBytes)
        throw modelError('MODEL_INTEGRITY', asset.id, 'has conflicting timeline and catalog records');
    }
  }
  return [...models, ...extras];
}

function streamModel(file, asset) {
  const hash = createHash('sha256');
  let bytes = 0;
  const source = createReadStream(file.fullPath, { start: 0, end: asset.sizeBytes });
  const verified = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > asset.sizeBytes) {
        callback(modelError('MODEL_INTEGRITY', asset.id, 'grew while writing the package'));
        return;
      }
      hash.update(chunk);
      callback(null, chunk);
    },
    flush(callback) {
      callback(
        bytes === asset.sizeBytes && hash.digest('hex') === asset.sha256
          ? undefined
          : modelError('MODEL_INTEGRITY', asset.id, 'changed while writing the package'),
      );
    },
  });
  source.on('error', (error) => verified.destroy(error));
  verified.on('close', () => source.destroy());
  return source.pipe(verified);
}

export async function saveProjectPackage(projectPath, packagePath) {
  const root = resolve(projectPath);
  const output = resolve(packagePath);
  if (root === output || output.startsWith(`${root}${sep}`))
    throw new Error('Package output must be outside the project directory.');
  if (basename(output).toLowerCase().endsWith('.aivee') === false)
    throw new TypeError('Project package files must use the .aivee extension.');
  if (existsSync(output)) throw new Error(`Package already exists: ${output}`);
  const timeline = readProjectJson(join(root, 'timeline.json'), 'Project timeline');
  validateTimeline(timeline);
  validateCompositionSources(root, timeline);
  readTimelineScenes(root, timeline);
  const modelRecords = portableModelRecords(root, timeline);
  readTimelineModels(root, { ...timeline, assets: modelRecords });
  const models = new Map(modelRecords.map((asset) => [asset.path, asset]));
  const files = await projectFiles(root);
  const totalSize = files.reduce((sum, file) => sum + file.size, 0);
  if (totalSize > MAX_TOTAL_BYTES) throw new RangeError('Project exceeds the 8 GiB package limit.');
  readProjectJson(join(root, 'meta.json'), 'Project metadata');
  const packagedPaths = new Set(files.map((file) => file.path));
  validateCompositionSources(root, timeline, packagedPaths);
  readTimelineScenes(root, timeline, packagedPaths);
  readTimelineColorLuts(root, timeline, packagedPaths);
  const fileRecords = new Map(files.map((file) => [file.path, file]));
  for (const asset of models.values()) {
    const file = fileRecords.get(asset.path);
    if (!file) throw modelError('MODEL_SOURCE_NOT_INCLUDED', asset.id, 'is not included in the portable project');
    if (file.sha256 !== asset.sha256 || file.size !== asset.sizeBytes)
      throw modelError('MODEL_INTEGRITY', asset.id, 'changed while planning the package');
  }
  for (const asset of timeline.assets) {
    if (!packagedPaths.has(asset.path)) throw new Error(`Project is missing registered timeline asset: ${asset.path}`);
    for (const proxy of asset.proxies ?? [])
      if (!packagedPaths.has(proxy.path)) throw new Error(`Project is missing registered asset proxy: ${proxy.path}`);
  }
  const archive = new yazl.ZipFile();
  archive.on('error', (error) => archive.outputStream.destroy(error));
  archive.addBuffer(
    Buffer.from(
      `${JSON.stringify(
        {
          format: 'aivee-project',
          formatVersion: FORMAT_VERSION,
          files: files.map(({ path, size, mode, sha256 }) => ({ path, size, mode, sha256 })),
        },
        null,
        2,
      )}\n`,
    ),
    'manifest.json',
    { compress: true },
  );
  for (const file of files) {
    const asset = models.get(file.path);
    archive.addReadStreamLazy(
      `project/${file.path}`,
      {
        size: file.size,
        mode: 0o100000 | file.mode,
        compress: false,
      },
      (callback) => {
        const stream = asset ? streamModel(file, asset) : createReadStream(file.fullPath);
        stream.on('error', (error) => archive.outputStream.destroy(error));
        archive.outputStream.once('close', destroyStream);
        stream.once('close', () => archive.outputStream.removeListener('close', destroyStream));
        function destroyStream() {
          stream.destroy();
        }
        callback(null, stream);
      },
    );
  }
  mkdirSync(dirname(output), { recursive: true });
  const temporary = `${output}.${randomUUID()}.tmp`;
  try {
    archive.end();
    await pipeline(archive.outputStream, createWriteStream(temporary, { flags: 'wx' }));
    linkSync(temporary, output);
    unlinkSync(temporary);
    return { packagePath: output, fileCount: files.length, totalBytes: totalSize };
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

function openZip(path) {
  return new Promise((resolveZip, reject) => {
    yauzl.open(
      path,
      { lazyEntries: true, autoClose: false, decodeStrings: true, validateEntrySizes: true, strictFileNames: true },
      (error, zip) => (error ? reject(error) : resolveZip(zip)),
    );
  });
}

function nextEntry(zip) {
  return new Promise((resolveEntry, reject) => {
    const onEntry = (entry) => {
      cleanup();
      resolveEntry(entry);
    };
    const onEnd = () => {
      cleanup();
      resolveEntry(null);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      zip.removeListener('entry', onEntry);
      zip.removeListener('end', onEnd);
      zip.removeListener('error', onError);
    };
    zip.once('entry', onEntry);
    zip.once('end', onEnd);
    zip.once('error', onError);
    zip.readEntry();
  });
}

function streamEntry(zip, entry, destination) {
  return new Promise((resolveStream, reject) => {
    zip.openReadStream(entry, (error, input) => {
      if (error) return reject(error);
      const hash = createHash('sha256');
      let bytes = 0;
      input.on('data', (chunk) => {
        bytes += chunk.length;
        hash.update(chunk);
      });
      pipeline(input, createWriteStream(destination, { flags: 'wx' })).then(
        () => resolveStream({ bytes, sha256: hash.digest('hex') }),
        reject,
      );
    });
  });
}

export async function openProjectPackage(packagePath, slug, options = {}) {
  if (typeof slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))
    throw new TypeError('Use a lowercase kebab-case project slug.');
  const archivePath = resolve(packagePath);
  const projectsDirectory = resolve(options.projectsDirectory ?? dirname(archivePath));
  const destination = resolve(projectsDirectory, slug);
  if (!destination.startsWith(`${projectsDirectory}${sep}`))
    throw new TypeError('Project destination must stay inside its projects directory.');
  if (existsSync(destination)) throw new Error(`Project already exists: ${destination}`);
  const zip = await openZip(archivePath);
  const entries = new Map();
  let totalSize = 0;
  try {
    for (let entry = await nextEntry(zip); entry; entry = await nextEntry(zip)) {
      const path = entry.fileName;
      const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
      if (path.endsWith('/') || !safeRelativePath(path)) throw new Error(`Unsafe archive path: ${path}`);
      if (path !== 'manifest.json' && !path.startsWith('project/'))
        throw new Error(`Unexpected archive entry outside project data: ${path}`);
      if ((mode & 0o170000) === 0o120000) throw new Error(`Archive contains a symbolic link: ${path}`);
      if (
        entries.has(path) ||
        [...entries.keys()].some((prior) => {
          const priorLower = prior.toLowerCase();
          const pathLower = path.toLowerCase();
          return (
            priorLower === pathLower || priorLower.startsWith(`${pathLower}/`) || pathLower.startsWith(`${priorLower}/`)
          );
        })
      )
        throw new Error(`Archive contains a duplicate or colliding path: ${path}`);
      if (entries.size >= MAX_ENTRIES + 1) throw new RangeError(`Archive exceeds the ${MAX_ENTRIES} file limit.`);
      if (entry.uncompressedSize > MAX_ENTRY_BYTES)
        throw new RangeError(`Archive entry exceeds the 2 GiB file limit: ${path}`);
      totalSize += entry.uncompressedSize;
      if (totalSize > MAX_TOTAL_BYTES) throw new RangeError('Archive exceeds the 8 GiB extraction limit.');
      if (entry.uncompressedSize > 0 && entry.compressedSize === 0)
        throw new Error(`Invalid compressed size for ${path}.`);
      if (entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > 1000)
        throw new RangeError(`Archive entry has an unsafe compression ratio: ${path}`);
      entries.set(path, entry);
    }
    const manifestEntry = entries.get('manifest.json');
    if (!manifestEntry || manifestEntry.uncompressedSize > MAX_MANIFEST_BYTES)
      throw new Error('Missing or oversized AIVEE package manifest.');
    const manifestStream = await new Promise((resolveStream, reject) =>
      zip.openReadStream(manifestEntry, (error, stream) => (error ? reject(error) : resolveStream(stream))),
    );
    const manifestChunks = [];
    for await (const chunk of manifestStream) manifestChunks.push(chunk);
    const manifest = JSON.parse(Buffer.concat(manifestChunks).toString('utf8'));
    if (
      manifest.format !== 'aivee-project' ||
      manifest.formatVersion !== FORMAT_VERSION ||
      !Array.isArray(manifest.files)
    )
      throw new Error(`Unsupported or invalid AIVEE project package version: ${manifest.formatVersion ?? 'unknown'}`);
    if (manifest.files.length !== entries.size - 1)
      throw new Error('Package manifest does not match archive contents.');
    const expected = new Map();
    for (const file of manifest.files) {
      if (
        !safeRelativePath(file.path) ||
        file.path === 'manifest.json' ||
        expected.has(file.path) ||
        !Number.isSafeInteger(file.size) ||
        file.size < 0 ||
        !Number.isSafeInteger(file.mode) ||
        file.mode < 0 ||
        file.mode > 0o777 ||
        !/^[a-f0-9]{64}$/.test(file.sha256)
      )
        throw new Error('Invalid file record in package manifest.');
      if (!entries.has(`project/${file.path}`) || entries.get(`project/${file.path}`).uncompressedSize !== file.size)
        throw new Error(`Missing or mismatched package file: ${file.path}`);
      expected.set(file.path, file);
    }
    for (const path of entries.keys()) {
      if (path === 'manifest.json') continue;
      const projectPath = path.slice('project/'.length);
      if (!expected.has(projectPath)) throw new Error(`Unlisted file in package: ${path}`);
    }
    if (!expected.has('meta.json') || !expected.has('timeline.json'))
      throw new Error('Package is missing project metadata or timeline.');
    mkdirSync(projectsDirectory, { recursive: true });
    const staging = mkdtempSync(join(projectsDirectory, '.aivee-open-'));
    const stagedProject = join(staging, 'project');
    mkdirSync(stagedProject);
    const lock = join(projectsDirectory, `.${slug}.aivee-open.lock`);
    let locked = false;
    try {
      const metadataPaths = ['timeline.json', 'meta.json', 'assets/manifest.json'];
      async function extract(path, file) {
        const target = join(stagedProject, ...path.split('/'));
        mkdirSync(dirname(target), { recursive: true });
        const actual = await streamEntry(zip, entries.get(`project/${path}`), target);
        if (actual.bytes !== file.size || actual.sha256 !== file.sha256)
          throw new Error(`Integrity check failed for package file: ${path}`);
        chmodSync(target, file.mode);
      }
      for (const path of metadataPaths) {
        const file = expected.get(path);
        if (file) {
          if (file.size > MAX_PROJECT_JSON_BYTES)
            throw new RangeError(`Package metadata exceeds the 16 MiB limit: ${path}`);
          await extract(path, file);
        }
      }
      const timeline = readProjectJson(join(stagedProject, 'timeline.json'), 'Package timeline');
      validateTimeline(timeline);
      const models = portableModelRecords(stagedProject, timeline);
      for (const asset of models) {
        const entry = expected.get(asset.path);
        if (!entry) throw modelError('MODEL_SOURCE_NOT_INCLUDED', asset.id, 'is not included in the portable project');
        if (entry.size !== asset.sizeBytes || entry.sha256 !== asset.sha256)
          throw modelError('MODEL_INTEGRITY', asset.id, 'archive and project model records disagree');
      }
      for (const [path, file] of expected) {
        if (!metadataPaths.includes(path)) await extract(path, file);
      }
      validateCompositionSources(stagedProject, timeline, expected.keys());
      readTimelineScenes(stagedProject, timeline, expected.keys());
      readTimelineModels(stagedProject, { ...timeline, assets: models }, expected.keys());
      readTimelineColorLuts(stagedProject, timeline, expected.keys());
      readProjectJson(join(stagedProject, 'meta.json'), 'Package metadata');
      for (const asset of timeline.assets) {
        const sourcePath = resolve(stagedProject, asset.path);
        if (!sourcePath.startsWith(`${stagedProject}${sep}`) || !existsSync(sourcePath))
          throw new Error(`Package is missing registered timeline asset: ${asset.path}`);
        for (const proxy of asset.proxies ?? []) {
          const proxyPath = resolve(stagedProject, proxy.path);
          if (!proxyPath.startsWith(`${stagedProject}${sep}`) || !existsSync(proxyPath))
            throw new Error(`Package is missing registered asset proxy: ${proxy.path}`);
        }
      }
      if (existsSync(destination)) throw new Error(`Project already exists: ${destination}`);
      mkdirSync(lock);
      locked = true;
      if (existsSync(destination)) throw new Error(`Project already exists: ${destination}`);
      renameSync(stagedProject, destination);
      rmSync(lock, { recursive: true, force: true });
      locked = false;
      return { projectPath: destination, fileCount: expected.size, totalBytes: totalSize };
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      if (locked) rmSync(lock, { recursive: true, force: true });
      throw error;
    }
  } finally {
    zip.close();
  }
}
