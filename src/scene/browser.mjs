// Serialized into the capture document so it runs synchronously before HyperFrames initializes.
export function registerScenes(
  config,
  probeWebgl,
  createBrowserModels,
  createSceneControls,
  sampleSceneChannel,
  sampleCameraPath,
  createBrowserRig,
  createScenePost,
  createSceneSampling,
  sceneSampleTimes,
  createSceneProcedural,
) {
  const { modules, instances, width, height, threeRevision, models } = config;
  const runtime = window.__hyperframes;
  const THREE = window.AIVEE_THREE;
  const imports = new Map();
  const activePostInstances = instances.filter((instance) => instance.post);
  const scaledPixels = (instance) => width * height * (instance.sampling?.spatialScale ?? 1) ** 2;
  if (activePostInstances.reduce((total, instance) => total + scaledPixels(instance), 0) > 16_000_000)
    throw new Error('SCENE_POST_TARGET_LIMIT: combined scaled post targets exceed 16 million pixels.');
  const estimatedBytes = instances.reduce((total, instance) => {
    const pixels = scaledPixels(instance);
    const samples = instance.sampling ? instance.sampling.temporalSamples : 0;
    return total + pixels * 8 * (samples + (instance.post ? 1 : 0));
  }, 0);
  if (estimatedBytes > 256 * 1024 * 1024)
    throw new Error('SCENE_SAMPLING_MEMORY_LIMIT: scene sampling and post targets exceed 256 MiB.');
  const proceduralBudget = { surfaces: 0, particleFields: 0, particles: 0, texels: 0 };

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
    let browserRig;
    let post;
    let sampling;
    let procedural;
    let disposed = false;
    const blockerTransformState = new Map();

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
        const scale = instance.sampling?.spatialScale ?? 1;
        if (instance.post && createScenePost)
          post = createScenePost(THREE, renderer, width * scale, height * scale, instance.post, width, height);
        if (instance.sampling && createSceneSampling)
          sampling = createSceneSampling(
            THREE,
            renderer,
            width,
            height,
            instance.sampling,
            instance.sampling.temporalSamples,
          );
        if (instance.bindings) {
          sceneModels = createBrowserModels(THREE, models, instance.bindings, instance.animations);
          await sceneModels.ready;
          if (disposed) return;
        }
        const module = await importScene(instance.module);
        if (disposed) return;
        controls = createSceneControls(
          THREE,
          camera,
          instance.controls,
          instance.keyframes,
          sampleSceneChannel,
          sampleCameraPath,
        );
        procedural = createSceneProcedural(THREE, proceduralBudget);
        if (instance.rig) {
          const rootId = instance.rig.joints.find(({ parent }) => parent === null)?.id;
          const rootPosition = instance.controls.find(({ id }) => id === rootId)?.defaults.position ?? [0, 0, 0];
          browserRig = createBrowserRig(THREE, scene, instance.rig, controls.bindControl, rootPosition);
        }
        authored = await module.createScene({
          THREE,
          scene,
          camera,
          parameters: Object.freeze(instance.parameters),
          rig: browserRig,
          bindControl: controls.bindControl,
          procedural: procedural.api,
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
        procedural.finishSetup();
        browserRig?.assertIntegrity();
        checkContext();
        if (typeof authored?.renderAt !== 'function' || typeof authored.dispose !== 'function')
          throw new TypeError('createScene must return renderAt and dispose functions.');
      } catch (error) {
        post?.dispose();
        sampling?.dispose();
        procedural?.dispose();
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
          const drawAt = async (time) => {
            controls.restore();
            sceneModels?.seek(time);
            await authored.renderAt(time, signal);
            browserRig?.assertIntegrity(true);
            if (signal.aborted) return false;
            procedural?.seek(time);
            checkContext();
            controls.apply(time);
            browserRig?.assertIntegrity();
            if (post) post.render(scene, camera);
            else renderer.render(scene, camera);
            checkContext();
            return true;
          };
          const times = instance.sampling
            ? sceneSampleTimes(
                sourceTime,
                instance.timelineStart,
                instance.animationSourceOffset,
                instance.durationSeconds,
                config.fps,
                instance.sampling,
                instance.cameraCuts,
              )
            : [sourceTime];
          if (sampling) await sampling.render(times, (_index, time) => drawAt(time));
          else await drawAt(sourceTime);
          if (signal.aborted) return;
          const observation = config.sceneObservations?.[instance.id];
          if (observation) {
            scene.updateMatrixWorld(true);
            camera.updateMatrixWorld(true);
            const namedObjects = new Map();
            if (observation.landmarks?.length)
              scene.traverse((object) => {
                if (!object.name) return;
                const matches = namedObjects.get(object.name) ?? [];
                matches.push(object);
                namedObjects.set(object.name, matches);
              });
            const blockerRoots = [];
            let blockerUnsupported = false;
            for (const blockerName of observation.landmarks?.length ? (observation.blockers ?? []) : []) {
              const matches = namedObjects.get(blockerName) ?? [];
              if (matches.length !== 1) {
                blockerUnsupported = true;
                continue;
              }
              let meshes = 0;
              const transformState = [];
              matches[0].traverse((node) => {
                transformState.push([node.uuid, ...node.matrixWorld.elements]);
                if (!node.isMesh) return;
                meshes++;
                if (
                  node.isSkinnedMesh ||
                  node.morphTargetInfluences ||
                  node.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender
                ) {
                  blockerUnsupported = true;
                  return;
                }
                for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
                  if (
                    !material ||
                    material.isShaderMaterial ||
                    material.isRawShaderMaterial ||
                    material.transparent ||
                    material.opacity < 1 ||
                    material.alphaTest > 0 ||
                    material.alphaMap ||
                    material.map ||
                    material.transmission > 0
                  ) {
                    blockerUnsupported = true;
                    break;
                  }
                }
              });
              if (meshes === 0) blockerUnsupported = true;
              const signature = JSON.stringify(transformState);
              const previous = blockerTransformState.get(blockerName);
              if (previous !== undefined && previous !== signature) blockerUnsupported = true;
              else blockerTransformState.set(blockerName, signature);
              blockerRoots.push(matches[0]);
            }
            const points = (observation.landmarks ?? []).map(({ id, object: objectName, point }) => {
              const matches = namedObjects.get(objectName) ?? [];
              if (matches.length !== 1) return { id, reason: matches.length ? 'ambiguous-object' : 'missing-object' };
              const object = matches[0];
              const world = object.localToWorld(new THREE.Vector3(...point));
              const projected = world.clone().project(camera);
              const worldQuaternion = object.getWorldQuaternion(new THREE.Quaternion());
              let visible = true;
              for (let node = object; node && node !== scene; node = node.parent) visible &&= node.visible;
              const matrix = object.matrixWorld.elements;
              const x = new THREE.Vector3(matrix[0], matrix[1], matrix[2]);
              const y = new THREE.Vector3(matrix[4], matrix[5], matrix[6]);
              const z = new THREE.Vector3(matrix[8], matrix[9], matrix[10]);
              const determinant = x.dot(y.clone().cross(z));
              const singular = Math.abs(determinant) < 1e-10;
              const sheared =
                Math.abs(x.clone().normalize().dot(y.clone().normalize())) > 1e-6 ||
                Math.abs(x.clone().normalize().dot(z.clone().normalize())) > 1e-6 ||
                Math.abs(y.clone().normalize().dot(z.clone().normalize())) > 1e-6;
              let occlusion;
              if (observation.blockers?.length) {
                if (blockerUnsupported) occlusion = 'unsupported-blocker';
                else {
                  const direction = world.clone().sub(camera.position);
                  const distance = direction.length();
                  const raycaster = new THREE.Raycaster(
                    camera.position,
                    direction.normalize(),
                    0,
                    Math.max(0, distance - 1e-6),
                  );
                  occlusion = raycaster.intersectObjects(blockerRoots, true).length ? 'blocked' : 'clear';
                }
              }
              return {
                id,
                world: [world.x, world.y, world.z],
                projectedNdc: [projected.x, projected.y, projected.z],
                worldQuaternion: [worldQuaternion.x, worldQuaternion.y, worldQuaternion.z, worldQuaternion.w],
                visible,
                inFrustum:
                  projected.z >= -1 && projected.z <= 1 && Math.abs(projected.x) <= 1 && Math.abs(projected.y) <= 1,
                behindCamera: world.clone().applyMatrix4(camera.matrixWorldInverse).z >= 0,
                mirrored: determinant < 0,
                singular,
                sheared,
                ...(occlusion ? { occlusion } : {}),
              };
            });
            const cameraWorldQuaternion = camera.getWorldQuaternion(new THREE.Quaternion());
            window.__aiveeSceneObservations ??= [];
            window.__aiveeSceneObservations.push({
              occurrence: label,
              sourceTimeSeconds: sourceTime,
              cameraWorld: camera.matrixWorld.toArray(),
              cameraWorldQuaternion: [
                cameraWorldQuaternion.x,
                cameraWorldQuaternion.y,
                cameraWorldQuaternion.z,
                cameraWorldQuaternion.w,
              ],
              cameraView: camera.matrixWorldInverse.toArray(),
              cameraProjection: camera.projectionMatrix.toArray(),
              cameraFov: camera.fov,
              cameraFocus: camera.focus,
              points,
            });
          }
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
          try {
            procedural?.dispose();
          } finally {
            try {
              post?.dispose();
              sampling?.dispose();
              sceneModels?.dispose();
            } finally {
              scene?.clear();
              renderer?.dispose();
              gl?.getExtension('WEBGL_lose_context')?.loseContext();
            }
          }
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
