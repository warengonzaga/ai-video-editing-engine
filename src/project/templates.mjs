import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashFileSync as hashFile } from '../files.mjs';
import { portableModelRecords, readTimelineModels } from '../scene/model-bindings.mjs';
import { readTimelineScenes } from '../scene/sources.mjs';
import { validateTimeline } from '../timeline/validate.mjs';
import { listProjectAssets, registerMediaAsset } from './assets.mjs';
import { readTimelineColorLuts } from './color-luts.mjs';
import { validateCompositionSources } from './composition-sources.mjs';

const TEMPLATE_SCHEMA_VERSION = 1;
const TEMPLATE_FILE = 'template.json';
const MEDIA_SLOT_TYPES = ['image', 'video', 'audio'];
const ENGINE_VERSION = readJson(fileURLToPath(new URL('../../package.json', import.meta.url))).version;

export function exportProjectTemplate(
  projectPath,
  outputPath,
  { slots = [], renderSettings = { quality: 'draft', options: {} } } = {},
) {
  const source = resolve(projectPath);
  const destination = resolve(outputPath);
  assertProject(source);
  const timeline = readJson(join(source, 'timeline.json'));
  validateSlots(slots, timeline);
  readTimelineModels(source, { ...timeline, assets: portableModelRecords(source, timeline) });
  validateRenderSettings(renderSettings);
  if (existsSync(destination)) throw new Error(`Template output already exists: ${destination}`);
  const staging = `${destination}.tmp-${randomUUID()}`;
  try {
    mkdirSync(join(staging, 'project'), { recursive: true });
    const files = listPortableProjectFiles(source);
    for (const path of files) {
      const sourceFile = safeJoin(source, path);
      assertPortableSource(sourceFile, path);
      const target = safeJoin(join(staging, 'project'), path);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(sourceFile, target);
    }
    const manifest = {
      schemaVersion: TEMPLATE_SCHEMA_VERSION,
      engine: { name: 'aivee', version: ENGINE_VERSION },
      projectId: readJson(join(source, 'meta.json')).id,
      timelinePath: 'timeline.json',
      renderSettings: structuredClone(renderSettings),
      files: files.map((path) => ({ path, sha256: hashFile(safeJoin(source, path)) })),
      slots: structuredClone(slots),
    };
    validateManifest(manifest, join(staging, 'project'));
    writeFileSync(join(staging, TEMPLATE_FILE), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
    renameSync(staging, destination);
    return { template: destination, files: files.length, slots: slots.length };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

export function inspectProjectTemplate(templatePath) {
  const { manifest, projectPath } = readTemplate(templatePath);
  validateManifest(manifest, projectPath);
  const timeline = readJson(safeJoin(projectPath, manifest.timelinePath));
  return {
    schemaVersion: manifest.schemaVersion,
    engine: manifest.engine,
    projectId: manifest.projectId,
    canvas: { width: timeline.project.width, height: timeline.project.height, fps: timeline.project.fps },
    durationSeconds: timeline.project.durationSeconds,
    renderSettings: manifest.renderSettings,
    tracks: timeline.tracks.length,
    clips: timeline.tracks.reduce((total, track) => total + track.clips.length, 0),
    assets: timeline.assets.length,
    files: manifest.files.length,
    slots: manifest.slots,
  };
}

export function validateProjectTemplate(templatePath) {
  const { manifest, projectPath } = readTemplate(templatePath);
  validateManifest(manifest, projectPath);
  return { valid: true, files: manifest.files.length, slots: manifest.slots.length };
}

export function instantiateProjectTemplate(templatePath, slug, inputs = {}, options = {}) {
  return instantiateTemplate(templatePath, slug, inputs, options).project;
}

// The composer needs the same validated manifest used to resolve the instance.
export function instantiateTemplate(templatePath, slug, inputs, options) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new TypeError('Use a lowercase kebab-case project slug.');
  const { manifest, projectPath: templateProject } = readTemplate(templatePath);
  validateManifest(manifest, templateProject);
  const files = omitTimelineHistoryFiles(manifest.files.map((file) => file.path));
  const filePaths = new Set(files);
  const instanceManifest = { ...manifest, files: manifest.files.filter((file) => filePaths.has(file.path)) };
  const slotInputs = validateInputs(manifest.slots, inputs);
  const projectsDirectory = resolve(options.projectsDirectory ?? join(options.root ?? process.cwd(), 'video-projects'));
  const destination = join(projectsDirectory, slug);
  if (existsSync(destination)) throw new Error(`Project already exists: ${slug}`);
  mkdirSync(projectsDirectory, { recursive: true });
  const staging = join(projectsDirectory, `.${slug}.template-${randomUUID()}`);
  try {
    copyProjectTree(templateProject, staging, files);
    validateManifest(instanceManifest, staging);
    const metaPath = join(staging, 'meta.json');
    const meta = readJson(metaPath);
    meta.id = slug;
    meta.name = slug;
    writeJson(metaPath, meta);
    writeJson(join(staging, 'render-options.json'), manifest.renderSettings.options);
    const timelinePath = safeJoin(staging, manifest.timelinePath);
    const replacements = new Map();
    const mediaOverrides = manifest.slots.filter(
      (slot) => MEDIA_SLOT_TYPES.includes(slot.type) && Object.hasOwn(inputs, slot.id),
    );
    if (mediaOverrides.length) {
      mkdirSync(join(staging, 'assets'), { recursive: true });
      const usedIds = new Set([
        ...readJson(timelinePath).assets.map(({ id }) => id),
        ...listProjectAssets(staging).assets.map(({ id }) => id),
      ]);
      for (const slot of mediaOverrides) {
        const source = resolve(slotInputs[slot.id]);
        const stem = `template-${slot.id}`;
        let id = stem;
        for (
          let suffix = 2;
          usedIds.has(id) || existsSync(join(staging, 'assets', `${id}${extname(source).toLowerCase()}`));
          suffix++
        )
          id = `${stem}-${suffix}`;
        const replacement = registerMediaAsset(staging, source, { id });
        if (replacement.type !== slot.type)
          throw new TypeError(`Input ${slot.id} must be a file of type ${slot.type}.`);
        usedIds.add(id);
        replacements.set(slot.id, id);
      }
    }
    let timeline = readJson(timelinePath);
    timeline = { ...timeline, project: { ...timeline.project, id: slug } };
    const clips = indexClips(timeline);
    for (const slot of manifest.slots) {
      if (slot.type === 'text') {
        const { clip } = requireSlotClip(clips, slot.clipId);
        clip.text = slotInputs[slot.id];
      } else if (slot.type === 'duration') {
        timeline.project.durationSeconds = slotInputs[slot.id];
        meta.durationSeconds = slotInputs[slot.id];
      } else {
        const assetId = replacements.get(slot.id) ?? slot.defaultAssetId;
        for (const id of slot.clipIds) requireSlotClip(clips, id).clip.assetId = assetId;
      }
    }
    validateTimeline(timeline);
    writeJson(timelinePath, timeline);
    writeJson(metaPath, meta);
    renameSync(staging, destination);
    return { project: destination, manifest };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

function readTemplate(templatePath) {
  const root = resolve(templatePath);
  if (!existsSync(root) || lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory())
    throw new Error(`Not an AIVEE template: ${root}`);
  const manifestPath = join(root, TEMPLATE_FILE);
  if (!existsSync(manifestPath) || lstatSync(manifestPath).isSymbolicLink())
    throw new Error(`Not an AIVEE template: ${root}`);
  const projectPath = join(root, 'project');
  if (!existsSync(projectPath) || lstatSync(projectPath).isSymbolicLink() || !lstatSync(projectPath).isDirectory())
    throw new Error(`Template project directory is missing or unsafe: ${projectPath}`);
  return { manifest: readJson(manifestPath), projectPath };
}

function validateManifest(manifest, projectPath) {
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    Array.isArray(manifest) ||
    manifest.schemaVersion !== TEMPLATE_SCHEMA_VERSION
  )
    throw new TypeError(`Unsupported template schema version; expected ${TEMPLATE_SCHEMA_VERSION}.`);
  if (manifest.engine?.name !== 'aivee' || typeof manifest.engine.version !== 'string')
    throw new TypeError('Template engine compatibility metadata is invalid.');
  if (
    !/^(\d+)\./.test(manifest.engine.version) ||
    manifest.engine.version.split('.')[0] !== ENGINE_VERSION.split('.')[0]
  )
    throw new Error(`Template requires AIVEE ${manifest.engine.version}; this engine is ${ENGINE_VERSION}.`);
  if (!Array.isArray(manifest.files) || !Array.isArray(manifest.slots))
    throw new TypeError('Template files and slots must be arrays.');
  if (typeof manifest.projectId !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(manifest.projectId))
    throw new TypeError('Template projectId is invalid.');
  if (manifest.timelinePath !== 'timeline.json') throw new TypeError('Template timelinePath must be timeline.json.');
  validateRenderSettings(manifest.renderSettings);
  const paths = new Map();
  for (const file of manifest.files) {
    if (!file || typeof file.path !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256))
      throw new TypeError('Template file record is invalid.');
    safeJoin(projectPath, file.path);
    if (paths.has(file.path)) throw new TypeError(`Duplicate template file: ${file.path}`);
    paths.set(file.path, file.sha256);
  }
  if (!paths.has(manifest.timelinePath) || !paths.has('meta.json'))
    throw new Error('Template must contain meta.json and timeline.json.');
  const timeline = readJson(safeJoin(projectPath, manifest.timelinePath));
  validateTimeline(timeline);
  validateCompositionSources(projectPath, timeline, paths.keys());
  readTimelineScenes(projectPath, timeline, paths.keys());
  readTimelineModels(
    projectPath,
    { ...timeline, assets: portableModelRecords(projectPath, timeline, paths) },
    paths.keys(),
  );
  readTimelineColorLuts(projectPath, timeline, paths.keys());
  for (const file of manifest.files) {
    const filePath = safeJoin(projectPath, file.path);
    assertNoSymlinkPath(projectPath, file.path);
    if (!existsSync(filePath) || lstatSync(filePath).isSymbolicLink() || !statSync(filePath).isFile())
      throw new Error(`Template file is missing or unsafe: ${file.path}`);
    if (hashFile(filePath) !== file.sha256) throw new Error(`Template file integrity check failed: ${file.path}`);
  }
  const meta = readJson(safeJoin(projectPath, 'meta.json'));
  if (meta.id !== manifest.projectId || timeline.project.id !== manifest.projectId)
    throw new Error('Template project ids do not match.');
  for (const asset of timeline.assets) {
    const fileHash = paths.get(asset.path);
    if (!fileHash) throw new Error(`Template asset is missing: ${asset.path}`);
    if (asset.sha256 && fileHash !== asset.sha256) throw new Error(`Asset integrity check failed: ${asset.id}`);
    for (const proxy of asset.proxies ?? []) {
      const proxyHash = paths.get(proxy.path);
      if (!proxyHash || proxyHash !== proxy.sha256)
        throw new Error(`Template asset proxy is missing or modified: ${proxy.path}`);
    }
  }
  validateSlots(manifest.slots, timeline);
}

function validateRenderSettings(settings) {
  if (
    !settings ||
    typeof settings !== 'object' ||
    Array.isArray(settings) ||
    !['draft', 'standard', 'high'].includes(settings.quality)
  )
    throw new TypeError('Template renderSettings needs a supported quality profile.');
  if (!settings.options || typeof settings.options !== 'object' || Array.isArray(settings.options))
    throw new TypeError('Template renderSettings.options must be an object.');
  assertPortableValue(settings.options, 'renderSettings.options');
  for (const key of Object.keys(settings))
    if (!['quality', 'options'].includes(key)) throw new TypeError(`Unsupported render setting: ${key}`);
}

function assertPortableValue(value, label) {
  if (typeof value === 'string' && hasMachinePath(value))
    throw new TypeError(`${label} contains a machine-local path.`);
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (/(?:secret|password|credential|token|api[_-]?key)/i.test(key))
      throw new TypeError(`${label} must not contain credential field ${key}.`);
    assertPortableValue(child, `${label}.${key}`);
  }
}

function assertPortableSource(path, relativePath) {
  if (!/\.(?:html?|css|m?js|json|txt|xml|svg|ya?ml|md)$/i.test(relativePath)) return;
  const text = readFileSync(path, 'utf8');
  if (hasMachinePath(text))
    throw new Error(`Project source contains a machine-local path and cannot be exported: ${relativePath}`);
}

function hasMachinePath(value) {
  return /(?:file:\/\/|(?:^|[\s"'=(])(?:\/home\/[^\s"'<>]+|\/Users\/[^\s"'<>]+|\/root\/[^\s"'<>]+|[A-Z]:\\Users\\[^\s"'<>]+))/i.test(
    value,
  );
}

function validateSlots(slots, timeline) {
  if (!Array.isArray(slots)) throw new TypeError('Template slots must be an array.');
  const ids = new Set();
  const targets = new Set();
  const clips = indexClips(timeline);
  for (const slot of slots) {
    if (
      !slot ||
      typeof slot !== 'object' ||
      Array.isArray(slot) ||
      !/^[a-z][a-z0-9-]*$/.test(slot.id ?? '') ||
      ids.has(slot.id)
    )
      throw new TypeError('Template slot ids must be unique lowercase kebab-case identifiers.');
    if (slot.type === 'text') {
      if (Object.keys(slot).some((key) => !['id', 'type', 'clipId', 'default'].includes(key)))
        throw new TypeError(`Slot ${slot.id} has unsupported fields.`);
      if (typeof slot.clipId !== 'string') throw new TypeError(`Text slot ${slot.id} needs clipId.`);
      const { clip } = requireSlotClip(clips, slot.clipId);
      if (typeof clip.text !== 'string')
        throw new TypeError(`Text slot ${slot.id} must target an existing text overlay.`);
      if (targets.has(slot.clipId))
        throw new TypeError(`Template clip can be targeted by only one slot: ${slot.clipId}`);
      targets.add(slot.clipId);
      if (slot.default !== undefined && typeof slot.default !== 'string')
        throw new TypeError(`Text slot ${slot.id} default must be a string.`);
    } else if (slot.type === 'duration') {
      if (Object.keys(slot).some((key) => !['id', 'type', 'default'].includes(key)))
        throw new TypeError(`Slot ${slot.id} has unsupported fields.`);
      if (slot.default !== undefined && (!Number.isFinite(slot.default) || slot.default <= 0))
        throw new TypeError(`Duration slot ${slot.id} default must be positive.`);
    } else if (MEDIA_SLOT_TYPES.includes(slot.type)) {
      if (Object.keys(slot).some((key) => !['id', 'type', 'assetId', 'clipIds', 'defaultAssetId'].includes(key)))
        throw new TypeError(`Slot ${slot.id} has unsupported fields.`);
      const asset = timeline.assets.find((item) => item.id === slot.assetId);
      if (!asset || asset.type !== slot.type || !Array.isArray(slot.clipIds) || !slot.clipIds.length)
        throw new TypeError(`Asset slot ${slot.id} must target a ${slot.type} asset and one or more clips.`);
      if (
        slot.defaultAssetId !== undefined &&
        !timeline.assets.some(({ id, type }) => id === slot.defaultAssetId && type === slot.type)
      )
        throw new TypeError(`Asset slot ${slot.id} defaultAssetId must reference a bundled ${slot.type} asset.`);
      for (const clipId of slot.clipIds) {
        const match = requireSlotClip(clips, clipId);
        if (match.clip.assetId !== asset.id || match.track.kind === 'overlay' || targets.has(clipId))
          throw new TypeError(`Asset slot ${slot.id} has an invalid or duplicate clip target: ${clipId}`);
        targets.add(clipId);
      }
    } else throw new TypeError(`Template slot ${slot.id} has unsupported type.`);
    ids.add(slot.id);
  }
}

function validateInputs(slots, inputs) {
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs))
    throw new TypeError('Template inputs must be an object keyed by slot id.');
  const known = new Set(slots.map((slot) => slot.id));
  for (const key of Object.keys(inputs)) if (!known.has(key)) throw new TypeError(`Unknown template input: ${key}`);
  const values = {};
  for (const slot of slots) {
    const value = Object.hasOwn(inputs, slot.id) ? inputs[slot.id] : slot.default;
    if (slot.type === 'text' && typeof value !== 'string') throw new TypeError(`Input ${slot.id} must be text.`);
    if (slot.type === 'duration' && (!Number.isFinite(value) || value <= 0))
      throw new TypeError(`Input ${slot.id} must be a positive duration.`);
    if (
      MEDIA_SLOT_TYPES.includes(slot.type) &&
      (Object.hasOwn(inputs, slot.id) || slot.defaultAssetId === undefined) &&
      (typeof value !== 'string' || !value.trim())
    )
      throw new TypeError(`Input ${slot.id} must be a media file path.`);
    values[slot.id] = value;
  }
  return values;
}

function indexClips(timeline) {
  const clips = new Map();
  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      clips.set(clip.id, clips.has(clip.id) ? null : { clip, track });
    }
  }
  return clips;
}

function requireSlotClip(clips, id) {
  const entry = clips.get(id);
  if (!entry) throw new TypeError(`Template slot target must identify exactly one clip: ${id}`);
  return entry;
}

export function listPortableProjectFiles(root) {
  return omitTimelineHistoryFiles(collectFiles(root));
}

function collectFiles(root, current = root) {
  const files = [];
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const fullPath = join(current, entry.name);
    const path = relative(root, fullPath).split(sep).join('/');
    if (entry.isSymbolicLink()) throw new Error(`Project contains a symbolic link and cannot be exported: ${path}`);
    if (entry.isDirectory()) {
      if (['renders', 'node_modules', '.git', '.codex', '.aws', '.agents', '.hyperframes'].includes(entry.name))
        continue;
      files.push(...collectFiles(root, fullPath));
    } else if (entry.isFile()) {
      if (/^aivee-capture\.tmp-/.test(entry.name) || (entry.name.startsWith('.') && /\.tmp(?:-|$)/.test(entry.name)))
        continue;
      if (
        /(^|\/)(\.env(?:\..*)?|\.netrc|\.npmrc|id_rsa|id_ed25519|credentials(?:\..*)?|secrets?(?:\..*)?|tokens?(?:\..*)?|[^/]+\.(?:pem|p12|key))$/i.test(
          path,
        )
      )
        throw new Error(`Project contains a credential-like file and cannot be exported: ${path}`);
      files.push(path);
    }
  }
  return files.sort();
}

function omitTimelineHistoryFiles(files) {
  const paths = new Set(files);
  const historyFiles = new Set();
  for (const path of paths) {
    if (path !== 'timeline.json' && !path.endsWith('/timeline.json')) continue;
    const directory = dirname(path);
    for (const sidecar of ['.timeline.json.history.json', '.timeline.json.history.lock']) {
      const candidate = directory === '.' ? sidecar : `${directory}/${sidecar}`;
      if (paths.has(candidate)) historyFiles.add(candidate);
    }
  }
  return files.filter((path) => !historyFiles.has(path));
}

function copyProjectTree(source, destination, files) {
  mkdirSync(destination, { recursive: true });
  for (const path of files) {
    const from = safeJoin(source, path);
    const to = safeJoin(destination, path);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
}

function safeJoin(root, path) {
  if (
    typeof path !== 'string' ||
    !path ||
    path.includes('\\') ||
    path.startsWith('/') ||
    /^[a-z]:/i.test(path) ||
    path.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw new TypeError(`Unsafe project-relative path: ${path}`);
  const full = resolve(root, path);
  if (!full.startsWith(`${resolve(root)}${sep}`)) throw new TypeError(`Unsafe project-relative path: ${path}`);
  return full;
}

function assertNoSymlinkPath(root, path) {
  let current = resolve(root);
  for (const part of path.split('/')) {
    current = join(current, part);
    if (existsSync(current) && lstatSync(current).isSymbolicLink())
      throw new Error(`Template path traverses a symbolic link: ${path}`);
  }
}

function readJson(path, optional = false) {
  if (optional && !existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read JSON file ${path}: ${error.message}`);
  }
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}
function assertProject(path) {
  for (const file of ['meta.json', 'timeline.json', 'index.html', 'hyperframes.json'])
    if (!existsSync(join(path, file)) || !lstatSync(join(path, file)).isFile())
      throw new Error(`Not an Engine project: ${path}`);
  validateTimeline(readJson(join(path, 'timeline.json')));
}
