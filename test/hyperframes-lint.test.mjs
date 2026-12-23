import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cliPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.mjs');

test('AIVEE lint ignores repeated static decorative media without data-start', (t) => {
  const result = lintFixture('<img id="icon-one" src="icon.svg"><img id="icon-two" src="icon.svg">', t);

  assert.equal(result.status, 0, result.output);
  assert.doesNotMatch(result.output, /duplicate_media_discovery_risk/);
  assert.match(result.output, /0 errors, 0 warnings/);
});

test('AIVEE lint still warns when timed media has duplicate discovery fingerprints', (t) => {
  const result = lintFixture(
    '<img id="video-one" src="icon.svg" data-start="0" data-duration="1">' +
      '<img id="video-two" src="icon.svg" data-start="0" data-duration="1">',
    t,
  );

  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /duplicate_media_discovery_risk/);
  assert.match(result.output, /0 error(?:\(s\))?, 1 warning(?:\(s\))?/);
});

test('AIVEE lint still errors on duplicate timed media ids', (t) => {
  const result = lintFixture(
    '<img id="same" src="icon.svg" data-start="0" data-duration="1">' +
      '<img id="same" src="icon.svg" data-start="0" data-duration="1">',
    t,
  );

  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /duplicate_media_id/);
  assert.match(result.output, /1 error/);
});

function lintFixture(mediaMarkup, t) {
  const root = mkdtempSync(join(tmpdir(), 'aivee-hyperframes-lint-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, 'index.html'),
    `<!doctype html><html><body><main id="root" data-composition-id="root" data-width="320" data-height="180" data-duration="1" data-no-timeline>${mediaMarkup}</main></body></html>\n`,
  );
  writeFileSync(join(root, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>\n');
  const result = spawnSync(process.execPath, [cliPath, 'lint', root], {
    encoding: 'utf8',
    env: { ...process.env, HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: root },
  });
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}
