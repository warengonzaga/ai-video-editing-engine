// Serialized beside the capture adapter. Each occurrence owns its parser, GPU objects and mixer.
export function createBrowserModels(THREE, encodedModels, bindings, animations) {
  const models = new Map();
  const seekers = [];
  const animatedProperties = new WeakMap();
  const disposers = [];
  let disposed = false;

  async function load(name, { index, assetId }) {
    const resources = new Set();
    const bitmaps = new Set();
    const urls = new Set();
    const observed = new WeakSet();
    let textureError;
    const animation = animations.find(({ target }) => target === name);

    function retain(resource) {
      if (resource && !resources.has(resource)) {
        resources.add(resource);
        if (disposed) resource.dispose();
      }
    }

    function retainMaterial(material) {
      retain(material);
      for (const value of Object.values(material)) if (value?.isTexture) retain(value);
    }

    function retainObject(root) {
      root.traverse(({ geometry, material, skeleton }) => {
        retain(geometry);
        retain(skeleton);
        for (const item of Array.isArray(material) ? material : material ? [material] : []) retainMaterial(item);
      });
    }

    disposers.push(() => {
      for (const resource of resources) resource.dispose();
      for (const image of bitmaps) image.close();
      for (const url of urls) URL.revokeObjectURL(url);
    });

    try {
      const manager = new THREE.LoadingManager();
      manager.setURLModifier((url) => {
        if (!urls.has(url)) throw new Error('GLB texture requests must use embedded blob data.');
        return url;
      });
      const loader = new window.AIVEE_GLTF.GLTFLoader(manager);
      loader.register((parser) => {
        const textureLoader = parser.textureLoader;
        const originalLoad = textureLoader.load.bind(textureLoader);
        textureLoader.load = (url, onLoad, onProgress, onError) => {
          if (!url.startsWith('blob:')) throw new Error('GLB texture requests must use embedded blob data.');
          urls.add(url);
          const completed = (image) => {
            if (image?.isTexture) retain(image);
            else if (typeof image?.close === 'function') {
              if (disposed) image.close();
              else bitmaps.add(image);
            }
            urls.delete(url);
            URL.revokeObjectURL(url);
            onLoad(image);
          };
          const failed = (error) => {
            textureError ??= error;
            urls.delete(url);
            URL.revokeObjectURL(url);
            onError(error);
          };
          try {
            return originalLoad(url, completed, onProgress, failed);
          } catch (error) {
            failed(error);
          }
        };
        const getDependency = parser.getDependency.bind(parser);
        parser.getDependency = (type, item) => {
          const dependency = getDependency(type, item);
          if (!observed.has(dependency)) {
            observed.add(dependency);
            dependency
              .then((value) => {
                if (value && (type === 'mesh' || type === 'node' || type === 'scene')) retainObject(value);
                else if (value && type === 'material') retainMaterial(value);
                else if (type === 'texture' || type === 'skin') retain(value);
              })
              .catch(() => {});
          }
          return dependency;
        };
        return {
          name: 'AIVEE_embedded_model',
          beforeRoot() {
            const { json } = parser;
            // r180 shares node objects between scenes, so loading more than one can reparent default-scene roots.
            json.scenes = [json.scenes[json.scene ?? 0]];
            json.scene = 0;
            json.animations = animation ? [json.animations[animation.index]] : [];
          },
        };
      });
      const bytes = Uint8Array.from(atob(encodedModels[index]), (character) => character.charCodeAt(0));
      const gltf = await loader.parseAsync(bytes.buffer, '');
      if (textureError) throw new Error('An embedded GLB texture failed to decode.', { cause: textureError });
      if (disposed) return;
      models.set(name, gltf.scene);

      if (!animation) return;
      const clip = gltf.animations[0];
      const mixer = new THREE.AnimationMixer(gltf.scene);
      const action = mixer.clipAction(clip);
      const basePose = clip.tracks.map((track) => {
        const binding = THREE.PropertyBinding.create(gltf.scene, track.name);
        const value = [];
        binding.getValue(value, 0);
        if (binding.node) {
          const properties = animatedProperties.get(binding.node) ?? new Set();
          properties.add(binding.parsedPath.propertyName);
          animatedProperties.set(binding.node, properties);
        }
        return () => binding.setValue(value, 0);
      });
      disposers.push(() => {
        action.stop();
        mixer.uncacheRoot(gltf.scene);
      });
      seekers.push((sourceTime) => {
        action.stop();
        for (const restore of basePose) restore();
        if (sourceTime < animation.startSeconds) return;
        const elapsed = animation.sourceOffsetSeconds + (sourceTime - animation.startSeconds) * animation.rate;
        const time = animation.loop === 'repeat' ? elapsed % clip.duration : Math.min(elapsed, clip.duration);
        mixer.timeScale = 1;
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
        action.setEffectiveTimeScale(1).setEffectiveWeight(1).play();
        mixer.setTime(time);
      });
    } catch (error) {
      throw new Error(`MODEL_LOAD_FAILED: model "${assetId}" (binding "${name}"): ${error.message ?? error}`, {
        cause: error,
      });
    }
  }
  return {
    ready: Promise.all(Object.entries(bindings).map(([name, binding]) => load(name, binding))),
    loadModel(name) {
      if (!models.has(name)) throw new Error(`MODEL_BINDING_UNKNOWN: "${name}" is not declared for this scene.`);
      return models.get(name);
    },
    isAnimated(object, property) {
      return animatedProperties.get(object)?.has(property) ?? false;
    },
    seek(sourceTime) {
      for (const seek of seekers) seek(sourceTime);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const dispose of disposers.reverse()) dispose();
      models.clear();
      seekers.length = 0;
    },
  };
}
