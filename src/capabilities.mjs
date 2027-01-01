import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  listFfmpegDecoders,
  listFfmpegDemuxers,
  listFfmpegEncoders,
  listFfmpegFilters,
} from './media/ffmpeg-capabilities.mjs';
import { CANVAS_PRESETS } from './project/presets.mjs';
import {
  CANVAS_LAYOUT_LIMITS,
  CANVAS_LAYOUT_PREFLIGHT_RULES,
  CANVAS_LAYOUT_STATIC_RULES,
} from './qa/canvas-layout-limits.mjs';
import { SAFE_ZONE_PRESETS } from './qa/frame-rect.mjs';
import { FRAME_PROOF_BROWSER_ENV, FRAME_PROOF_LIMITS } from './render/frame-proof-limits.mjs';

const require = createRequire(import.meta.url);
const VIDEO_ENCODERS = Object.freeze({
  h264: 'libx264',
  h265: 'libx265',
  vp9: 'libvpx-vp9',
  prores: 'prores_ks',
});

export function getEngineCapabilities(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new TypeError('Capability options must be an object.');
  for (const key of Object.keys(options))
    if (!['ffmpeg', 'ffprobe', 'otioPython'].includes(key))
      throw new TypeError(`Unsupported capability option: ${key}.`);
  const ffmpegCommand = options.ffmpeg ?? 'ffmpeg';
  const ffprobeCommand = options.ffprobe ?? 'ffprobe';
  const otioPythonCommand = options.otioPython ?? process.env.AIVE_OTIO_PYTHON ?? process.env.PYTHON ?? 'python';
  if (typeof ffmpegCommand !== 'string' || !ffmpegCommand.trim())
    throw new TypeError('ffmpeg must be a non-empty command path.');
  if (typeof ffprobeCommand !== 'string' || !ffprobeCommand.trim())
    throw new TypeError('ffprobe must be a non-empty command path.');
  if (typeof otioPythonCommand !== 'string' || !otioPythonCommand.trim())
    throw new TypeError('otioPython must be a non-empty command path.');

  const nodeVersion = process.versions.node;
  const nodeMajor = Number(nodeVersion.split('.')[0]);
  const ffmpeg = inspectCommand(ffmpegCommand);
  const ffprobe = inspectCommand(ffprobeCommand);
  const openTimelineIO = inspectPythonModule(otioPythonCommand, 'opentimelineio');
  let encoders = new Set();
  let decoders = new Set();
  let demuxers = new Set();
  let filters = new Set();
  let ffmpegInspectionError;
  let inputInspectionError;
  if (ffmpeg.available) {
    try {
      encoders = listFfmpegEncoders(ffmpegCommand);
      filters = listFfmpegFilters(ffmpegCommand);
    } catch (error) {
      ffmpegInspectionError = error.message;
    }
    try {
      decoders = listFfmpegDecoders(ffmpegCommand);
      demuxers = listFfmpegDemuxers(ffmpegCommand);
    } catch (error) {
      inputInspectionError = error.message;
    }
  }

  const hyperframes = packageAvailable('hyperframes');
  const gsap = packageAvailable('gsap');
  const renderRuntimeAvailable = nodeMajor >= 22 && ffmpeg.available && ffprobe.available && hyperframes && gsap;
  const supportsFilter = (name) => filters.has(name);
  const supportsEncoder = (name) => encoders.has(name);
  const proofBrowser = frameProofBrowserConfigured();
  const frameProofAvailable = renderRuntimeAvailable && proofBrowser && supportsFilter('format');
  const colorProfiles = {
    rec709: { available: supportsFilter('colorspace'), formats: ['mp4', 'mov', 'webm'] },
    'rec2020-sdr': { available: supportsFilter('colorspace'), formats: ['mp4', 'mov', 'webm'] },
    hdr10: { available: supportsFilter('zscale') && supportsEncoder('libx265'), formats: ['mp4', 'mov'] },
  };
  const codecsByFormat = {
    mp4: { h264: supportsEncoder('libx264'), h265: supportsEncoder('libx265') },
    mov: { h264: supportsEncoder('libx264'), h265: supportsEncoder('libx265'), prores: supportsEncoder('prores_ks') },
    webm: { vp9: supportsEncoder('libvpx-vp9') },
  };
  const outputColorProfiles = (format) =>
    Object.fromEntries(
      Object.entries(colorProfiles)
        .filter(([, profile]) => profile.formats.includes(format))
        .map(([id, profile]) => {
          const compatibleEncoderAvailable =
            id === 'hdr10'
              ? codecsByFormat[format]?.h265 === true
              : Object.values(codecsByFormat[format] ?? {}).some(Boolean);
          return [id, profile.available && compatibleEncoderAvailable];
        }),
    );
  const inputContainers = {
    mp4: ['mp4'],
    mov: ['mov'],
    avi: ['avi'],
    matroska: ['matroska'],
    webm: ['webm'],
    mpegts: ['mpegts'],
    mpeg: ['mpeg'],
    mp3: ['mp3'],
    ogg: ['ogg'],
    wav: ['wav'],
    image2: ['image2'],
  };
  return {
    schemaVersion: 1,
    node: { version: nodeVersion, supported: nodeMajor >= 22 },
    tools: {
      ffmpeg: { ...ffmpeg, ...(ffmpegInspectionError ? { inspectionError: ffmpegInspectionError } : {}) },
      ffprobe,
      openTimelineIO: {
        available: openTimelineIO.available,
        optional: true,
        ...(openTimelineIO.version ? { version: openTimelineIO.version } : {}),
        ...(openTimelineIO.reason ? { reason: openTimelineIO.reason } : {}),
      },
      hyperframes: { available: hyperframes },
      gsap: { available: gsap },
      browserRuntime: { available: null, checked: false, checkCommand: 'aivee doctor' },
    },
    media: {
      timelineCues: {
        available: true,
        schemaVersion: 1,
        commands: ['timeline resolve-cues', 'timeline plan-cues'],
        sources: ['marker', 'caption-word-timings', 'registered-audio-transcript', 'audio-source-time'],
        limits: {
          shots: 64,
          cues: 128,
          bindings: 256,
          phraseTokens: 32,
          transcriptWords: 10000,
          timingDocumentBytes: 2097152,
        },
        timing:
          'absolute project seconds with a ceiling to the first visible frame; audio words map from source time using sourceIn and constant playbackRate',
        output: 'read-only resolution or review-required ordinary set-scene-keyframes operations',
        limitations: [
          'no automatic transcription, alignment, synthesis, fuzzy matching, or language-specific semantic matching',
          'supplied word timestamps do not verify that words match the audio',
          'audio stream offsets, reverse playback, and speed ramps are unsupported',
          'visual Frame Proof removes audio; audible alignment must be checked in a mixed preview',
        ],
      },
      sceneRig: {
        available: true,
        schemaVersion: 1,
        maximumBytes: 65536,
        maximumJoints: 64,
        maximumLandmarks: 32,
        maximumMaterialSlots: 16,
        maximumAppearances: 16,
        maximumExpressions: 16,
        appearance: 'material values only; selected per scene occurrence',
        attachments: 'distinct authored Three.js Object3D instances on fixed pivots',
        controls: 'existing object quaternion controls; non-root offsets and unit scales are fixed',
        limitations: ['no skinned GLB retargeting', 'no general inverse kinematics'],
      },
      scenePost: {
        available: true,
        schemaVersion: 1,
        operation: 'set-scene-post',
        features: ['depth-of-field', 'contact-shading', 'depth-aware-bloom', 'screen-space-light-shafts'],
        limits: {
          depthOfField: {
            focusDistance: 'camera or positive finite world distance',
            aperture: [0, 1],
            maxRadiusPx: [0, 12],
          },
          contactShading: { intensity: [0, 0.6], radiusPx: [1, 12], maxDistance: '(0, 10]' },
          bloom: { threshold: [0, 1], intensity: [0, 0.5], radiusPx: [1, 12] },
          shafts: { intensity: [0, 0.3], length: [0, 1], color: '#RRGGBB' },
        },
        maxTargetPixels: 16000000,
        target: 'one reusable RGBA8 color/depth target and one deterministic fullscreen shader pass',
        requirements: ['WebGL2', 'sampleable depth texture'],
        limitations: [
          'depth effects are most reliable on opaque depth-writing geometry and authored cutouts',
          'transparent glass, custom depth shaders and intersecting translucent layers have limited depth coverage',
          'screen-space contact shading and shafts are approximations, not physical lighting',
          'RGBA8 target limits highlight precision and effect range',
        ],
      },
      sceneSampling: {
        available: true,
        schemaVersion: 1,
        operation: 'set-scene-sampling',
        settings: {
          temporalSamples: [1, 3, 5],
          shutterDegrees: [0, 360],
          spatialScale: [1, 2],
          maxCuts: 64,
          maxCombinedSamples: 12,
          maxAttachmentBytes: 268435456,
        },
        timing: 'absolute project frame and rational project rate; source-time cuts are right-continuous',
        eligible: 'authored renderAt must be deterministic for independent fractional source-time evaluation',
        limitations: [
          'motion blur is limited to the selected native scene occurrence, not the full composition',
          'stateful simulation, temporal feedback, wall-clock animation, and undeclared internal cuts are unsupported',
          'exposure narrows at occurrence and declared shot boundaries',
        ],
      },
      sceneProcedural: {
        available: true,
        api: 'procedural.surface() and procedural.particles() during createScene setup',
        seed: 'unsigned 32-bit integer; zero is valid; independent indexed streams',
        surfaces: {
          maxPerCapture: 16,
          maxGeneratedTexels: 1_048_576,
          resolutions: [64, 128, 256],
          maxScale: 32,
          maps: ['sRGB color variation', 'linear roughness variation'],
        },
        particles: {
          presets: ['dust', 'snow'],
          maxFieldsPerCapture: 8,
          maxPerField: 512,
          maxPerCapture: 2048,
          lifetimeSeconds: [0.1, 120],
          boundsWorldUnits: [0.001, 100],
          velocityWorldUnitsPerSecond: [-10, 10],
          radiusWorldUnits: [0.001, 0.25],
        },
        timing: 'absolute scene source time; repeated and reverse seeks are deterministic',
        ownership: 'returned materials and particle meshes are engine-owned and disposed with the scene occurrence',
        limitations: [
          'generic seeded surface detail, not physically accurate material synthesis',
          'no fluid, collision, volumetric, or weather simulation',
        ],
      },
      sceneMotionPlanning: {
        available: true,
        operation: 'timeline plan-motion',
        output: 'revision-bound plan of ordinary set-scene-keyframes operations; explicit review and apply required',
        actions: ['idle', 'walk', 'run', 'turn', 'reach', 'hold', 'pose', 'gesture'],
        maximumActions: 32,
        maximumProjectFrames: 300,
        rigRequirements: 'two fixed positive-X leg chains under a position/quaternion root',
        limitations: [
          'no arbitrary terrain or balance physics',
          'reach and hold require fixed authored target poses',
          'no finger solver',
          'no arbitrary skeletal retargeting',
        ],
      },
      sceneCameraPath: {
        available: true,
        channel: 'scene3d.keyframes.camera.path',
        operation: 'set-scene-keyframes',
        maxKeys: 256,
        timing: 'absolute scene source seconds',
        interpolation: 'shot-local shape-preserving cubic Hermite; two-key segments are linear',
        cuts: 'explicit path key cut flag',
        focusDistance: 'native camera focus used by opt-in scene3d.post.depthOfField',
      },
      assetIngest: {
        available: ffmpeg.available && ffprobe.available,
        batchRegistration: true,
        batchSemantics: 'sequential-best-effort',
        progressCallbacks: {
          supported: true,
          asyncApiOnly: true,
          stages: [
            'asset-batch',
            'asset-batch-item',
            'asset-copy',
            'asset-probe',
            'asset-publish',
            'asset-relink-copy',
            'asset-relink-probe',
            'asset-relink-publish',
          ],
          eventFields: ['stage', 'phase'],
          optionalEventFields: [
            'percent',
            'completed',
            'total',
            'assetId',
            'batchIndex',
            'batchTotal',
            'registered',
            'failed',
            'message',
          ],
        },
      },
      assetVerification: {
        available: true,
        progressCallbacks: {
          supported: true,
          asyncApiOnly: true,
          stages: ['asset-verification'],
          eventFields: ['stage', 'phase'],
          optionalEventFields: ['percent', 'completed', 'total', 'assetId', 'variant'],
        },
      },
      input: {
        available: ffmpeg.available && ffprobe.available,
        inventoryChecked: ffmpeg.available && ffprobe.available && !inputInspectionError,
        ...(inputInspectionError ? { inspectionError: inputInspectionError } : {}),
        containers: Object.fromEntries(
          Object.entries(inputContainers).map(([name, aliases]) => [
            name,
            aliases.some((alias) => demuxers.has(alias)),
          ]),
        ),
        videoDecoders: Object.fromEntries(
          ['h264', 'hevc', 'av1', 'vp8', 'vp9', 'prores', 'mpeg2video', 'mpeg4'].map((name) => [
            name,
            decoders.has(name),
          ]),
        ),
        audioDecoders: Object.fromEntries(
          ['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le'].map((name) => [name, decoders.has(name)]),
        ),
      },
      proxyGeneration: {
        available: ffmpeg.available && ffprobe.available,
        profileVersion: 2,
        sourceUpscaling: false,
        keyframeIntervalSeconds: 1,
        forcedKeyframes: true,
        progressCallbacks: {
          supported: true,
          asyncApiOnly: true,
          stages: ['proxy-preflight', 'proxy-generation', 'proxy-validation', 'proxy-publish'],
          eventFields: ['stage', 'phase'],
          optionalEventFields: ['percent', 'completed', 'total', 'assetId', 'reason'],
        },
      },
      sceneDetection: {
        available: ffmpeg.available && ffprobe.available && filters.has('select') && filters.has('metadata'),
        analyzer: 'ffmpeg-scene-score',
        defaultThreshold: 0.35,
        thresholdRange: [0.05, 1],
        defaultMinimumSpacingSeconds: 0.5,
        reviewRequired: true,
        outputTypes: ['scene-cut'],
        cancellation: true,
      },
      sceneReviewPack: {
        available:
          ffmpeg.available &&
          ffprobe.available &&
          filters.has('select') &&
          filters.has('metadata') &&
          filters.has('scale') &&
          filters.has('pad') &&
          filters.has('tile'),
        thumbnailDefaultSize: 320,
        thumbnailSizeRange: [80, 1280],
        defaultContactSheetLimit: 60,
        contactSheetLimitRange: [1, 120],
        reviewRequired: true,
        cancellation: true,
        progressCallbacks: {
          supported: true,
          asyncApiOnly: true,
          stages: [
            'scene-source-fingerprint',
            'scene-analysis',
            'scene-thumbnails',
            'scene-contact-sheet',
            'scene-review-publish',
          ],
          eventFields: ['stage', 'phase'],
          optionalEventFields: ['completed', 'total', 'percent', 'message'],
        },
      },
      regionQuality: {
        layout: {
          available: gsap,
          command: 'qa layout',
          schemaVersion: 1,
          readOnly: true,
          scope: 'placement-geometry',
          staticAndClipLocalRules: [...CANVAS_LAYOUT_STATIC_RULES],
          projectFrameRules: [...CANVAS_LAYOUT_STATIC_RULES, ...CANVAS_LAYOUT_PREFLIGHT_RULES],
          projectFramesZeroBased: true,
          projectFrameOnlyRules: [...CANVAS_LAYOUT_PREFLIGHT_RULES],
          severities: ['error', 'warning'],
          expectedCutsRule: 'motion',
          intentionalOverlapRule: 'overlap',
          unsupportedProjectFrameSubjects: ['composition', 'scene3d'],
          ...CANVAS_LAYOUT_LIMITS,
        },
        flicker: {
          available: ffmpeg.available && ffprobe.available && filters.has('scale') && filters.has('format'),
          metrics: ['luminance', 'pixel'],
          defaultMaxAnalysisDimension: 160,
          defaultLuminanceSpike: 8,
          defaultToggleThreshold: 12,
        },
        safeZone: {
          available: true,
          presets: Object.keys(SAFE_ZONE_PRESETS),
          defaultPreset: 'title-safe',
        },
      },
      sfxMix: {
        available:
          ffmpeg.available &&
          ffprobe.available &&
          ['amix', 'adelay', 'afade', 'volume', 'aformat', 'apad'].every((name) => filters.has(name)),
        outputs: ['mp4', 'm4a', 'wav'],
        duckUnderSpeech: filters.has('sidechaincompress'),
        gainCap: filters.has('alimiter'),
      },
      sceneReviewPlacementPlanning: {
        available: true,
        requires: [
          'validated-timeline',
          'registered-video-asset-matching-scene-review-sha256',
          'scene-review-pack',
          'explicit-shot-selections',
        ],
        output: 'review-required-timeline-operations',
        appliesChanges: false,
        maximumPlacements: 500,
      },
      sceneReachPlanning: {
        available: true,
        command: 'timeline plan-reach',
        schemaVersion: 1,
        rig: 'constrained-two-link-plus-x-fixed-unit-parent',
        requires: [
          'validated-scene-occurrence',
          'two-distinct-declared-object-quaternion-controls',
          'explicit-authored-rig-agreement',
          'project-path-for-scene-revision',
        ],
        output: 'two-review-required-scene-keyframe-operations',
        appliesChanges: false,
        maximumSamples: 1000,
        hierarchyVerifiedFromDescriptor: false,
        rigDeclarationCrossCheck: true,
        runtimeParentAndScaleGuards: true,
        generalPhysics: false,
      },
      reviewPlanApplication: {
        available: true,
        explicitCommandRequired: true,
        staleTimelineRejected: true,
        undoable: true,
        maximumOperations: 2000,
      },
    },
    interchange: {
      openTimelineIO: {
        available: openTimelineIO.available,
        formats: ['.otio'],
        import: true,
        export: true,
        optionalDependency: 'Python OpenTimelineIO',
        installCommand: 'python -m pip install -r requirements-otio.txt',
        ...(openTimelineIO.version ? { pythonPackageVersion: openTimelineIO.version } : {}),
        ...(openTimelineIO.reason ? { reason: openTimelineIO.reason } : {}),
      },
    },
    render: {
      requirementsAvailable: renderRuntimeAvailable,
      colorGrading: {
        available:
          renderRuntimeAvailable &&
          ['lut3d', 'lutrgb', 'blend'].every(supportsFilter) &&
          ['libx264rgb', 'png'].every(supportsEncoder),
        lutFormats: ['.cube'],
        lutColorSpaces: ['srgb', 'linear-srgb'],
      },
      progressCallbacks: {
        supported: true,
        asyncApiOnly: true,
        stages: [
          'preprocessing',
          'proxy-resolution',
          'audio-alignment',
          'playback-processing',
          'audio-effects',
          'sidechain-processing',
          'capture',
          'encoding',
          'validation',
          'publish',
          'timeline-validation',
          'mastering',
          'mastering-analysis',
          'mastering-encode',
          'mastering-validation',
          'mastering-publish',
        ],
        eventFields: ['stage', 'phase'],
        optionalEventFields: ['percent', 'completed', 'total', 'target', 'codec', 'reason'],
      },
      videoEncoders: Object.fromEntries(Object.entries(VIDEO_ENCODERS).map(([id, name]) => [id, encoders.has(name)])),
      outputs: {
        mp4: {
          available: renderRuntimeAvailable && Object.values(codecsByFormat.mp4).some(Boolean),
          codecs: codecsByFormat.mp4,
          defaultCodec: 'h264',
          defaultCodecAvailable: codecsByFormat.mp4.h264,
          colorProfiles: outputColorProfiles('mp4'),
        },
        mov: {
          available: renderRuntimeAvailable && Object.values(codecsByFormat.mov).some(Boolean),
          codecs: codecsByFormat.mov,
          defaultCodec: 'h264',
          defaultCodecAvailable: codecsByFormat.mov.h264,
          colorProfiles: outputColorProfiles('mov'),
        },
        webm: {
          available: renderRuntimeAvailable && Object.values(codecsByFormat.webm).some(Boolean),
          codecs: codecsByFormat.webm,
          defaultCodec: 'vp9',
          defaultCodecAvailable: codecsByFormat.webm.vp9,
          colorProfiles: outputColorProfiles('webm'),
        },
        gif: { available: renderRuntimeAvailable && supportsEncoder('gif') },
        'png-sequence': { available: hyperframes },
      },
      incremental: {
        schemaVersion: 1,
        available: renderRuntimeAvailable,
        runtime: { available: null, checked: false, checkCommand: 'aivee doctor' },
        formats: ['png-sequence'],
        modes: ['off', 'auto', 'refresh'],
        profile: {
          quality: 'draft',
          workers: 1,
          maximumPixels: 4_000_000,
          wholeFrameDurationRequired: true,
          staticVisualsOnly: true,
          verifiedFontRequiredForText: true,
          audio: false,
          transitionsAndEffects: false,
        },
        targetSpanFrames: 120,
        fallbackCodes: ['unsupported-profile', 'unsafe-boundary', 'cache-unavailable', 'backend-mismatch'],
        exclusions: ['audio', 'mastering', 'video', 'transitions', 'masks', 'grading', 'proxy-processing', '3d-scenes'],
        continuousRenderRemainsDefault: true,
      },
      colorProfiles,
      canvas: {
        backgroundColor: {
          available: true,
          default: '#10141c',
          transparent: true,
          acceptedHexDigits: [3, 4, 6, 8],
        },
      },
      frameProof: {
        available: frameProofAvailable,
        command: 'qa proof',
        manifestSchemaVersion: 1,
        output: 'png',
        audio: false,
        crop: frameProofAvailable && supportsEncoder('png') && supportsFilter('crop'),
        contactSheet:
          frameProofAvailable && supportsEncoder('png') && ['scale', 'pad', 'setsar', 'xstack'].every(supportsFilter),
        beforeAfter: true,
        independentRangeReplay: true,
        decodedPixelComparison: 'same-environment',
        wholeFrameDurationRequired: true,
        sceneContacts: {
          available: frameProofAvailable,
          schemaVersion: 1,
          maxOccurrences: 1,
          maxLandmarks: 32,
          maxContacts: 32,
          samples: 'actual Object3D world transforms and current camera matrices after native Three.js draw',
          coverage:
            'declared world-space contact error, camera-compensated screen drift, orientation, visibility, and optional named opaque-mesh blockers',
          limitations: [
            'authored scene modules execute in the configured proof browser',
            'named object ambiguity and unsupported transforms are reported unobservable',
            'frustum and ray tests do not establish decoded-pixel visibility',
            'no general collision or arbitrary skeletal IK',
          ],
        },
        sceneCamera: {
          available: frameProofAvailable,
          schemaVersion: 1,
          maxFrames: 300,
          samples:
            'actual native camera world transform, quaternion, field of view, and focus distance after each rendered scene frame',
          metrics: ['world speed', 'world acceleration', 'world jerk', 'angular speed'],
          cutHandling: 'explicit authored path cuts or proof annotations reset derivative history',
          limitations: [
            'depth-of-field requires explicit scene3d.post configuration; camera focus alone leaves rendering unchanged',
            'motion metrics do not infer artistic intent or camera subject framing',
            'authored scene code executes in the configured proof browser',
          ],
        },
        sceneSubjects: {
          available: frameProofAvailable,
          schemaVersion: 1,
          maxOccurrences: 1,
          maxLandmarks: 32,
          maxRegions: 16,
          maxChecks: 32,
          maxSelectedFrames: 16,
          maxAnalyzedPixelsPerRegion: 1_000_000,
          maxAnalyzedPixelsPerRequest: 16_000_000,
          measurements: [
            'decoded RGBA color-mask foreground',
            'connected-component bounds and aspect ratio',
            'framing',
            'linear-sRGB luminance',
          ],
          colorConvention:
            'inclusive 8-bit sRGB channel bounds; alpha threshold is 8-bit; luminance uses linearized sRGB',
          limitations: [
            'landmarks locate artist-declared output-space regions; masks do not identify arbitrary subjects',
            'unsupported animated 2D placement, rotation, opacity, and masking are rejected',
            'foreground visibility and shape require an explicit RGB mask',
            'same-colored occluders can be indistinguishable from the declared foreground',
            'does not infer faces, semantic content, physically correct lighting, or arbitrary occlusion',
          ],
        },
        browser: {
          configured: proofBrowser,
          explicitPathRequired: true,
          environmentVariables: [...FRAME_PROOF_BROWSER_ENV],
        },
        ...FRAME_PROOF_LIMITS,
      },
      canvasPresets: CANVAS_PRESETS.map(({ id, aspectRatio, width, height, platforms }) => ({
        id,
        aspectRatio,
        width,
        height,
        platforms: [...platforms],
      })),
      filters: {
        rubberband: filters.has('rubberband'),
        afftdn: filters.has('afftdn'),
        stereotools: filters.has('stereotools'),
        equalizer: filters.has('equalizer'),
        highpass: filters.has('highpass'),
        lowpass: filters.has('lowpass'),
        acompressor: filters.has('acompressor'),
        sidechaincompress: filters.has('sidechaincompress'),
        loudnorm: filters.has('loudnorm'),
        alimiter: filters.has('alimiter'),
        aresample: filters.has('aresample'),
        reverse: filters.has('reverse'),
        areverse: filters.has('areverse'),
        colorspace: filters.has('colorspace'),
        zscale: filters.has('zscale'),
      },
    },
    requiredToolsReady: nodeMajor >= 22 && ffmpeg.available && ffprobe.available && hyperframes && gsap,
  };
}

function frameProofBrowserConfigured() {
  const paths = FRAME_PROOF_BROWSER_ENV.map((key) => process.env[key]).filter(Boolean);
  if (paths.length === 0 || !paths.every(existsSync)) return false;
  try {
    return new Set(paths.map((path) => realpathSync(path))).size === 1;
  } catch {
    return false;
  }
}

function inspectCommand(command, args = ['-version']) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) return { available: false };
  return { available: true, version: result.stdout.trim().split(/\r?\n/, 1)[0] };
}

function inspectPythonModule(command, moduleName) {
  const result = spawnSync(
    command,
    [
      '-c',
      `import ${moduleName} as module; assert 'otio_json' in module.adapters.available_adapter_names(), 'otio_json adapter unavailable'; print(getattr(module, '__version__', 'installed'))`,
    ],
    {
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    },
  );
  if (result.error) return { available: false, reason: 'python-not-found' };
  if (result.status !== 0) {
    return {
      available: false,
      reason: /No module named ['"]?opentimelineio/.test(`${result.stderr}\n${result.stdout}`)
        ? 'package-not-installed'
        : /otio_json adapter unavailable/.test(`${result.stderr}\n${result.stdout}`)
          ? 'json-adapter-unavailable'
          : 'package-import-failed',
    };
  }
  const version = result.stdout.trim().split(/\r?\n/, 1)[0];
  return { available: true, ...(version ? { version } : {}) };
}

function packageAvailable(name) {
  try {
    require.resolve(`${name}/package.json`);
    return true;
  } catch {
    return false;
  }
}
