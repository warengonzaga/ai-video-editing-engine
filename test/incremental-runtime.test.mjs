import assert from 'node:assert/strict';
import { appendFileSync, existsSync, lstatSync, mkdtempSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createVideoProject } from '../src/project/create.mjs';
import { planCapture } from '../src/render/incremental-plan.mjs';
import { inspectIncrementalRuntime } from '../src/render/incremental-runtime.mjs';
import { createProjectTimeline } from '../src/timeline/project.mjs';

test('project GSAP changes invalidate incremental cache keys', (context) => {
  const browser = [
    process.env.HYPERFRAMES_BROWSER_PATH,
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((candidate) => {
    if (!candidate || !existsSync(candidate)) return false;
    try {
      const info = lstatSync(candidate);
      return info.isFile() && !info.isSymbolicLink();
    } catch {
      return false;
    }
  });
  if (!browser) return context.skip('A local Chromium browser is not installed.');

  const root = mkdtempSync(join(tmpdir(), 'aivee-incremental-runtime-'));
  const previousBrowser = process.env.HYPERFRAMES_BROWSER_PATH;
  process.env.HYPERFRAMES_BROWSER_PATH = browser;
  context.after(() => {
    if (previousBrowser === undefined) delete process.env.HYPERFRAMES_BROWSER_PATH;
    else process.env.HYPERFRAMES_BROWSER_PATH = previousBrowser;
    rmSync(root, { recursive: true, force: true });
  });

  const project = createVideoProject(root, 'runtime-dependency', {
    width: 320,
    height: 180,
    fps: 30,
    durationSeconds: 1,
    backgroundColor: '#10141c',
  });
  const timeline = createProjectTimeline(project);
  const renderSpec = {
    format: 'png-sequence',
    quality: 'draft',
    workers: 1,
    width: 320,
    height: 180,
    fps: 30,
    durationSeconds: 1,
    backgroundColor: '#10141c',
    sourceFit: 'contain',
    useProxies: false,
  };
  const before = inspectIncrementalRuntime(project, timeline, renderSpec);
  assert.equal(before.available, true, JSON.stringify(before));
  const beforePlan = planCapture({
    timeline,
    renderSpec,
    profile: renderSpec,
    dependencies: { environmentDigest: before.runtimeDigest },
  });

  appendFileSync(join(project, 'assets', 'gsap.min.js'), '\n/* project-specific runtime change */\n');
  const after = inspectIncrementalRuntime(project, timeline, renderSpec);
  assert.equal(after.available, true, JSON.stringify(after));
  const afterPlan = planCapture({
    timeline,
    renderSpec,
    profile: renderSpec,
    dependencies: { environmentDigest: after.runtimeDigest },
  });

  assert.notEqual(after.runtimeDigest, before.runtimeDigest);
  assert.notEqual(afterPlan.spans[0].key, beforePlan.spans[0].key);

  const projectGsap = join(project, 'assets', 'gsap.min.js');
  renameSync(projectGsap, join(project, 'assets', 'gsap-original.min.js'));
  symlinkSync('gsap-original.min.js', projectGsap);
  assert.equal(inspectIncrementalRuntime(project, timeline, renderSpec).available, false);
});
