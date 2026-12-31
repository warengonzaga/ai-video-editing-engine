// This function is serialized into the browser capture document; keep it self-contained.
export function createScenePost(
  THREE,
  renderer,
  width,
  height,
  settings,
  logicalWidth = width,
  logicalHeight = height,
) {
  if (width * height > 16_000_000)
    throw new Error('SCENE_POST_TARGET_LIMIT: the post target exceeds 16 million pixels.');
  const gl = renderer.getContext();
  const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  if (width > maxTextureSize || height > maxTextureSize)
    throw new Error(`SCENE_POST_UNSUPPORTED: ${width}x${height} exceeds WebGL2 MAX_TEXTURE_SIZE ${maxTextureSize}.`);
  const target = new THREE.WebGLRenderTarget(width, height, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
  });
  let material;
  let geometry;
  try {
    target.texture.generateMipmaps = false;
    target.texture.colorSpace = THREE.LinearSRGBColorSpace;
    target.depthTexture = new THREE.DepthTexture(width, height, THREE.UnsignedIntType);
    target.depthTexture.format = THREE.DepthFormat;
    target.depthTexture.minFilter = THREE.NearestFilter;
    target.depthTexture.magFilter = THREE.NearestFilter;
    target.depthTexture.generateMipmaps = false;
    target.samples = 0;

    const uniforms = {
      colorMap: { value: target.texture },
      depthMap: { value: target.depthTexture },
      resolution: { value: new THREE.Vector2(logicalWidth, logicalHeight) },
      nearPlane: { value: 0.1 },
      farPlane: { value: 1000 },
      focusDistance: { value: 4 },
      aperture: { value: settings.depthOfField?.aperture ?? 0 },
      dofRadius: { value: settings.depthOfField?.maxRadiusPx ?? 0 },
      contactIntensity: { value: settings.contactShading?.intensity ?? 0 },
      contactRadius: { value: settings.contactShading?.radiusPx ?? 1 },
      contactDistance: { value: settings.contactShading?.maxDistance ?? 0.1 },
      bloomThreshold: { value: settings.bloom?.threshold ?? 1 },
      bloomIntensity: { value: settings.bloom?.intensity ?? 0 },
      bloomRadius: { value: settings.bloom?.radiusPx ?? 1 },
      shaftSource: { value: new THREE.Vector2(-2, -2) },
      shaftDepth: { value: 0 },
      shaftColor: { value: new THREE.Color(settings.shafts?.color ?? '#ffffff') },
      shaftIntensity: { value: settings.shafts?.intensity ?? 0 },
      shaftLength: { value: settings.shafts?.length ?? 0 },
    };
    material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
      fragmentShader: `
      uniform sampler2D colorMap;
      uniform sampler2D depthMap;
      uniform vec2 resolution;
      uniform float nearPlane;
      uniform float farPlane;
      uniform float focusDistance;
      uniform float aperture;
      uniform float dofRadius;
      uniform float contactIntensity;
      uniform float contactRadius;
      uniform float contactDistance;
      uniform float bloomThreshold;
      uniform float bloomIntensity;
      uniform float bloomRadius;
      uniform vec2 shaftSource;
      uniform float shaftDepth;
      uniform vec3 shaftColor;
      uniform float shaftIntensity;
      uniform float shaftLength;
      varying vec2 vUv;
      float linearDepth(float d) {
        float z = d * 2.0 - 1.0;
        return (2.0 * nearPlane * farPlane) / max(farPlane + nearPlane - z * (farPlane - nearPlane), 0.00001);
      }
      float postLuminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
      vec4 guardedSample(vec2 uv, float centerDepth) {
        vec2 boundedUv = clamp(uv, vec2(0.0), vec2(1.0));
        float sampleDepth = linearDepth(texture2D(depthMap, boundedUv).x);
        if (abs(sampleDepth - centerDepth) > max(0.03, centerDepth * 0.035)) return texture2D(colorMap, vUv);
        return texture2D(colorMap, boundedUv);
      }
      void main() {
        vec4 center = texture2D(colorMap, vUv);
        float rawDepth = texture2D(depthMap, vUv).x;
        float centerDepth = linearDepth(rawDepth);
        vec3 color = center.rgb;

        float blurPx = clamp(abs(centerDepth - focusDistance) / max(focusDistance, 0.001) * aperture * dofRadius, 0.0, dofRadius);
        if (blurPx > 0.01 && center.a > 0.001) {
          vec3 sum = color;
          float weight = 1.0;
          for (int i = 0; i < 12; i++) {
            float angle = float(i) * 2.39996323;
            float radius = sqrt((float(i) + 0.5) / 12.0) * blurPx;
            vec2 offset = vec2(cos(angle), sin(angle)) * radius / resolution;
            vec4 sampleColor = guardedSample(vUv + offset, centerDepth);
            if (sampleColor.a > 0.001) { sum += sampleColor.rgb; weight += 1.0; }
          }
          color = sum / weight;
        }

        if (contactIntensity > 0.0 && center.a > 0.001 && rawDepth < 0.99999) {
          float occlusion = 0.0;
          for (int i = 0; i < 8; i++) {
            float angle = float(i) * 0.78539816;
            vec2 offset = vec2(cos(angle), sin(angle)) * contactRadius / resolution;
            vec2 uv = clamp(vUv + offset, vec2(0.0), vec2(1.0));
            float neighborRaw = texture2D(depthMap, uv).x;
            if (neighborRaw >= 0.99999) continue;
            float neighborDepth = linearDepth(neighborRaw);
            float delta = centerDepth - neighborDepth;
            if (delta > 0.008 && delta < contactDistance) occlusion += 1.0 - delta / contactDistance;
          }
          color *= 1.0 - contactIntensity * occlusion / 8.0;
        }

        if (bloomIntensity > 0.0 && center.a > 0.001) {
          vec3 glow = vec3(0.0);
          float weight = 0.0;
          for (int i = 0; i < 8; i++) {
            float angle = float(i) * 0.78539816;
            vec2 offset = vec2(cos(angle), sin(angle)) * bloomRadius / resolution;
            vec4 sampleColor = guardedSample(vUv + offset, centerDepth);
            if (sampleColor.a > 0.001) {
              float excess = max(postLuminance(sampleColor.rgb) - bloomThreshold, 0.0);
              glow += sampleColor.rgb * excess;
              weight += 1.0;
            }
          }
          color += bloomIntensity * glow / max(weight, 1.0);
        }

        if (shaftIntensity > 0.0 && shaftLength > 0.0 && center.a > 0.001 && shaftSource.x >= 0.0 && shaftSource.x <= 1.0 && shaftSource.y >= 0.0 && shaftSource.y <= 1.0) {
          vec2 ray = (shaftSource - vUv) * shaftLength;
          float visibility = 1.0;
          for (int i = 1; i <= 8; i++) {
            float t = float(i) / 8.0;
            vec2 uv = clamp(vUv + ray * t, vec2(0.0), vec2(1.0));
            float sampleDepth = linearDepth(texture2D(depthMap, uv).x);
            float expectedDepth = mix(centerDepth, shaftDepth, t);
            if (sampleDepth + max(0.02, expectedDepth * 0.01) < expectedDepth) {
              visibility = 0.0;
              break;
            }
          }
          float radialFalloff = exp(-distance(vUv, shaftSource) * 8.0);
          color += shaftColor * shaftIntensity * visibility * radialFalloff * center.a;
        }
        gl_FragColor = vec4(color, center.a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      blending: THREE.NoBlending,
      toneMapped: true,
    });
    geometry = new THREE.PlaneGeometry(2, 2);
    const quad = new THREE.Mesh(geometry, material);
    const postScene = new THREE.Scene();
    postScene.add(quad);
    const postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    renderer.compile(postScene, postCamera);
    let disposed = false;

    return {
      render(scene, camera) {
        if (disposed) throw new Error('SCENE_POST_DISPOSED: post-processing target is no longer available.');
        const previousTarget = renderer.getRenderTarget();
        const previousToneMapping = renderer.toneMapping;
        try {
          uniforms.nearPlane.value = camera.near;
          uniforms.farPlane.value = camera.far;
          uniforms.focusDistance.value =
            settings.depthOfField?.focusDistance === 'camera'
              ? camera.focus
              : (settings.depthOfField?.focusDistance ?? camera.focus);
          if (settings.shafts) {
            camera.updateMatrixWorld(true);
            const worldSource = new THREE.Vector3(...settings.shafts.sourceWorld);
            const source = worldSource.clone().project(camera);
            if (source.z >= -1 && source.z <= 1) {
              uniforms.shaftSource.value.set((source.x + 1) * 0.5, (source.y + 1) * 0.5);
              uniforms.shaftDepth.value = Math.max(camera.near, -camera.worldToLocal(worldSource).z);
            } else uniforms.shaftSource.value.set(-2, -2);
          }
          renderer.toneMapping = THREE.NoToneMapping;
          renderer.setRenderTarget(target);
          const framebufferStatus = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
          if (framebufferStatus !== gl.FRAMEBUFFER_COMPLETE)
            throw new Error(`SCENE_POST_FRAMEBUFFER_INCOMPLETE: WebGL status 0x${framebufferStatus.toString(16)}.`);
          renderer.clear(true, true, true);
          renderer.render(scene, camera);
          renderer.setRenderTarget(previousTarget);
          renderer.toneMapping = previousToneMapping;
          renderer.render(postScene, postCamera);
        } finally {
          renderer.toneMapping = previousToneMapping;
          renderer.setRenderTarget(previousTarget);
        }
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        postScene.remove(quad);
        geometry.dispose();
        material.dispose();
        target.dispose();
      },
    };
  } catch (cause) {
    geometry?.dispose();
    material?.dispose();
    target.dispose();
    const message = cause?.message ?? String(cause);
    if (message.startsWith('SCENE_POST_')) throw cause;
    throw new Error(`SCENE_POST_SETUP_FAILED: ${message}`, { cause });
  }
}
