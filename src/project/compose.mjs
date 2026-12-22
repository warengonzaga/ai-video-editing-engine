import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve, sep } from 'node:path';
import { frameRateNumber } from '../media/frame-rate.mjs';
import { validateTimeline } from '../timeline/validate.mjs';
import { instantiateProjectTemplate, validateProjectTemplate } from './templates.mjs';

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
    validateProjectTemplate(template);
    sections.push({ ...section, template });
  }
  if (manifest.sharedTracks !== undefined && !Array.isArray(manifest.sharedTracks))
    throw new TypeError('sharedTracks must be an array.');
  const sharedTrackIds = new Set();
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
    if (sharedTrackIds.has(shared.trackId))
      throw new TypeError(`Shared track is listed more than once: ${shared.trackId}`);
    sharedTrackIds.add(shared.trackId);
  }
  const staging = `${output}.tmp-${randomUUID()}`;
  const work = join(staging, 'instances');
  const projectRoot = join(staging, 'project');
  try {
    mkdirSync(work, { recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    const loaded = sections.map((section) => {
      const project = instantiateProjectTemplate(section.template, `compose-${section.id}`, section.inputs ?? {}, {
        projectsDirectory: work,
      });
      const timeline = readJson(join(project, 'timeline.json'));
      return { ...section, project, timeline, frameRate: frameRateNumber(timeline.project.fps) };
    });
    const first = loaded[0].timeline;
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
    const fps = loaded[0].frameRate;
    let cursor = 0;
    const assets = [];
    const tracksByKind = { video: [], audio: [], overlay: [] };
    const markers = [];
    const files = new Map();
    let durationFrames = 0;
    const slotBindings = [];
    const templates = new Map(loaded.map((s) => [s.id, readJson(join(s.template, 'template.json'))]));
    const renderSettings = JSON.stringify(templates.get(loaded[0].id).renderSettings);
    for (const section of loaded)
      if (JSON.stringify(templates.get(section.id).renderSettings) !== renderSettings)
        throw new Error(`Section ${section.id} has incompatible render settings.`);
    for (const [sectionIndex, section] of loaded.entries()) {
      const startFrame = section.startFrame ?? cursor;
      const sourceDurationFrames = Math.round(section.timeline.project.durationSeconds * fps);
      cursor = startFrame + sourceDurationFrames;
      durationFrames = Math.max(durationFrames, cursor);
      const prefix = `s${sectionIndex + 1}-${section.id}`;
      const assetMap = new Map();
      const trackMap = new Map();
      for (const asset of section.timeline.assets) {
        const id = `${prefix}-asset-${asset.id}`;
        assetMap.set(asset.id, id);
        const path = `sections/${section.id}/${asset.path}`;
        assets.push({ ...asset, id, path });
      }
      for (const track of section.timeline.tracks) trackMap.set(track.id, `${prefix}-track-${track.id}`);
      const sourceFiles = templates.get(section.id).files;
      const sourcePaths = new Set(sourceFiles.map(({ path }) => path));
      mkdirSync(join(projectRoot, 'sections', section.id), { recursive: true });
      for (const file of sourceFiles) {
        const target = `sections/${section.id}/${file.path}`;
        const from = join(section.template, 'project', file.path);
        const destination = join(projectRoot, target);
        mkdirSync(dirname(destination), { recursive: true });
        if (/\.(?:html?|css|m?js)$/i.test(file.path)) {
          const source = readFileSync(from, 'utf8');
          const namespaced = namespaceReferences(source, file.path, section.id, sourcePaths);
          writeFileSync(destination, namespaced);
          files.set(target, hashFile(destination));
        } else {
          cpSync(from, destination, { recursive: false, force: false });
          files.set(target, file.sha256);
        }
      }
      for (const track of section.timeline.tracks) {
        const sharedSource = (manifest.sharedTracks ?? []).find((entry) => entry.trackId === track.id);
        if (sharedSource && sharedSource.sectionId !== section.id) continue;
        const isShared = (manifest.sharedTracks ?? []).some(
          (entry) => entry.sectionId === section.id && entry.trackId === track.id,
        );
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
            composition = `sections/${section.id}/${sourcePath}`;
          }
          return {
            ...clip,
            id: `${prefix}-clip-${clip.id}`,
            ...(clip.assetId ? { assetId: assetMap.get(clip.assetId) } : {}),
            ...(composition ? { composition } : {}),
            timelineStart: (isShared ? localFrame : startFrame + localFrame) / fps,
            durationSeconds: frames / fps,
          };
        });
        const merged = { ...track, id: trackMap.get(track.id), order: 0, clips };
        tracksByKind[track.kind].push(merged);
      }
      for (const marker of section.timeline.markers ?? []) {
        markers.push({
          ...marker,
          id: `${prefix}-marker-${marker.id}`,
          timeSeconds: (startFrame + Math.round(marker.timeSeconds * fps)) / fps,
        });
      }
      for (const slot of templates.get(section.id).slots) {
        const binding = { ...slot, id: `${prefix}-slot-${slot.id}` };
        if (slot.clipId) binding.clipId = `${prefix}-clip-${slot.clipId}`;
        if (slot.assetId) binding.assetId = assetMap.get(slot.assetId);
        if (slot.clipIds) binding.clipIds = slot.clipIds.map((id) => `${prefix}-clip-${id}`);
        slotBindings.push(binding);
      }
    }
    for (const shared of manifest.sharedTracks ?? []) {
      const section = loaded.find((item) => item.id === shared.sectionId);
      const track = section.timeline.tracks.find((item) => item.id === shared.trackId);
      if (!track) throw new Error(`Shared track not found in section ${shared.sectionId}: ${shared.trackId}`);
      const sectionIndex = loaded.findIndex((item) => item.id === section.id);
      const namespace = `s${sectionIndex + 1}-${section.id}`;
      const merged = tracksByKind[track.kind].find((item) => item.id === `${namespace}-track-${track.id}`);
      if (!merged) throw new Error(`Could not compose shared track ${shared.trackId}.`);
      // Keep the track on the parent clock, independent of where its section is placed.
      merged.id = `shared-${namespace}-track-${track.id}`;
      for (const clip of merged.clips) clip.id = `shared-${namespace}-clip-${clip.id}`;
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
    const tracks = [...tracksByKind.video, ...tracksByKind.audio, ...tracksByKind.overlay];
    tracks.forEach((track, order) => {
      track.order = order;
    });
    const timeline = {
      schemaVersion: 1,
      project: { ...first.project, id: 'composed-project', durationSeconds: durationFrames / fps },
      assets,
      markers,
      tracks,
    };
    validateTimeline(timeline);
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(projectRoot, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
    writeFileSync(
      join(projectRoot, 'meta.json'),
      `${JSON.stringify({ ...first.project, id: 'composed-project', name: 'composed-project', durationSeconds: durationFrames / fps }, null, 2)}\n`,
    );
    writeFileSync(join(projectRoot, 'hyperframes.json'), readFileSync(join(loaded[0].project, 'hyperframes.json')));
    writeFileSync(join(projectRoot, 'index.html'), readFileSync(join(loaded[0].project, 'index.html')));
    const compositionFiles = [
      ...files,
      ['meta.json', undefined],
      ['timeline.json', undefined],
      ['hyperframes.json', undefined],
      ['index.html', undefined],
    ].map(([path, hash]) => ({ path, sha256: hash ?? hashFile(join(projectRoot, path)) }));
    const firstTemplate = templates.get(loaded[0].id);
    const engineScript = firstTemplate.files.find(({ path }) => path === 'assets/gsap.min.js');
    if (engineScript) {
      for (const section of loaded)
        if (
          templates.get(section.id).files.find(({ path }) => path === 'assets/gsap.min.js')?.sha256 !==
          engineScript.sha256
        )
          throw new Error(`Section ${section.id} has an incompatible bundled GSAP runtime.`);
      mkdirSync(join(projectRoot, 'assets'), { recursive: true });
      cpSync(join(loaded[0].template, 'project', engineScript.path), join(projectRoot, engineScript.path));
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
function hashFile(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}
