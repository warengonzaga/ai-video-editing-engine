// Serialized into the capture document so it runs synchronously before HyperFrames initializes.
export function registerScenes(config, probeWebgl, createBrowserModels, createSceneControls, sampleSceneChannel) {
  const { modules, instances, width, height, threeRevision, models } = config;
  const runtime = window.__hyperframes;
  const THREE = window.AIVEE_THREE;
  const imports = new Map();

  function importScene(index) {
    if (!imports.has(index)) {
      const bytes = Uint8Array.from(atob(modules[index]), (character) => character.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }));
      imports.set(
        index,
        import(url).finally(() => URL.revokeObjectURL(url)),
      );
    }
    return imports.get(index);
  }

  const unregister = instances.map((instance) => {
    const host = document.getElementById(instance.id);
    const canvas = host.querySelector('canvas');
    const label = `${instance.trackId}/${instance.clipId}`;
    let scene;
    let camera;
    let renderer;
    let gl;
    let authored;
    let sceneModels;
    let controls;
    let disposed = false;

    function checkContext() {
      if (gl.isContextLost()) throw new Error(`SCENE_CONTEXT_LOST: WebGL2 context lost for ${label}.`);
    }

    const ready = Promise.resolve().then(async () => {
      if (disposed) return;
      if (THREE?.REVISION !== threeRevision) throw new Error('SCENE_RUNTIME_MISMATCH: unexpected Three.js revision.');
      ({ gl } = probeWebgl(canvas));
      if (!gl) throw new Error(`SCENE_WEBGL_UNAVAILABLE: WebGL2 draw/readback failed for ${label}.`);
      try {
        scene = new THREE.Scene();
        camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 1000);
        renderer = new THREE.WebGLRenderer({ canvas, context: gl, alpha: true });
        renderer.setClearColor(0, 0);
        renderer.setSize(width, height, false);
        if (instance.bindings) {
          sceneModels = createBrowserModels(THREE, models, instance.bindings, instance.animations);
          await sceneModels.ready;
          if (disposed) return;
        }
        const module = await importScene(instance.module);
        if (disposed) return;
        controls = createSceneControls(THREE, camera, instance.controls, instance.keyframes, sampleSceneChannel);
        authored = await module.createScene({
          THREE,
          scene,
          camera,
          parameters: Object.freeze(instance.parameters),
          bindControl: controls.bindControl,
          loadModel(name) {
            if (sceneModels) return sceneModels.loadModel(name);
            throw new Error(`MODEL_BINDING_UNKNOWN: "${name}" is not declared for ${label}.`);
          },
        });
        if (disposed) {
          authored?.dispose?.();
          return;
        }
        controls.finishSetup(sceneModels);
        checkContext();
        if (typeof authored?.renderAt !== 'function' || typeof authored.dispose !== 'function')
          throw new TypeError('createScene must return renderAt and dispose functions.');
      } catch (error) {
        sceneModels?.dispose();
        if (disposed) return;
        checkContext();
        throw new Error(`SCENE_SETUP_FAILED: ${label}: ${error.message ?? error}`, { cause: error });
      }
    });

    return runtime.registerFrameSource({
      element: host,
      ready,
      async render(sourceTime, signal) {
        checkContext();
        try {
          controls.restore();
          sceneModels?.seek(sourceTime);
          await authored.renderAt(sourceTime, signal);
          if (signal.aborted) return;
          checkContext();
          controls.apply(sourceTime);
          renderer.render(scene, camera);
          checkContext();
          setSceneTransition(host, instance, sourceTime - instance.animationSourceOffset);
        } catch (error) {
          if (signal.aborted) return;
          checkContext();
          throw new Error(`SCENE_DRAW_FAILED: ${label}: ${error.message ?? error}`, { cause: error });
        }
      },
      dispose() {
        disposed = true;
        try {
          authored?.dispose?.();
        } finally {
          sceneModels?.dispose();
          scene?.clear();
          renderer?.dispose();
          gl?.getExtension('WEBGL_lose_context')?.loseContext();
        }
      },
    });
  });

  function setSceneTransition(host, instance, time) {
    const progress = (value) => Math.min(Math.max(value, 0), 1);
    for (const [field, { inSeconds, outSeconds }] of Object.entries(instance.transitions)) {
      const value = Math.min(
        inSeconds ? progress(time / inSeconds) : 1,
        outSeconds ? progress((instance.durationSeconds - time) / outSeconds) : 1,
      );
      host.style.setProperty(field, String(value));
    }
  }

  window.addEventListener(
    'pagehide',
    () => {
      for (const dispose of unregister) dispose();
    },
    { once: true },
  );
}

// Use the same context attributes and draw/readback check for doctor and capture.
export function probeWebgl(canvas) {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, preserveDrawingBuffer: true });
  if (!gl) return { backend: 'unavailable' };
  gl.clearColor(1, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  const pixel = new Uint8Array(4);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  if (gl.getError() !== gl.NO_ERROR || pixel[0] !== 255 || pixel[3] !== 255) {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { backend: 'unavailable' };
  }
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : '';
  let backend = 'unknown';
  if (/swiftshader|llvmpipe|softpipe|software|swrast|warp/i.test(renderer)) backend = 'software';
  else if (/nvidia|geforce|radeon|apple|intel|adreno|mali|powervr/i.test(renderer)) backend = 'hardware';
  return { gl, backend };
}
