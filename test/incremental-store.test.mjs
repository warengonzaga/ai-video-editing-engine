import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { openStore } from '../src/render/incremental-store.mjs';

const PNG_1X1 = png1x1([16, 32, 48, 255]);
const span = { start: 0, end: 2, readStart: 0, readEnd: 2, key: 'a'.repeat(64) };

test('commits immutable frame entries, verifies hits, and discards a corrupt entry', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'aive-incremental-store-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const inputDirectory = join(root, 'staged');
  const cacheRoot = join(root, 'cache');
  await mkdir(inputDirectory, { mode: 0o700 });
  const first = join(inputDirectory, 'first.png');
  const second = join(inputDirectory, 'second.png');
  writeFileSync(first, PNG_1X1);
  writeFileSync(second, PNG_1X1);

  const store = await openStore(cacheRoot);
  context.after(() => store.close());
  assert.deepEqual(await store.lookup(span), { hit: false, reason: 'missing' });
  const committed = await store.commit(span, [first, second], {
    jobKey: 'job',
    fps: { numerator: 30, denominator: 1 },
  });
  assert.equal(committed.hit, true);
  assert.equal(committed.frameCount, 2);
  assert.deepEqual(await store.lookup(span), committed);

  writeFileSync(committed.files[0], Buffer.concat([PNG_1X1, Buffer.from('corrupt')]));
  assert.deepEqual(await store.lookup(span), { hit: false, reason: 'invalid-frame' });
  await assert.rejects(lstat(join(cacheRoot, 'entries', span.key)), { code: 'ENOENT' });

  const repaired = await store.commit(span, [first, second], {
    jobKey: 'recovery-job',
    fps: { numerator: 30, denominator: 1 },
  });
  assert.equal(repaired.hit, true);
  assert.equal(repaired.frameCount, 2);
  assert.equal((await store.lookup(span)).hit, true);

  writeFileSync(join(cacheRoot, 'entries', span.key, 'unexpected.png'), PNG_1X1);
  assert.deepEqual(await store.lookup(span), { hit: false, reason: 'unexpected-entry' });
  await assert.rejects(lstat(join(cacheRoot, 'entries', span.key)), { code: 'ENOENT' });
});

test('enforces a single writer lease and refuses symlinked cache roots', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'aive-incremental-lease-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const cacheRoot = join(root, 'cache');
  const first = await openStore(cacheRoot);
  context.after(() => first.close());
  await assert.rejects(openStore(cacheRoot), (error) => error.code === 'CACHE_BUSY');

  const linkedRoot = join(root, 'linked-cache');
  await symlink(cacheRoot, linkedRoot, 'dir');
  await assert.rejects(openStore(linkedRoot), /real directory/);

  const targetParent = join(root, 'external-parent');
  const linkedParent = join(root, 'linked-parent');
  await mkdir(targetParent);
  await symlink(targetParent, linkedParent, 'dir');
  const cacheThroughLinkedParent = join(linkedParent, 'new-cache');
  await assert.rejects(openStore(cacheThroughLinkedParent), (error) => error.code === 'CACHE_UNAVAILABLE');
  await assert.rejects(lstat(join(targetParent, 'new-cache')), { code: 'ENOENT' });
});

test('rejects malformed entries before they can be committed', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'aive-incremental-invalid-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const staged = join(root, 'not-a-png');
  writeFileSync(staged, 'not png');
  const store = await openStore(join(root, 'cache'));
  context.after(() => store.close());
  await assert.rejects(store.commit(span, [staged, staged]), (error) => error.code === 'CACHE_INVALID_ENTRY');
  assert.deepEqual((await store.lookup(span)).hit, false);
});

function png1x1(rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 6;
  const chunks = [
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from([0, ...rgba]))),
    chunk('IEND', Buffer.alloc(0)),
  ];
  return Buffer.concat([signature, ...chunks]);
}

function chunk(type, data) {
  const name = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
