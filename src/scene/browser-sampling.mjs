// Serialized into each native capture document; keep browser globals and imports out.
export function createSceneSampling(THREE, renderer, width, height, settings, sampleCount) {
  const gl = renderer.getContext();
  const scale = settings.spatialScale;
  const sampleWidth = width * scale;
  const sampleHeight = height * scale;
  const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  if (sampleWidth > maxTextureSize || sampleHeight > maxTextureSize)
    throw new Error(
      `SCENE_SAMPLING_UNSUPPORTED: ${sampleWidth}x${sampleHeight} exceeds WebGL2 MAX_TEXTURE_SIZE ${maxTextureSize}.`,
    );
  const targets = [];
  let geometry;
  let material;
  let disposed = false;
  const previousTarget = renderer.getRenderTarget();
  try {
    for (let index = 0; index < sampleCount; index++) {
      const target = new THREE.WebGLRenderTarget(sampleWidth, sampleHeight, {
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
        stencilBuffer: false,
      });
      targets.push(target);
      target.texture.colorSpace = THREE.LinearSRGBColorSpace;
      target.texture.generateMipmaps = false;
      target.samples = 0;
      renderer.setRenderTarget(target);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE)
        throw new Error(`SCENE_SAMPLING_FRAMEBUFFER_INCOMPLETE: WebGL status 0x${status.toString(16)}.`);
    }
    renderer.setRenderTarget(previousTarget);
    const uniforms = Object.fromEntries(targets.map((target, index) => [`sample${index}`, { value: target.texture }]));
    const average = targets.map((_, index) => `  total += samplePixel(sample${index}, uv);`).join('\n');
    uniforms.sourceResolution = { value: new THREE.Vector2(sampleWidth, sampleHeight) };
    const sampleFunctions = targets.map((_, index) => `uniform sampler2D sample${index};`).join('\n');
    material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: `
        ${sampleFunctions}
        uniform vec2 sourceResolution;
        varying vec2 vUv;
        vec4 samplePixel(sampler2D image, vec2 uv) {
          vec4 value = texture2D(image, clamp(uv, vec2(0.0), vec2(1.0)));
          return vec4(value.rgb * value.a, value.a);
        }
        void main() {
          vec4 total = vec4(0.0);
          for (int y = 0; y < ${scale}; y++) for (int x = 0; x < ${scale}; x++) {
            vec2 offset = ${scale === 2 ? '(vec2(float(x), float(y)) - vec2(0.5)) / sourceResolution' : 'vec2(0.0)'};
            vec2 uv = vUv + offset;
${average}
          }
          total /= float(${sampleCount * scale * scale});
          vec3 rgb = total.a > 0.00001 ? total.rgb / total.a : vec3(0.0);
          gl_FragColor = vec4(rgb, total.a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      depthTest: false,
      depthWrite: false,
      transparent: false,
      blending: THREE.NoBlending,
      toneMapped: true,
    });
    geometry = new THREE.PlaneGeometry(2, 2);
    const quad = new THREE.Mesh(geometry, material);
    const resolveScene = new THREE.Scene();
    resolveScene.add(quad);
    const resolveCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    renderer.compile(resolveScene, resolveCamera);
    return {
      width: sampleWidth,
      height: sampleHeight,
      async render(times, draw) {
        if (disposed) throw new Error('SCENE_SAMPLING_DISPOSED: sampling targets are no longer available.');
        const previousTarget = renderer.getRenderTarget();
        const previousToneMapping = renderer.toneMapping;
        const previousOutputColorSpace = renderer.outputColorSpace;
        try {
          renderer.toneMapping = THREE.NoToneMapping;
          renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
          for (let index = 0; index < times.length; index++) {
            renderer.setRenderTarget(targets[index]);
            renderer.clear(true, true, true);
            if ((await draw(index, times[index])) === false) return;
          }
          for (let index = 0; index < targets.length; index++)
            uniforms[`sample${index}`].value = targets[Math.min(index, times.length - 1)].texture;
          renderer.setRenderTarget(null);
          renderer.toneMapping = previousToneMapping;
          renderer.outputColorSpace = previousOutputColorSpace;
          renderer.render(resolveScene, resolveCamera);
        } finally {
          renderer.toneMapping = previousToneMapping;
          renderer.outputColorSpace = previousOutputColorSpace;
          renderer.setRenderTarget(previousTarget);
        }
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        resolveScene.remove(quad);
        geometry.dispose();
        material.dispose();
        for (const target of targets) target.dispose();
      },
    };
  } catch (cause) {
    renderer.setRenderTarget(previousTarget);
    geometry?.dispose();
    material?.dispose();
    for (const target of targets) target.dispose();
    const message = cause?.message ?? String(cause);
    if (message.startsWith('SCENE_SAMPLING_')) throw cause;
    throw new Error(`SCENE_SAMPLING_SETUP_FAILED: ${message}`, { cause });
  }
}
