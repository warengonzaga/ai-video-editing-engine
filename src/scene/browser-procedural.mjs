/** Build occurrence-local, deterministic procedural helpers for native scene modules. */
export function createSceneProcedural(THREE, budget) {
  const limits = {
    surfaces: 16,
    particleFields: 8,
    particles: 2048,
    texels: 1_048_576,
  };
  const usage = budget ?? { surfaces: 0, particleFields: 0, particles: 0, texels: 0 };
  for (const key of Object.keys(limits)) usage[key] ??= 0;
  const textures = new Set();
  const surfaces = [];
  const fields = [];
  let sealed = false;
  let disposed = false;

  const fail = (code, message) => {
    throw new TypeError(`SCENE_PROCEDURAL_${code}: ${message}`);
  };
  const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
  const exact = (value, keys, label) => {
    if (!record(value)) fail('INVALID_OPTIONS', `${label} must be an object.`);
    for (const key of Object.keys(value))
      if (!keys.includes(key)) fail('UNKNOWN_FIELD', `${label}.${key} is not supported.`);
  };
  const finite = (value, min, max, label) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
      fail('INVALID_OPTIONS', `${label} must be finite and between ${min} and ${max}.`);
    return value;
  };
  const integer = (value, min, max, label) => {
    if (!Number.isInteger(value) || value < min || value > max)
      fail('INVALID_OPTIONS', `${label} must be an integer between ${min} and ${max}.`);
    return value;
  };
  const vector = (value, min, max, label, positive = false) => {
    if (!Array.isArray(value) || value.length !== 3)
      fail('INVALID_OPTIONS', `${label} must contain exactly three finite values.`);
    return value.map((component, index) => {
      if (
        typeof component !== 'number' ||
        !Number.isFinite(component) ||
        component < min ||
        component > max ||
        (positive && component <= 0)
      )
        fail(
          'INVALID_OPTIONS',
          `${label}[${index}] must be finite and ${positive ? 'positive' : 'within'} ${min}..${max}.`,
        );
      return component;
    });
  };
  const color = (value, label) => {
    if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value))
      fail('INVALID_OPTIONS', `${label} must be a six-digit #RRGGBB color.`);
    return value;
  };
  const reserve = (kind, amount, texels = 0) => {
    if (usage[kind] + 1 > limits[kind]) fail('BUDGET_EXCEEDED', `capture exceeds ${limits[kind]} ${kind}.`);
    if (kind === 'particleFields' && usage.particles + amount > limits.particles)
      fail('BUDGET_EXCEEDED', `capture exceeds ${limits.particles} particles.`);
    if (usage.texels + texels > limits.texels)
      fail('BUDGET_EXCEEDED', `capture exceeds ${limits.texels} generated surface texels.`);
    usage[kind]++;
    if (kind === 'particleFields') usage.particles += amount;
    usage.texels += texels;
  };
  const release = (kind, amount = 0, texels = 0) => {
    usage[kind]--;
    if (kind === 'particleFields') usage.particles -= amount;
    usage.texels -= texels;
  };
  const smooth = (a, b, value) => {
    const t = Math.max(0, Math.min(1, (value - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const mix = (seed, a, b, channel) => {
    let value =
      (seed ^ Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 1, 0x85ebca6b) ^ Math.imul(channel + 1, 0xc2b2ae35)) >>> 0;
    value ^= value >>> 16;
    value = Math.imul(value, 0x7feb352d);
    value ^= value >>> 15;
    value = Math.imul(value, 0x846ca68b);
    value ^= value >>> 16;
    return value >>> 0;
  };
  const random = (seed, a, b, channel) => mix(seed, a, b, channel) / 0x1_0000_0000;
  const noise = (seed, x, y, period, channel) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const sample = (px, py) =>
      random(seed, ((px % period) + period) % period, ((py % period) + period) % period, channel) * 2 - 1;
    const top = sample(ix, iy) * (1 - sx) + sample(ix + 1, iy) * sx;
    const bottom = sample(ix, iy + 1) * (1 - sx) + sample(ix + 1, iy + 1) * sx;
    return top * (1 - sy) + bottom * sy;
  };
  const linear = (byte) => {
    const value = byte / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const srgb = (value) => {
    const clamped = Math.max(0, Math.min(1, value));
    return Math.round(255 * (clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055));
  };
  const makeTexture = (data, resolution, scale, colorTexture) => {
    const texture = new THREE.DataTexture(data, resolution, resolution, THREE.RGBAFormat);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.colorSpace = colorTexture ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    texture.repeat.set(scale, scale);
    texture.needsUpdate = true;
    textures.add(texture);
    return texture;
  };

  function surface(options) {
    if (sealed || disposed) fail('SETUP_CLOSED', 'surface() is only available while createScene is setting up.');
    exact(
      options,
      ['seed', 'color', 'variation', 'roughness', 'roughnessVariation', 'scale', 'resolution'],
      'surface options',
    );
    const seed = integer(options.seed, 0, 0xffff_ffff, 'surface seed');
    const baseColor = color(options.color, 'surface color');
    const variation = finite(options.variation ?? 0.12, 0, 1, 'surface variation');
    const roughness = finite(options.roughness ?? 0.8, 0, 1, 'surface roughness');
    const roughnessVariation = finite(options.roughnessVariation ?? 0.12, 0, 1, 'surface roughnessVariation');
    const scale = integer(options.scale ?? 8, 1, 32, 'surface scale');
    const resolution = options.resolution ?? 128;
    if (![64, 128, 256].includes(resolution)) fail('INVALID_OPTIONS', 'surface resolution must be 64, 128, or 256.');
    const mapCount = Number(variation > 0) + Number(roughnessVariation > 0);
    const texelCost = resolution * resolution * mapCount;
    reserve('surfaces', 0, texelCost);
    let colorMap;
    let roughnessMap;
    let material;
    try {
      const base = [1, 3, 5].map((index) => linear(Number.parseInt(baseColor.slice(index, index + 2), 16)));
      const length = resolution * resolution * 4;
      if (variation > 0) {
        const bytes = new Uint8Array(length);
        for (let y = 0; y < resolution; y++)
          for (let x = 0; x < resolution; x++) {
            const index = (y * resolution + x) * 4;
            const coordinateX = ((x + 0.5) / resolution) * scale;
            const coordinateY = ((y + 0.5) / resolution) * scale;
            const grain =
              (noise(seed, coordinateX, coordinateY, scale, 0) +
                0.35 * noise(seed, coordinateX * 2, coordinateY * 2, scale * 2, 1)) /
              1.35;
            for (let channel = 0; channel < 3; channel++)
              bytes[index + channel] = srgb(base[channel] * (1 + grain * variation * 0.35));
            bytes[index + 3] = 255;
          }
        colorMap = makeTexture(bytes, resolution, scale, true);
      }
      if (roughnessVariation > 0) {
        const bytes = new Uint8Array(length);
        for (let y = 0; y < resolution; y++)
          for (let x = 0; x < resolution; x++) {
            const index = (y * resolution + x) * 4;
            const coordinateX = ((x + 0.5) / resolution) * scale;
            const coordinateY = ((y + 0.5) / resolution) * scale;
            const grain = noise(seed, coordinateX, coordinateY, scale, 2);
            bytes[index] = 255;
            bytes[index + 1] = Math.round(
              Math.max(0, Math.min(1, roughness + grain * roughnessVariation * 0.35)) * 255,
            );
            bytes[index + 2] = 255;
            bytes[index + 3] = 255;
          }
        roughnessMap = makeTexture(bytes, resolution, scale, false);
      }
      const materialOptions = {
        color: colorMap ? 0xffffff : baseColor,
        roughness: roughnessMap ? 1 : roughness,
      };
      if (colorMap) materialOptions.map = colorMap;
      if (roughnessMap) materialOptions.roughnessMap = roughnessMap;
      material = new THREE.MeshStandardMaterial(materialOptions);
      surfaces.push({ material, texels: texelCost });
      return material;
    } catch (error) {
      for (const texture of [colorMap, roughnessMap]) {
        if (texture) {
          textures.delete(texture);
          texture.dispose();
        }
      }
      if (material) {
        material.dispose();
      }
      release('surfaces', 0, texelCost);
      throw error;
    }
  }

  function particles(options) {
    if (sealed || disposed) fail('SETUP_CLOSED', 'particles() is only available while createScene is setting up.');
    exact(
      options,
      ['preset', 'seed', 'count', 'bounds', 'lifetimeSeconds', 'velocity', 'radius', 'color', 'opacity'],
      'particle options',
    );
    if (!['dust', 'snow'].includes(options.preset)) fail('INVALID_OPTIONS', 'particle preset must be dust or snow.');
    const seed = integer(options.seed, 0, 0xffff_ffff, 'particle seed');
    const count = integer(options.count, 0, 512, 'particle count');
    const bounds = vector(options.bounds, 0, 100, 'particle bounds', true);
    const lifetime = finite(options.lifetimeSeconds, 0.1, 120, 'particle lifetimeSeconds');
    const velocity =
      options.velocity === undefined
        ? options.preset === 'snow'
          ? [0, -0.25, 0]
          : [0.12, 0.08, 0]
        : vector(options.velocity, -10, 10, 'particle velocity');
    const radius = finite(options.radius, 0.001, 0.25, 'particle radius');
    const tint = color(options.color, 'particle color');
    const opacity = finite(options.opacity, 0, 1, 'particle opacity');
    reserve('particleFields', count);
    let geometry;
    let material;
    let mesh;
    try {
      geometry = new THREE.SphereGeometry(1, 6, 4);
      material = new THREE.MeshBasicMaterial({
        color: tint,
        transparent: true,
        opacity,
        depthTest: true,
        depthWrite: false,
      });
      mesh = new THREE.InstancedMesh(geometry, material, count);
      mesh.frustumCulled = false;
      const matrix = new THREE.Matrix4();
      const position = new THREE.Vector3();
      const phases = Array.from({ length: count }, (_, index) => ({
        phase: random(seed, index, 0, 0),
        radius: 0.72 + random(seed, index, 0, 1) * 0.56,
        driftX: random(seed, index, 0, 2) * Math.PI * 2,
        driftY: random(seed, index, 0, 3) * Math.PI * 2,
        driftZ: random(seed, index, 0, 4) * Math.PI * 2,
      }));
      fields.push({
        mesh,
        geometry,
        material,
        count,
        seed,
        phases,
        bounds,
        lifetime,
        velocity,
        radius,
        disposed: false,
        update(time) {
          for (let index = 0; index < count; index++) {
            const particle = phases[index];
            const cyclePosition = time / lifetime + particle.phase;
            const cycle = Math.floor(cyclePosition);
            const age = cyclePosition - cycle;
            const elapsed = age * lifetime;
            position.set(
              (random(seed, index, cycle, 10) - 0.5) * bounds[0] +
                velocity[0] * elapsed +
                Math.sin(age * Math.PI * 2 + particle.driftX) * bounds[0] * 0.04,
              (random(seed, index, cycle, 11) - 0.5) * bounds[1] +
                velocity[1] * elapsed +
                Math.sin(age * Math.PI * 2 + particle.driftY) * bounds[1] * 0.04,
              (random(seed, index, cycle, 12) - 0.5) * bounds[2] +
                velocity[2] * elapsed +
                Math.sin(age * Math.PI * 2 + particle.driftZ) * bounds[2] * 0.04,
            );
            const margin = Math.min(
              bounds[0] / 2 - Math.abs(position.x),
              bounds[1] / 2 - Math.abs(position.y),
              bounds[2] / 2 - Math.abs(position.z),
            );
            const ageFade = smooth(0, 0.08, age) * (1 - smooth(0.92, 1, age));
            const boundaryFade = smooth(0, radius * 2, margin);
            const size = margin < 0 ? 0 : radius * particle.radius * ageFade * boundaryFade;
            matrix.makeScale(size, size, size);
            matrix.setPosition(position);
            mesh.setMatrixAt(index, matrix);
          }
          mesh.instanceMatrix.needsUpdate = true;
        },
      });
      return mesh;
    } catch (error) {
      mesh?.parent?.remove(mesh);
      geometry?.dispose();
      material?.dispose();
      release('particleFields', count);
      throw error;
    }
  }

  return {
    api: Object.freeze({ surface, particles }),
    finishSetup() {
      sealed = true;
    },
    seek(sourceTimeSeconds) {
      if (disposed) return;
      if (typeof sourceTimeSeconds !== 'number' || !Number.isFinite(sourceTimeSeconds))
        fail('INVALID_TIME', 'source time must be finite.');
      for (const field of fields) field.update(sourceTimeSeconds);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const field of fields.splice(0)) {
        if (field.disposed) continue;
        field.disposed = true;
        field.mesh.parent?.remove(field.mesh);
        field.geometry.dispose();
        field.material.dispose();
        release('particleFields', field.count);
      }
      for (const surface of surfaces.splice(0)) {
        surface.material.dispose();
        release('surfaces', 0, surface.texels);
      }
      for (const texture of textures) texture.dispose();
      textures.clear();
    },
  };
}
