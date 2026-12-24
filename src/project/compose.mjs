import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { hashFileSync as hashFile } from '../files.mjs';
import { frameRateNumber } from '../media/frame-rate.mjs';
import { readTimelineModels, rebaseSceneModels } from '../scene/model-bindings.mjs';
import { readTimelineScenes } from '../scene/sources.mjs';
import { validateAudioMastering } from '../timeline/audio-mastering.mjs';
import { resolveAudioSidechainSettings } from '../timeline/audio-mix.mjs';
import { sliceAudioVolumeKeyframes } from '../timeline/audio-volume.mjs';
import { rebaseColorGrade } from '../timeline/color-grade.mjs';
import { validateTimeline } from '../timeline/validate.mjs';
import { listProjectAssets } from './assets.mjs';
import { instantiateTemplate, listPortableProjectFiles, validateProjectTemplate } from './templates.mjs';

/** Compose executable AIVEE templates as editable tracks/clips on a frame-aligned timeline. */
export function composeProjectTemplates(manifestPath, outputPath) {
  const manifestFile = resolve(manifestPath);
  const output = resolve(outputPath);
  if (existsSync(output)) throw new Error(`Composition output already exists: ${output}`);
  const manifest = readJson(manifestFile);
  if (manifest?.schemaVersion !== 1 || !Array.isArray(manifest.sections) || !manifest.sections.length)
    throw new TypeError('Composition manifest must have schemaVersion 1 and a non-empty sections array.');
  for (const key of Object.keys(manifest))
    if (!['schemaVersion', 'sections', 'sharedTracks'].includes(key))
      throw new TypeError(`Unsupported composition field: ${key}`);
  const base = dirname(manifestFile);
  const sections = [];
  const ids = new Set();
  for (const section of manifest.sections) {
    if (!section || typeof section !== 'object' || !/^[a-z][a-z0-9-]*$/.test(section.id ?? '') || ids.has(section.id))
      throw new TypeError('Composition section ids must be unique kebab-case identifiers.');
    for (const key of Object.keys(section))
      if (!['id', 'template', 'inputs', 'startFrame'].includes(key))
        throw new TypeError(`Section ${section.id} has unsupported field ${key}.`);
    if (typeof section.template !== 'string' || !section.template.trim())
      throw new TypeError(`Section ${section.id} needs a template path.`);
    if (section.startFrame !== undefined && (!Number.isSafeInteger(section.startFrame) || section.startFrame < 0))
      throw new TypeError(`Section ${section.id} startFrame must be a non-negative integer.`);
    ids.add(section.id);
    const template = resolve(base, section.template);
    if (template !== base && !template.startsWith(`${base}${sep}`))
      throw new Error(`Section ${section.id} template escapes the manifest directory.`);
    sections.push({ ...section, template });
  }
  if (manifest.sharedTracks !== undefined && !Array.isArray(manifest.sharedTracks))
    throw new TypeError('sharedTracks must be an array.');
  const sharedTracks = new Map();
  for (const shared of manifest.sharedTracks ?? []) {
    if (!shared || typeof shared !== 'object' || !ids.has(shared.sectionId) || typeof shared.trackId !== 'string')
      throw new TypeError('Each shared track needs a sectionId and trackId.');
    for (const key of Object.keys(shared))
      if (!['sectionId', 'trackId', 'durationFrames'].includes(key))
        throw new TypeError(`Unsupported shared track field: ${key}`);
    if (
      shared.durationFrames !== undefined &&
      (!Number.isSafeInteger(shared.durationFrames) || shared.durationFrames <= 0)
    )
      throw new TypeError('Shared track durationFrames must be a positive integer.');
    if (sharedTracks.has(shared.trackId))
      throw new TypeError(`Shared track is listed more than once: ${shared.trackId}`);
    sharedTracks.set(shared.trackId, shared);
  }
  const staging = `${output}.tmp-${randomUUID()}`;
  const work = join(staging, 'instances');
  const projectRoot = join(staging, 'project');
  try {
    mkdirSync(work, { recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    const loaded = sections.map((section) => {
      const { project, manifest: templateManifest } = instantiateTemplate(
        section.template,
        `compose-${section.id}`,
        section.inputs ?? {},
        { projectsDirectory: work },
      );
      const timeline = readJson(join(project, 'timeline.json'));
      return { ...section, project, timeline, templateManifest, trackMap: new Map() };
    });
    const first = loaded[0].timeline;
    const audioMastering = composeAudioMastering(loaded);
    for (const section of loaded) {
      if (
        section.timeline.project.width !== first.project.width ||
        section.timeline.project.height !== first.project.height ||
        section.timeline.project.fps !== first.project.fps ||
        section.timeline.project.sourceFit !== first.project.sourceFit ||
        section.timeline.project.backgroundColor !== first.project.backgroundColor
      )
        throw new Error(
          `Section ${section.id} has incompatible canvas, frame rate, source fit, or background settings.`,
        );
    }
    const fps = frameRateNumber(first.project.fps);
    let cursor = 0;
    const assets = [];
    const colorGradePresets = {};
    const registeredAssets = [];
    const tracksByKind = { video: [], audio: [], overlay: [] };
    const composedSharedTracks = new Map();
    const markers = [];
    const files = new Map();
    let durationFrames = 0;
    const slotBindings = [];
    const firstTemplate = loaded[0].templateManifest;
    const renderSettings = JSON.stringify(firstTemplate.renderSettings);
    for (const section of loaded)
      if (JSON.stringify(section.templateManifest.renderSettings) !== renderSettings)
        throw new Error(`Section ${section.id} has incompatible render settings.`);
    for (const [sectionIndex, section] of loaded.entries()) {
      const startFrame = section.startFrame ?? cursor;
      const sourceDurationFrames = Math.round(section.timeline.project.durationSeconds * fps);
      cursor = startFrame + sourceDurationFrames;
      durationFrames = Math.max(durationFrames, cursor);
      const startSeconds = startFrame / fps;
      const prefix = `s${sectionIndex + 1}-${section.id}`;
      const sectionPath = (path) => `sections/${section.id}/${path}`;
      const presetId = (id) => `${prefix}-grade-${id}`;
      for (const [id, grade] of Object.entries(section.timeline.colorGradePresets ?? {}))
        colorGradePresets[presetId(id)] = rebaseColorGrade(grade, sectionPath);
      const assetMap = new Map();
      const clipMap = new Map();
      const sourcePaths = new Set(listPortableProjectFiles(section.project));
      const sceneEntries = new Set(
        [...readTimelineScenes(section.project, section.timeline, sourcePaths).values()].map(({ entry }) => entry),
      );
      for (const path of sourcePaths) {
        const target = sectionPath(path);
        const from = join(section.project, path);
        const destination = join(projectRoot, target);
        mkdirSync(dirname(destination), { recursive: true });
        if (!sceneEntries.has(path) && /\.(?:html?|css|m?js)$/i.test(path)) {
          const source = readFileSync(from, 'utf8');
          const namespaced = namespaceReferences(source, path, section.id, sourcePaths);
          writeFileSync(destination, namespaced);
        } else {
          copyFileSync(from, destination);
        }
        files.set(target, hashFile(destination));
      }
      for (const asset of section.timeline.assets) {
        const rebased = rebaseAsset(asset, prefix, sectionPath);
        assetMap.set(asset.id, rebased);
        assets.push(rebased);
      }
      if (sourcePaths.has('assets/manifest.json')) {
        for (const asset of listProjectAssets(section.project).assets) {
          const rebased = rebaseAsset(asset, prefix, sectionPath);
          const timelineAsset = assetMap.get(asset.id);
          if (
            timelineAsset &&
            (timelineAsset.path !== rebased.path ||
              (timelineAsset.type !== undefined && timelineAsset.type !== rebased.type) ||
              (timelineAsset.sha256 !== undefined && timelineAsset.sha256 !== rebased.sha256))
          )
            throw new Error(`Section ${section.id} timeline and catalog disagree for asset ${asset.id}.`);
          for (const media of [rebased, ...(rebased.proxies ?? [])])
            if (files.get(media.path) !== media.sha256)
              throw new Error(`Section ${section.id} registered media is missing or modified: ${media.path}`);
          registeredAssets.push(rebased);
        }
      }
      for (const track of section.timeline.tracks) {
        const sharedSource = sharedTracks.get(track.id);
        if (sharedSource && sharedSource.sectionId !== section.id) continue;
        const clips = track.clips.map((clip) => {
          const localFrame = Math.round(clip.timelineStart * fps);
          const frames = Math.round(clip.durationSeconds * fps);
          let composition;
          if (clip.composition !== undefined) {
            const sourcePath = posix.normalize(clip.composition);
            if (
              typeof clip.composition !== 'string' ||
              posix.isAbsolute(clip.composition) ||
              sourcePath === '.' ||
              sourcePath === '..' ||
              sourcePath.startsWith('../') ||
              sourcePath.includes('\\') ||
              !sourcePaths.has(sourcePath)
            )
              throw new Error(
                `Section ${section.id} has an unsupported or missing composition source: ${clip.composition}`,
              );
            composition = sectionPath(sourcePath);
          }
          const id = `${prefix}-clip-${clip.id}`;
          const merged = {
            ...clip,
            id: sharedSource ? `shared-${prefix}-clip-${id}` : id,
            ...(clip.assetId ? { assetId: assetMap.get(clip.assetId)?.id } : {}),
            ...(composition ? { composition } : {}),
            ...(clip.scene3d
              ? {
                  scene3d: {
                    ...clip.scene3d,
                    source: sectionPath(clip.scene3d.source),
                    ...(clip.scene3d.assets ? { assets: rebaseSceneModels(clip.scene3d.assets, assetMap) } : {}),
                  },
                }
              : {}),
            ...(clip.colorGrade === undefined
              ? {}
              : {
                  colorGrade:
                    typeof clip.colorGrade === 'string'
                      ? presetId(clip.colorGrade)
                      : rebaseColorGrade(clip.colorGrade, sectionPath),
                }),
            timelineStart: (sharedSource ? localFrame : startFrame + localFrame) / fps,
            durationSeconds: frames / fps,
          };
          // Slot targets are globally unique in the source template.
          clipMap.set(clip.id, merged);
          return merged;
        });
        const id = `${prefix}-track-${track.id}`;
        const merged = { ...track, id: sharedSource ? `shared-${id}` : id, order: 0, clips };
        if (!sharedSource && startSeconds > 0 && track.volumeKeyframes) {
          merged.volumeKeyframes = [
            { ...track.volumeKeyframes[0] },
            ...track.volumeKeyframes.map((key) => ({ ...key, time: startSeconds + key.time })),
          ];
        }
        tracksByKind[track.kind].push(merged);
        section.trackMap.set(track.id, merged);
        if (sharedSource) composedSharedTracks.set(track.id, merged);
      }
      for (const marker of section.timeline.markers ?? []) {
        markers.push({
          ...marker,
          id: `${prefix}-marker-${marker.id}`,
          timeSeconds: (startFrame + Math.round(marker.timeSeconds * fps)) / fps,
        });
      }
      for (const slot of section.templateManifest.slots) {
        const binding = { ...slot, id: `${prefix}-slot-${slot.id}` };
        if (slot.type === 'text') {
          const clip = resolveSlotClip(clipMap, section.id, slot.id, slot.clipId);
          binding.clipId = clip.id;
          binding.default = clip.text;
        } else if (slot.type !== 'duration') {
          const clips = slot.clipIds.map((id) => resolveSlotClip(clipMap, section.id, slot.id, id));
          binding.clipIds = clips.map(({ id }) => id);
          binding.assetId = clips[0].assetId;
          binding.defaultAssetId = binding.assetId;
        }
        slotBindings.push(binding);
      }
    }
    for (const shared of sharedTracks.values()) {
      const merged = composedSharedTracks.get(shared.trackId);
      if (!merged) throw new Error(`Shared track not found in section ${shared.sectionId}: ${shared.trackId}`);
      if (shared.durationFrames !== undefined) {
        if (shared.durationFrames < durationFrames)
          throw new Error(`Shared track ${shared.trackId} durationFrames must cover the composed sections.`);
        durationFrames = Math.max(durationFrames, shared.durationFrames);
        const ending = [...merged.clips]
          .sort((a, b) => a.timelineStart + a.durationSeconds - (b.timelineStart + b.durationSeconds))
          .at(-1);
        if (!ending) throw new Error(`Shared track ${shared.trackId} has no clips to extend.`);
        const startFrame = Math.round(ending.timelineStart * fps);
        if (startFrame >= shared.durationFrames)
          throw new Error(`Shared track ${shared.trackId} starts after its requested duration.`);
        ending.durationSeconds = (shared.durationFrames - startFrame) / fps;
        if (ending.sourceIn !== undefined)
          ending.sourceOut = ending.sourceIn + ending.durationSeconds * (ending.playbackRate ?? 1);
      }
    }
    const durationSlots = slotBindings.filter((slot) => slot.type === 'duration');
    if (durationSlots.length > 1)
      throw new Error(
        'Only one duration slot can be composed because duration slots control the whole project timeline.',
      );
    if (durationSlots.length === 1) durationSlots[0].default = durationFrames / fps;
    const durationSeconds = durationFrames / fps;
    for (const track of tracksByKind.audio) {
      const keys = track.volumeKeyframes;
      if (keys?.at(-1).time > durationSeconds)
        track.volumeKeyframes = sliceAudioVolumeKeyframes(keys, 0, durationSeconds);
    }
    const audioMix = composeAudioMix(loaded, composedSharedTracks);
    const tracks = [...tracksByKind.video, ...tracksByKind.audio, ...tracksByKind.overlay];
    tracks.forEach((track, order) => {
      track.order = order;
    });
    const timeline = {
      schemaVersion: 1,
      project: { ...first.project, id: 'composed-project', durationSeconds },
      assets,
      markers,
      tracks,
      ...(Object.keys(colorGradePresets).length ? { colorGradePresets } : {}),
      ...(audioMix === undefined ? {} : { audioMix }),
      ...(audioMastering === undefined ? {} : { audioMastering }),
    };
    validateTimeline(timeline);
    readTimelineScenes(projectRoot, timeline, files.keys());
    readTimelineModels(projectRoot, timeline, files.keys());
    writeFileSync(join(projectRoot, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
    writeFileSync(
      join(projectRoot, 'meta.json'),
      `${JSON.stringify({ ...first.project, id: 'composed-project', name: 'composed-project', durationSeconds: durationFrames / fps }, null, 2)}\n`,
    );
    writeFileSync(join(projectRoot, 'hyperframes.json'), readFileSync(join(loaded[0].project, 'hyperframes.json')));
    writeFileSync(join(projectRoot, 'index.html'), readFileSync(join(loaded[0].project, 'index.html')));
    mkdirSync(join(projectRoot, 'assets'), { recursive: true });
    writeFileSync(
      join(projectRoot, 'assets', 'manifest.json'),
      `${JSON.stringify({ schemaVersion: 1, assets: registeredAssets }, null, 2)}\n`,
    );
    const compositionFiles = [
      ...files,
      ['meta.json', undefined],
      ['timeline.json', undefined],
      ['hyperframes.json', undefined],
      ['index.html', undefined],
      ['assets/manifest.json', undefined],
    ].map(([path, hash]) => ({ path, sha256: hash ?? hashFile(join(projectRoot, path)) }));
    const engineScript = firstTemplate.files.find(({ path }) => path === 'assets/gsap.min.js');
    if (engineScript) {
      for (const section of loaded)
        if (
          section.templateManifest.files.find(({ path }) => path === 'assets/gsap.min.js')?.sha256 !==
          engineScript.sha256
        )
          throw new Error(`Section ${section.id} has an incompatible bundled GSAP runtime.`);
      copyFileSync(join(loaded[0].project, engineScript.path), join(projectRoot, engineScript.path));
      compositionFiles.push({ path: engineScript.path, sha256: engineScript.sha256 });
    }
    const outputManifest = {
      schemaVersion: 1,
      engine: firstTemplate.engine,
      projectId: 'composed-project',
      timelinePath: 'timeline.json',
      renderSettings: firstTemplate.renderSettings,
      files: compositionFiles,
      slots: slotBindings,
      composition: { sections: loaded.map(({ id }) => id), frameRate: first.project.fps },
    };
    // Composition metadata belongs beside the portable template manifest, not in template schema fields.
    writeFileSync(join(staging, 'template.json'), `${JSON.stringify(outputManifest, null, 2)}\n`);
    rmSync(work, { recursive: true, force: true });
    validateProjectTemplate(staging);
    if (existsSync(output)) throw new Error(`Composition output already exists: ${output}`);
    renameSync(staging, output);
    return {
      template: output,
      sections: loaded.length,
      durationFrames,
      durationSeconds: durationFrames / fps,
      tracks: tracks.length,
      clips: tracks.reduce((n, track) => n + track.clips.length, 0),
    };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

function composeAudioMastering(sections) {
  const normalized = ({ timeline }) => {
    const settings = validateAudioMastering(timeline);
    if (!settings) return undefined;
    const { equalizer, ...master } = settings;
    if (equalizer?.length) master.equalizer = equalizer.map((band) => ({ q: 1, ...band }));
    return master;
  };
  const [first, ...rest] = sections;
  const master = normalized(first);
  for (const section of rest) {
    const settings = normalized(section);
    if (Boolean(master) !== Boolean(settings)) {
      const [configured, unset] = master ? [first, section] : [section, first];
      throw new Error(`Section ${configured.id} sets audioMastering but section ${unset.id} leaves it unset.`);
    }
    if (!isDeepStrictEqual(master, settings)) {
      throw new Error(`Sections ${first.id} and ${section.id} have incompatible audioMastering policies.`);
    }
  }
  return master;
}

function composeAudioMix(sections, sharedTracks) {
  const mix = { ducking: [], sidechain: [] };
  const sharedEdges = { ducking: new Map(), sidechain: new Map() };
  const sharedTargets = new Map();
  for (const section of sections) {
    for (const kind of ['ducking', 'sidechain']) {
      for (const rule of section.timeline.audioMix?.[kind] ?? []) {
        const sharedSource = sharedTracks.get(rule.sourceTrackId);
        const sharedTarget = sharedTracks.get(rule.targetTrackId);
        const source = sharedSource ?? section.trackMap.get(rule.sourceTrackId);
        const target = sharedTarget ?? section.trackMap.get(rule.targetTrackId);
        const edge = `${rule.sourceTrackId} -> ${rule.targetTrackId}`;
        if (
          source?.kind !== 'audio' ||
          target?.kind !== 'audio' ||
          (kind === 'sidechain' && (!source.clips.length || !target.clips.length))
        ) {
          throw new Error(`Section ${section.id} has ambiguous ${kind} routing after shared-track mapping: ${edge}.`);
        }
        const rebound = { ...rule, sourceTrackId: source.id, targetTrackId: target.id };
        if (sharedSource && sharedTarget) {
          const ownsEndpoint = section.trackMap.has(rule.sourceTrackId) || section.trackMap.has(rule.targetTrackId);
          const settings =
            kind === 'sidechain'
              ? resolveAudioSidechainSettings(rule)
              : {
                  ...rebound,
                  attackSeconds: rule.attackSeconds ?? 0,
                  releaseSeconds: rule.releaseSeconds ?? 0,
                };
          const previous = sharedEdges[kind].get(edge);
          if (previous) {
            if (!isDeepStrictEqual(previous.settings, settings)) {
              throw new Error(
                `Sections ${previous.sectionId} and ${section.id} have conflicting shared ${kind} rules: ${edge}.`,
              );
            }
            previous.ownsEndpoint ||= ownsEndpoint;
            continue;
          }
          sharedEdges[kind].set(edge, { sectionId: section.id, settings, ownsEndpoint });
        } else if (sharedTarget) {
          const routes = sharedTargets.get(target.id) ?? new Map();
          if (!routes.has(source.id)) {
            for (const { sectionId, track } of routes.values()) {
              if (sectionId !== section.id && clipsOverlap(source, track)) {
                throw new Error(
                  `Sections ${sectionId} and ${section.id} have overlapping audio sources routed to shared track ${rule.targetTrackId}.`,
                );
              }
            }
            routes.set(source.id, { sectionId: section.id, track: source });
            sharedTargets.set(target.id, routes);
          }
        }
        mix[kind].push(rebound);
      }
    }
  }
  for (const [kind, rules] of Object.entries(sharedEdges)) {
    for (const [edge, { sectionId, ownsEndpoint }] of rules) {
      if (!ownsEndpoint) {
        throw new Error(
          `Section ${sectionId} has ambiguous shared ${kind} routing without a rule from a track's section: ${edge}.`,
        );
      }
    }
  }
  return mix.ducking.length || mix.sidechain.length ? mix : undefined;
}

function clipsOverlap(first, second) {
  return first.clips.some(
    (a) =>
      a.enabled !== false &&
      second.clips.some(
        (b) =>
          b.enabled !== false &&
          Math.min(a.timelineStart + a.durationSeconds, b.timelineStart + b.durationSeconds) -
            Math.max(a.timelineStart, b.timelineStart) >
            1e-6,
      ),
  );
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}
function namespaceReferences(source, sourcePath, sectionId, sourcePaths) {
  const rewrite = (value) => {
    if (!value || /^(?:[a-z]+:|\/|#|data:)/i.test(value)) return value;
    const suffixAt = value.search(/[?#]/);
    const fileRef = suffixAt < 0 ? value : value.slice(0, suffixAt);
    const suffix = suffixAt < 0 ? '' : value.slice(suffixAt);
    const local = posix.normalize(posix.join(posix.dirname(sourcePath), fileRef));
    const root = posix.normalize(fileRef);
    const target = sourcePaths.has(local) ? local : sourcePaths.has(root) ? root : null;
    return target ? `sections/${sectionId}/${target}${suffix}` : value;
  };
  return source
    .replace(
      /(\b(?:src|href|poster)\s*=\s*["'])([^"']+)(["'])/gi,
      (_match, before, value, after) => `${before}${rewrite(value)}${after}`,
    )
    .replace(
      /(url\(\s*["']?)([^)"']+)(["']?\s*\))/gi,
      (_match, before, value, after) => `${before}${rewrite(value.trim())}${after}`,
    );
}
function rebaseAsset(asset, prefix, sectionPath) {
  return {
    ...asset,
    id: `${prefix}-asset-${asset.id}`,
    path: sectionPath(asset.path),
    ...(asset.proxies === undefined
      ? {}
      : { proxies: asset.proxies.map((proxy) => ({ ...proxy, path: sectionPath(proxy.path) })) }),
  };
}

function resolveSlotClip(clipMap, sectionId, slotId, clipId) {
  const clip = clipMap.get(clipId);
  if (!clip) throw new Error(`Section ${sectionId} slot ${slotId} targets omitted clip ${clipId}.`);
  return clip;
}
