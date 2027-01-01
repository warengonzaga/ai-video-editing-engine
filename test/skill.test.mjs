import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { sampleVisualProperty } from '../src/timeline/keyframes.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const skillPath = join(root, 'skills', 'aivee', 'SKILL.md');

test('aivee guide prints the bundled versioned skill without changing it', () => {
  const before = readFileSync(skillPath, 'utf8');
  const output = execFileSync(process.execPath, [join(root, 'src', 'cli.mjs'), 'guide'], { encoding: 'utf8' });
  assert.match(output, /^name: aivee$/m);
  const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.ok(output.includes(`engine-version: ${packageJson.version}`));
  assert.ok(output.includes(`This manual matches AIVEE ${packageJson.version}.`));
  assert.ok(before.includes(`  engine-version: ${packageJson.version}`));
  assert.match(output, /does not install or register a skill/);
  assert.ok(
    output.includes(`This manual matches AIVEE ${packageJson.version}. Check \`aivee capabilities\` when a workflow`),
  );
  assert.equal(readFileSync(skillPath, 'utf8'), before);
});

test('bundled skill version stays aligned with the npm package', () => {
  const manual = readFileSync(skillPath, 'utf8');
  const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.ok(manual.includes(`  engine-version: ${packageJson.version}`));
  assert.ok(manual.includes(`This manual matches AIVEE ${packageJson.version}.`));
});

test('npm package allowlist includes the offline-discovered skill', () => {
  const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.ok(packageJson.files.includes('skills/'));
  assert.ok(packageJson.files.includes('docs/getting-started.md'));
  assert.ok(readFileSync(skillPath, 'utf8').length > 0);
});

test('documented keyframe QA catches and fixes a timed state reset', () => {
  const keyframes = [
    { time: 0, properties: { x: 0.08 } },
    { time: 0.5, properties: { x: 0.7 }, ease: 'power2.out' },
    { time: 1, properties: { x: 0.2 } },
  ];
  assert.ok(Math.abs(sampleVisualProperty(keyframes, 'x', 0.75, 0.08) - 0.45) < 1e-9);
  assert.equal(sampleVisualProperty(keyframes, 'x', 1.5, 0.08), 0.2);

  const corrected = keyframes.slice(0, 2);
  assert.equal(sampleVisualProperty(corrected, 'x', 1.5, 0.08), 0.7);
  const manual = readFileSync(skillPath, 'utf8');
  assert.match(manual, /inspect the card's source keyframes/);
  assert.match(manual, /final keyframe and the clip's\s+end/);
});

test('manual documents AIVEE and Explainer Studio boundaries and APIs', () => {
  const manual = readFileSync(skillPath, 'utf8');
  for (const text of [
    'aivee timeline inspect',
    'aivee timeline edit',
    'aivee timeline validate',
    'aivee template compose',
    'sharedTracks',
    'registerMediaAssetAsync',
    'renderTimelineRangeAsync',
    'Explainer Studio owns\nexplainer scripts',
    'never writes into a\nStudio workspace',
  ]) {
    assert.ok(manual.includes(text), `missing manual content: ${text}`);
  }
});
