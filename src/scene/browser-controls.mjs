// Serialized into capture. Each occurrence owns its bindings and writes only its declared properties.
export function createSceneControls(THREE, camera, declarations = [], keyframes = {}, sample, samplePath) {
  const targets = new Map(declarations.map((control) => [control.id, { ...control }]));
  const cameraControl = targets.get('camera');
  if (cameraControl) cameraControl.object = camera;
  const bound = new Set([camera]);
  const writers = [];
  let ready = false;

  function writer({ id, object }, property, fallback, write) {
    const keys = Object.hasOwn(keyframes, id) ? (keyframes[id][property] ?? []) : [];
    return (time) => write.call(object, sample(property, fallback, keys, time), time >= 0);
  }

  return {
    bindControl(id, object) {
      const control = targets.get(id);
      if (ready || !control || id === 'camera' || control.object || bound.has(object))
        throw new TypeError(
          `Cannot bind scene control ${JSON.stringify(id)} more than once or outside declared setup.`,
        );
      const kind = control.kind;
      const compatible =
        kind === 'object'
          ? object instanceof THREE.Object3D && !object.isLight && !object.isCamera && !object.isScene && !object.isBone
          : kind === 'ambientLight'
            ? object instanceof THREE.AmbientLight
            : object instanceof THREE.DirectionalLight;
      if (!compatible) throw new TypeError(`Scene control ${id} requires a Three.js ${kind} binding.`);
      control.object = object;
      bound.add(object);
    },
    finishSetup(models) {
      ready = true;
      for (const control of targets.values()) {
        const { id, object, defaults } = control;
        if (!object) throw new TypeError(`Missing binding for scene control ${id}.`);
        if (id === 'camera') continue;
        for (const [property, fallback] of Object.entries(defaults)) {
          if (models?.isAnimated(object, property))
            throw new TypeError(`Scene control ${id}.${property} conflicts with embedded animation.`);
          writers.push(
            writer(control, property, fallback, function (value) {
              if (property === 'color') this.color.setRGB(...value);
              else if (Array.isArray(value)) this[property].fromArray(value);
              else this[property] = value;
            }),
          );
        }
      }
      if (!cameraControl) return;
      if (Object.hasOwn(cameraControl.defaults, 'path')) {
        const fallback = cameraControl.defaults.path;
        const keys = keyframes.camera?.path ?? [];
        const point = new THREE.Vector3();
        writers.push((time) => {
          const value = samplePath(fallback, keys, time);
          point.fromArray(value.position);
          camera.position.copy(camera.parent ? camera.parent.worldToLocal(point) : point);
          camera.up.set(0, 1, 0);
          camera.lookAt(...value.lookAt);
          camera.rotateZ((value.rollDegrees * Math.PI) / 180);
          camera.fov = value.fov;
          camera.focus = value.focusDistance;
          camera.updateProjectionMatrix();
        });
        return;
      }
      const { position, lookAt, fov } = cameraControl.defaults;
      if (position) {
        const point = new THREE.Vector3();
        writers.push(
          writer(cameraControl, 'position', position, (value) => {
            point.fromArray(value);
            camera.position.copy(camera.parent ? camera.parent.worldToLocal(point) : point);
          }),
        );
      }
      if (lookAt) {
        const world = new THREE.Vector3();
        writers.push(
          writer(cameraControl, 'lookAt', lookAt, (value, drawing) => {
            camera.getWorldPosition(world);
            if (value[0] !== world.x || value[1] !== world.y || value[2] !== world.z) camera.lookAt(...value);
            else if (drawing) throw new TypeError('Camera position and lookAt must define a nonzero direction.');
            else camera.quaternion.identity();
          }),
        );
      }
      if (fov !== undefined) {
        writers.push(
          writer(cameraControl, 'fov', fov, (value) => {
            camera.fov = value;
            camera.updateProjectionMatrix();
          }),
        );
      }
    },
    restore() {
      for (const write of writers) write(-1);
    },
    apply(time) {
      for (const write of writers) write(time);
    },
  };
}
