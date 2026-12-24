import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createVideoProject } from '../project/create.mjs';
import { renderProjectAsync } from '../render/hyperframes.mjs';
import { probeWebgl } from './browser.mjs';
import { createSceneCapture } from './capture.mjs';
import { sceneError, threeRuntime } from './sources.mjs';

const require = createRequire(import.meta.url);
const backends = ['unavailable', 'unknown', 'software', 'hardware'];

export async function probeSceneWebgl({ signal } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'aivee-webgl-'));
  try {
    const project = createVideoProject(root, 'webgl-probe', {
      width: 64,
      height: 64,
      fps: 12,
      durationSeconds: 1 / 12,
    });
    const capture = createSceneCapture(project, new Map());
    const frames = join(root, 'frames');
    capture.write(`<!doctype html><html><head><title>AIVEE WebGL2 probe</title>
<link rel="icon" href="data:,"><script src="assets/gsap.min.js"></script>${capture.bundleTag}</head>
<body style="margin:0"><div id="root" data-composition-id="root" data-start="0" data-duration="${1 / 12}"
data-width="64" data-height="64" style="width:64px;height:64px"></div><script>
const result = (${probeWebgl.toString()})(document.createElement('canvas'));
const code = window.AIVEE_THREE?.REVISION === ${JSON.stringify(threeRuntime.revision)}
  ? ${JSON.stringify(backends)}.indexOf(result.backend) + 1 : 0;
document.getElementById('root').style.backgroundColor = 'rgb(' + (code * 50) + ',0,0)';
result.gl?.getExtension('WEBGL_lose_context')?.loseContext();
window.__timelines = { root: gsap.timeline({ paused: true }) };
</script></body></html>`);
    await renderProjectAsync(
      project,
      frames,
      'draft',
      {
        format: 'png-sequence',
        workers: 1,
        timeoutSeconds: 60,
        signal,
      },
      undefined,
      { entry: capture.entry, durationSeconds: 1 / 12 },
    );
    const frame = readdirSync(frames).find((file) => file.endsWith('.png'));
    const decoded = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        join(frames, frame),
        '-vf',
        'crop=1:1:32:32,format=rgb24',
        '-frames:v',
        '1',
        '-f',
        'rawvideo',
        '-threads',
        '1',
        'pipe:1',
      ],
      { windowsHide: true },
    );
    const red = decoded.stdout?.[0];
    const backend = red % 50 === 0 ? backends[red / 50 - 1] : undefined;
    if (decoded.status !== 0 || !backend)
      throw sceneError('SCENE_BROWSER_PROBE_FAILED', 'The rendered WebGL2 diagnostic pixel was invalid.');
    return {
      threeRevision: threeRuntime.revision,
      threeVersion: threeRuntime.version,
      hyperframesVersion: require('hyperframes/package.json').version,
      webgl2: backend !== 'unavailable',
      backend,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
