import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';

const SCHEMA = 1;
const DEFAULT_LIMITS = { maxBytes: 8 * 1024 * 1024 * 1024, maxAgeHours: 72 };
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export async function openStore(rootPath, limits = {}, signal) {
  const root = resolve(rootPath);
  const config = { ...DEFAULT_LIMITS, ...limits };
  validateLimits(config);
  signal?.throwIfAborted();
  await assertNoLinkedStoreAncestor(root);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const rootInfo = await lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink())
    throw storeError('CACHE_UNAVAILABLE', 'Incremental cache root must be a real directory.');
  const resolvedRoot = await realpath(root);
  if (resolvedRoot !== root) throw storeError('CACHE_UNAVAILABLE', 'Incremental cache root resolves through a link.');
  await chmodPrivate(root);
  const entriesRoot = join(root, 'entries');
  await mkdir(entriesRoot, { recursive: true, mode: 0o700 });
  const quarantinePath = join(root, 'quarantined.json');
  if (await existsRegularFile(quarantinePath))
    throw storeError('CACHE_UNAVAILABLE', 'Incremental profile is quarantined after a nondeterministic refresh.');
  const leasePath = join(root, 'writer.lease');
  const owner = `${process.pid}:${randomUUID()}`;
  const lease = await acquireLease(leasePath, owner);
  const pinned = new Set();
  const decodedPixelDigests = new Map();
  let closed = false;

  const lookup = async (span) => {
    assertOpen();
    signal?.throwIfAborted();
    if (!isKey(span.key)) return miss('invalid-key');
    const directory = join(entriesRoot, span.key);
    try {
      const dirInfo = await lstat(directory);
      if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) return miss('unsafe-entry');
      const manifestPath = join(directory, 'manifest.json');
      const manifestInfo = await lstat(manifestPath);
      if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink() || manifestInfo.size > 1024 * 1024)
        return discard(directory, 'invalid-manifest');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      if (
        manifest.schema !== SCHEMA ||
        manifest.key !== span.key ||
        manifest.start !== span.start ||
        manifest.end !== span.end ||
        manifest.readStart !== span.readStart ||
        manifest.readEnd !== span.readEnd ||
        !Number.isSafeInteger(manifest.frameCount) ||
        manifest.frameCount !== span.end - span.start ||
        !Number.isSafeInteger(manifest.width) ||
        !Number.isSafeInteger(manifest.height) ||
        (span.width !== undefined && manifest.width !== span.width) ||
        (span.height !== undefined && manifest.height !== span.height) ||
        (span.fps !== undefined && JSON.stringify(manifest.fps) !== JSON.stringify(span.fps)) ||
        !Array.isArray(manifest.files) ||
        manifest.files.length !== manifest.frameCount
      )
        return discard(directory, 'manifest-mismatch');
      const expectedNames = new Set([
        'manifest.json',
        ...Array.from({ length: manifest.frameCount }, (_, index) => `${String(index).padStart(8, '0')}.png`),
      ]);
      const entryNames = await readdir(directory);
      if (entryNames.length !== expectedNames.size || entryNames.some((name) => !expectedNames.has(name)))
        return discard(directory, 'unexpected-entry');
      const files = [];
      for (let index = 0; index < manifest.files.length; index++) {
        signal?.throwIfAborted();
        const filename = `${String(index).padStart(8, '0')}.png`;
        const path = join(directory, filename);
        const entry = manifest.files[index];
        if (entry?.name !== filename || !isKey(entry.sha256)) return discard(directory, 'invalid-file-record');
        const fileInfo = await lstat(path);
        if (!fileInfo.isFile() || fileInfo.isSymbolicLink() || fileInfo.size !== entry.size)
          return discard(directory, 'invalid-frame');
        if (fileInfo.size > 64 * 1024 * 1024) return discard(directory, 'oversized-frame');
        const bytes = await readFile(path);
        const metadata = pngMetadata(bytes);
        if (!metadata || metadata.width !== manifest.width || metadata.height !== manifest.height)
          return discard(directory, 'invalid-png');
        const byteDigest = sha256(bytes);
        if (byteDigest !== entry.sha256) return discard(directory, 'frame-digest-mismatch');
        if (verifiedRgbaDigest(byteDigest, bytes, metadata, decodedPixelDigests) !== entry.rgbaSha256)
          return discard(directory, 'pixel-digest-mismatch');
        files.push(path);
      }
      pinned.add(span.key);
      return { hit: true, files, frameCount: manifest.frameCount, width: manifest.width, height: manifest.height };
    } catch (error) {
      if (error.code === 'ENOENT') return miss('missing');
      if (error.name === 'AbortError' || error.name === 'TimeoutError') throw error;
      return discard(directory, 'unreadable-entry');
    }
  };

  const commit = async (span, stagedFrames, metadata = {}) => {
    assertOpen();
    signal?.throwIfAborted();
    if (!isKey(span.key) || !Array.isArray(stagedFrames) || stagedFrames.length !== span.end - span.start)
      throw storeError('CACHE_INVALID_ENTRY', 'Incremental cache commit has invalid frame coverage.');
    const stage = join(root, `.staging-${randomUUID()}`);
    await mkdir(stage, { mode: 0o700 });
    try {
      const records = [];
      let width;
      let height;
      for (let index = 0; index < stagedFrames.length; index++) {
        signal?.throwIfAborted();
        const source = resolve(stagedFrames[index]);
        const info = await lstat(source);
        if (!info.isFile() || info.isSymbolicLink())
          throw storeError('CACHE_INVALID_ENTRY', 'Incremental frame must be a regular file.');
        const data = await readFile(source);
        const image = pngMetadata(data);
        if (
          !image ||
          (width !== undefined && (image.width !== width || image.height !== height)) ||
          (metadata.width !== undefined && image.width !== metadata.width) ||
          (metadata.height !== undefined && image.height !== metadata.height)
        )
          throw storeError('CACHE_INVALID_ENTRY', 'Incremental frame PNG is invalid or has inconsistent dimensions.');
        width = image.width;
        height = image.height;
        const filename = `${String(index).padStart(8, '0')}.png`;
        const destination = join(stage, filename);
        await copyFile(source, destination, constants.COPYFILE_EXCL);
        const byteDigest = sha256(data);
        records.push({
          name: filename,
          size: data.length,
          sha256: byteDigest,
          rgbaSha256: verifiedRgbaDigest(byteDigest, data, image, decodedPixelDigests),
        });
      }
      const manifest = {
        schema: SCHEMA,
        key: span.key,
        sourceJob: metadata.jobKey,
        start: span.start,
        end: span.end,
        readStart: span.readStart,
        readEnd: span.readEnd,
        frameCount: stagedFrames.length,
        width,
        height,
        fps: metadata.fps,
        runtimeDigest: metadata.runtimeDigest,
        createdAt: Date.now(),
        files: records,
      };
      const newBytes = records.reduce((sum, record) => sum + record.size, 0);
      if (newBytes > config.maxBytes)
        throw storeError('CACHE_UNAVAILABLE', 'Incremental capture exceeds the cache size limit.');
      await ensureCacheSpace(entriesRoot, span.key, newBytes, config.maxBytes, pinned);
      await writeFile(join(stage, 'manifest.json'), `${JSON.stringify(manifest)}\n`, { flag: 'wx', mode: 0o600 });
      const destination = join(entriesRoot, span.key);
      try {
        await rename(stage, destination);
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
        const existing = await lookup(span);
        if (existing.hit) {
          const existingDigests = await Promise.all(existing.files.map(async (file) => sha256(await readFile(file))));
          const stagedDigests = records.map((record) => record.sha256);
          if (existingDigests.some((digest, index) => digest !== stagedDigests[index])) {
            await writeFile(
              quarantinePath,
              `${JSON.stringify({ schema: SCHEMA, reason: 'nondeterministic-refresh', key: span.key, createdAt: Date.now() })}\n`,
              { flag: 'wx', mode: 0o600 },
            ).catch(() => undefined);
            throw storeError('NONDETERMINISTIC', 'An identical incremental key produced different PNG bytes.');
          }
        } else {
          await rename(stage, destination);
        }
      }
      return lookup(span);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  };

  const prune = async () => {
    assertOpen();
    const names = await readdir(entriesRoot, { withFileTypes: true });
    if (names.length > 10_000)
      throw storeError('CACHE_UNAVAILABLE', 'Incremental cache contains too many entries to prune safely.');
    for (const name of names) {
      if (name.name.startsWith('.staging-') && name.isDirectory() && !name.isSymbolicLink())
        await rm(join(entriesRoot, name.name), { recursive: true, force: true });
    }
    const entries = [];
    for (const name of names) {
      if (!isKey(name.name) || !name.isDirectory() || name.isSymbolicLink()) continue;
      const directory = join(entriesRoot, name.name);
      const manifestPath = join(directory, 'manifest.json');
      try {
        const info = await lstat(manifestPath);
        if (!info.isFile() || info.isSymbolicLink()) {
          await rm(directory, { recursive: true, force: true });
          continue;
        }
        if (info.size > 1024 * 1024) {
          await rm(directory, { recursive: true, force: true });
          continue;
        }
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
        const bytes = Array.isArray(manifest.files)
          ? manifest.files.reduce((sum, file) => sum + (Number(file.size) || 0), 0)
          : Infinity;
        entries.push({ directory, key: name.name, createdAt: Number(manifest.createdAt) || 0, bytes });
      } catch {
        await rm(directory, { recursive: true, force: true });
      }
    }
    entries.sort((left, right) => left.createdAt - right.createdAt);
    const maxAge = config.maxAgeHours * 60 * 60 * 1000;
    let bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    for (const entry of entries) {
      if (pinned.has(entry.key)) continue;
      if (Date.now() - entry.createdAt <= maxAge && bytes <= config.maxBytes) continue;
      await rm(entry.directory, { recursive: true, force: true });
      bytes -= entry.bytes;
    }
    return { entries: entries.length, bytes: Math.max(0, bytes) };
  };

  const close = async () => {
    if (closed) return;
    closed = true;
    await lease.close();
    try {
      const record = JSON.parse(await readFile(leasePath, 'utf8'));
      if (record.owner === owner) await rm(leasePath, { force: true });
    } catch {
      // A replaced or removed lease belongs to another writer.
    }
  };

  function assertOpen() {
    if (closed) throw storeError('CACHE_CLOSED', 'Incremental cache is closed.');
    signal?.throwIfAborted();
  }

  return { lookup, commit, prune, close };
}

async function assertNoLinkedStoreAncestor(root) {
  let current = dirname(root);
  while (true) {
    try {
      const info = await lstat(current);
      if (!info.isDirectory() || info.isSymbolicLink())
        throw storeError('CACHE_UNAVAILABLE', 'Incremental cache parent must be a real directory.');
      if ((await realpath(current)) !== current)
        throw storeError('CACHE_UNAVAILABLE', 'Incremental cache parent resolves through a link.');
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = dirname(current);
      if (parent === current)
        throw storeError('CACHE_UNAVAILABLE', 'Incremental cache parent could not be verified.');
      current = parent;
    }
  }
}

async function acquireLease(path, owner) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(path, 'wx', 0o600);
      await handle.writeFile(`${JSON.stringify({ owner, pid: process.pid, createdAt: Date.now() })}\n`);
      await handle.sync();
      return handle;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const record = JSON.parse(await readFile(path, 'utf8'));
        if (Number.isSafeInteger(record.pid) && !processIsAlive(record.pid)) {
          await rm(path, { force: true });
          continue;
        }
      } catch (readError) {
        if (readError.code !== 'ENOENT') throw storeError('CACHE_BUSY', 'Incremental cache writer lease is uncertain.');
      }
      throw storeError('CACHE_BUSY', 'Another writer holds the incremental cache lease.');
    }
  }
  throw storeError('CACHE_BUSY', 'Could not acquire incremental cache writer lease.');
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function discard(directory, reason) {
  await rm(directory, { recursive: true, force: true });
  return miss(reason);
}

function miss(reason) {
  return { hit: false, reason };
}

function validateLimits(limits) {
  if (!Number.isSafeInteger(limits.maxBytes) || limits.maxBytes < 1024 * 1024)
    throw new TypeError('Incremental cache maxBytes must be an integer of at least one MiB.');
  if (!Number.isFinite(limits.maxAgeHours) || limits.maxAgeHours <= 0 || limits.maxAgeHours > 720)
    throw new TypeError('Incremental cache maxAgeHours must be greater than 0 and at most 720.');
}

function pngMetadata(data) {
  if (data.length < 33 || !data.subarray(0, 8).equals(PNG_SIGNATURE)) return undefined;
  if (data.readUInt32BE(8) !== 13 || data.toString('ascii', 12, 16) !== 'IHDR') return undefined;
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  return width > 0 && height > 0
    ? { width, height, bitDepth: data[24], colorType: data[25], interlace: data[28] }
    : undefined;
}

function decodeRgba(data, metadata) {
  if (metadata.bitDepth !== 8 || ![0, 2, 4, 6].includes(metadata.colorType) || metadata.interlace !== 0)
    throw storeError('CACHE_INVALID_ENTRY', 'Incremental PNG must use supported non-interlaced 8-bit pixels.');
  const compressed = [];
  let offset = 8;
  let hasEnd = false;
  while (offset + 12 <= data.length) {
    const length = data.readUInt32BE(offset);
    const type = data.toString('ascii', offset + 4, offset + 8);
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > data.length) throw storeError('CACHE_INVALID_ENTRY', 'Incremental PNG has a truncated chunk.');
    if (type === 'IDAT') compressed.push(data.subarray(offset + 8, offset + 8 + length));
    if (type === 'IEND') {
      hasEnd = true;
      break;
    }
    offset = chunkEnd;
  }
  if (!hasEnd || compressed.length === 0) throw storeError('CACHE_INVALID_ENTRY', 'Incremental PNG has no image data.');
  const bytesPerPixel = metadata.colorType === 0 ? 1 : metadata.colorType === 2 ? 3 : metadata.colorType === 4 ? 2 : 4;
  const rowBytes = metadata.width * bytesPerPixel;
  const decoded = inflateSync(Buffer.concat(compressed), { maxOutputLength: (rowBytes + 1) * metadata.height });
  if (decoded.length !== (rowBytes + 1) * metadata.height)
    throw storeError('CACHE_INVALID_ENTRY', 'Incremental PNG pixel data has the wrong size.');
  const decodedPixelData = Buffer.alloc(rowBytes * metadata.height);
  for (let row = 0; row < metadata.height; row++) {
    const sourceStart = row * (rowBytes + 1);
    const filter = decoded[sourceStart];
    const rowStart = row * rowBytes;
    const previousStart = rowStart - rowBytes;
    for (let column = 0; column < rowBytes; column++) {
      const raw = decoded[sourceStart + 1 + column];
      const left = column >= bytesPerPixel ? decodedPixelData[rowStart + column - bytesPerPixel] : 0;
      const above = row > 0 ? decodedPixelData[previousStart + column] : 0;
      const upperLeft =
        row > 0 && column >= bytesPerPixel ? decodedPixelData[previousStart + column - bytesPerPixel] : 0;
      let predictor;
      if (filter === 0) predictor = 0;
      else if (filter === 1) predictor = left;
      else if (filter === 2) predictor = above;
      else if (filter === 3) predictor = Math.floor((left + above) / 2);
      else if (filter === 4) predictor = paeth(left, above, upperLeft);
      else throw storeError('CACHE_INVALID_ENTRY', 'Incremental PNG uses an unknown row filter.');
      decodedPixelData[rowStart + column] = (raw + predictor) & 0xff;
    }
  }
  const rgba = Buffer.alloc(metadata.width * metadata.height * 4);
  for (let pixel = 0; pixel < metadata.width * metadata.height; pixel++) {
    const source = pixel * bytesPerPixel;
    const destination = pixel * 4;
    if (metadata.colorType === 0) {
      rgba[destination] = decodedPixelData[source];
      rgba[destination + 1] = decodedPixelData[source];
      rgba[destination + 2] = decodedPixelData[source];
      rgba[destination + 3] = 255;
    } else if (metadata.colorType === 2) {
      rgba[destination] = decodedPixelData[source];
      rgba[destination + 1] = decodedPixelData[source + 1];
      rgba[destination + 2] = decodedPixelData[source + 2];
      rgba[destination + 3] = 255;
    } else if (metadata.colorType === 4) {
      rgba[destination] = decodedPixelData[source];
      rgba[destination + 1] = decodedPixelData[source];
      rgba[destination + 2] = decodedPixelData[source];
      rgba[destination + 3] = decodedPixelData[source + 1];
    } else {
      decodedPixelData.copy(rgba, destination, source, source + 4);
    }
  }
  return rgba;
}

export function decodePngRgba(data) {
  const metadata = pngMetadata(data);
  if (!metadata) throw storeError('CACHE_INVALID_ENTRY', 'PNG metadata is invalid.');
  return decodeRgba(data, metadata);
}

function paeth(left, above, upperLeft) {
  const prediction = left + above - upperLeft;
  const leftDistance = Math.abs(prediction - left);
  const aboveDistance = Math.abs(prediction - above);
  const upperLeftDistance = Math.abs(prediction - upperLeft);
  return leftDistance <= aboveDistance && leftDistance <= upperLeftDistance
    ? left
    : aboveDistance <= upperLeftDistance
      ? above
      : upperLeft;
}

async function ensureCacheSpace(entriesRoot, excludedKey, requiredBytes, maxBytes, pinned) {
  const entries = await readdir(entriesRoot, { withFileTypes: true });
  if (entries.length > 10_000) throw storeError('CACHE_UNAVAILABLE', 'Incremental cache contains too many entries.');
  const records = [];
  for (const entry of entries) {
    if (!isKey(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) continue;
    const manifestPath = join(entriesRoot, entry.name, 'manifest.json');
    try {
      const info = await lstat(manifestPath);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) continue;
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      if (!Array.isArray(manifest.files)) continue;
      records.push({
        key: entry.name,
        directory: join(entriesRoot, entry.name),
        createdAt: Number(manifest.createdAt) || 0,
        bytes: manifest.files.reduce((sum, file) => sum + (Number(file.size) || 0), 0),
      });
    } catch {
      // Invalid entries are ignored here and removed by the next prune or lookup.
    }
  }
  let total = records.filter(({ key }) => key !== excludedKey).reduce((sum, entry) => sum + entry.bytes, 0);
  if (total + requiredBytes <= maxBytes) return;
  records.sort((left, right) => left.createdAt - right.createdAt);
  for (const entry of records) {
    if (entry.key === excludedKey || pinned.has(entry.key)) continue;
    await rm(entry.directory, { recursive: true, force: true });
    total -= entry.bytes;
    if (total + requiredBytes <= maxBytes) return;
  }
  if (total + requiredBytes > maxBytes)
    throw storeError('CACHE_UNAVAILABLE', 'Incremental cache has no unpinned bounded space for this capture.');
}

async function existsRegularFile(path) {
  try {
    const info = await lstat(path);
    return info.isFile() && !info.isSymbolicLink();
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function isKey(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function verifiedRgbaDigest(byteDigest, data, metadata, cache) {
  const cached = cache.get(byteDigest);
  if (cached && cached.width === metadata.width && cached.height === metadata.height) return cached.rgbaSha256;
  const rgbaSha256 = sha256(decodeRgba(data, metadata));
  if (cache.size >= 8192) cache.delete(cache.keys().next().value);
  cache.set(byteDigest, { width: metadata.width, height: metadata.height, rgbaSha256 });
  return rgbaSha256;
}

async function chmodPrivate(path) {
  try {
    const info = await lstat(path);
    if ((info.mode & 0o077) !== 0)
      throw storeError('CACHE_UNAVAILABLE', 'Incremental cache root must not be accessible to other users.');
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
}

function storeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}
