#!/usr/bin/env node
import { closeSync, existsSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getEngineCapabilities } from './capabilities.mjs';
import { mediaAnalysisToEdl } from './edits/analysis-to-edl.mjs';
import { detectAcousticSilence } from './edits/detect-silence.mjs';
import { findMistakeCandidates } from './edits/find-mistake-candidates.mjs';
import { planSceneReviewPlacements } from './edits/plan-shot-placements.mjs';
import { planSilenceCuts } from './edits/plan-silence-cuts.mjs';
import { approveEdl, retimeTranscript } from './edits/retime-transcript.mjs';
import { exportTimelineToOtio, importTimelineFromOtio } from './interchange/otio.mjs';
import { analyzeMediaWithProvider } from './media/analysis-provider.mjs';
import { inspectMediaCompatibility } from './media/compatibility.mjs';
import { normalizeFrameRate } from './media/frame-rate.mjs';
import { generateAssetPreview } from './media/preview-assets.mjs';
import { probeMediaAsync } from './media/probe.mjs';
import { renderCuts } from './media/render-cuts.mjs';
import { detectSceneChangesAsync } from './media/scene-detection.mjs';
import { createSceneReviewPackAsync } from './media/scene-review.mjs';
import { mixSfx } from './media/sfx-mix.mjs';
import {
  createAssetProxyAsync,
  inspectModelAsset,
  listProjectAssets,
  registerMediaAssetAsync,
  registerMediaAssetsAsync,
  relinkProjectAssetAsync,
  unregisterProjectAsset,
  verifyProjectAssetsAsync,
} from './project/assets.mjs';
import { readTimelineColorLuts } from './project/color-luts.mjs';
import { composeProjectTemplates } from './project/compose.mjs';
import { createVideoProject } from './project/create.mjs';
import { openProjectPackage, saveProjectPackage } from './project/package.mjs';
import { listCanvasPresets } from './project/presets.mjs';
import {
  exportProjectTemplate,
  inspectProjectTemplate,
  instantiateProjectTemplate,
  validateProjectTemplate,
} from './project/templates.mjs';
import { inspectAudioQuality } from './qa/audio-quality.mjs';
import { inspectCanvasLayout } from './qa/canvas-layout.mjs';
import { createFrameProof } from './qa/frame-proof.mjs';
import { inspectRegionFlicker } from './qa/region-flicker.mjs';
import { inspectRegionSafeZone } from './qa/region-safe-zone.mjs';
import {
  importProjectTranscript,
  lintProject,
  previewProject,
  renderProjectAsync,
  transcribeProject,
} from './render/hyperframes.mjs';
import { probeSceneWebgl } from './scene/doctor.mjs';
import { readTimelineModels } from './scene/model-bindings.mjs';
import { planSceneMotion } from './scene/motion.mjs';
import { planSceneReach } from './scene/reach.mjs';
import { createScene3d, inspectScene3d, readTimelineScenes, validateScene3d } from './scene/sources.mjs';
import { createStudioProject, setupStudioWorkspace } from './studio/workspaces.mjs';
import { renderEditedProjectAsync } from './timeline/assemble.mjs';
import { createCaptionTrack } from './timeline/captions.mjs';
import { planTimelineCues, resolveTimelineCues } from './timeline/cues.mjs';
import { editTimeline, editTimelineBatch, previewTimelineEdit } from './timeline/edit.mjs';
import { timelineFromEdl } from './timeline/from-edl.mjs';
import {
  applyTimelineReviewPlan,
  editTimelineFile,
  getTimelineFileHistory,
  redoTimelineFile,
  resetTimelineFileHistory,
  undoTimelineFile,
} from './timeline/history-store.mjs';
import { inspectTimeline } from './timeline/inspect.mjs';
import { createProjectTimeline } from './timeline/project.mjs';
import { previewTimelineAsync, renderTimelineAsync, renderTimelineRangeAsync } from './timeline/render.mjs';
import { validateTimeline } from './timeline/validate.mjs';
import { applyTranscriptCorrections } from './transcript/corrections.mjs';
import { formatSubtitleText } from './transcript/subtitles.mjs';

function resolveSfxCuePaths(cues, cuesPath) {
  if (!Array.isArray(cues)) return cues;
  const base = dirname(resolve(cuesPath));
  return cues.map((cue) => {
    if (!cue || typeof cue !== 'object' || Array.isArray(cue) || typeof cue.file !== 'string' || !cue.file.trim()) {
      return cue;
    }
    return { ...cue, file: resolve(base, cue.file) };
  });
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read JSON file ${path}: ${error.message}`);
  }
}

function readTimelineRenderOptions(project, optionsPath) {
  if (!optionsPath) return {};
  const path = realpathSync(resolve(optionsPath));
  const options = readJson(path);
  if (options?.trustedSceneDigests !== undefined) {
    const inside = relative(realpathSync(resolve(project)), path);
    if (!inside.startsWith(`..${sep}`) && !isAbsolute(inside))
      throw new TypeError('Scene execution approvals must be in an options file outside the project.');
  }
  return options;
}

function writeNewFile(path, data) {
  writeExclusiveFile(path, `${JSON.stringify(data, null, 2)}\n`);
}

function writeNewTextFile(path, data) {
  writeExclusiveFile(path, data);
}

function writeExclusiveFile(path, data) {
  let descriptor;
  try {
    descriptor = openSync(path, 'wx');
    writeFileSync(descriptor, data);
    closeSync(descriptor);
    descriptor = undefined;
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {}
      try {
        unlinkSync(path);
      } catch {}
    }
    if (error.code === 'EEXIST') throw new Error(`Output already exists: ${path}`);
    throw new Error(`Could not write output ${path}: ${error.message}`);
  }
}

async function runWithInterrupt(run, operation = 'Render') {
  const controller = new AbortController();
  const onInterrupt = () => {
    const error = new Error(`${operation} cancelled by Ctrl+C.`);
    error.name = 'AbortError';
    controller.abort(error);
  };
  process.once('SIGINT', onInterrupt);
  try {
    return await run(controller.signal);
  } finally {
    process.removeListener('SIGINT', onInterrupt);
  }
}

function parseProjectOptions(args) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < args.length; index++) {
    const token = args[index];
    if (token === '--preset' || token === '--fit' || token === '--background-color') {
      if (flags[token]) throw new Error(`${token} can only be specified once.`);
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${token} requires a value.`);
      flags[token] = value;
    } else if (token.startsWith('--')) {
      throw new Error(`Unknown project option: ${token}`);
    } else {
      positional.push(token);
    }
  }

  if (flags['--preset']) {
    if (positional.length > 2 || (positional[0] && !/^\d+(?:\.\d+|\/\d+)?$/.test(positional[0]))) {
      throw new Error(
        'Usage: project create <slug> --preset <name> [fps] [durationSeconds] [--fit <contain|cover|fill>]',
      );
    }
    return {
      preset: flags['--preset'],
      fps: normalizeFrameRate(positional[0] ?? '30'),
      durationSeconds: Number(positional[1] ?? 10),
      ...(flags['--fit'] ? { sourceFit: flags['--fit'] } : {}),
      ...(flags['--background-color']
        ? { backgroundColor: parseBackgroundColorFlag(flags['--background-color']) }
        : {}),
    };
  }

  if (positional.length > 3) {
    throw new Error('Usage: project create <slug> [WIDTHxHEIGHT] [fps] [durationSeconds] [--fit <contain|cover|fill>]');
  }
  const [size = '1920x1080', fps = '30', durationSeconds = '10'] = positional;
  const match = /^(\d+)x(\d+)$/i.exec(size);
  if (!match) throw new Error('Canvas size must use WIDTHxHEIGHT, such as 1080x1920.');
  return {
    width: Number(match[1]),
    height: Number(match[2]),
    fps: normalizeFrameRate(fps),
    durationSeconds: Number(durationSeconds),
    ...(flags['--fit'] ? { sourceFit: flags['--fit'] } : {}),
    ...(flags['--background-color'] ? { backgroundColor: parseBackgroundColorFlag(flags['--background-color']) } : {}),
  };
}

function parseBackgroundColorFlag(value) {
  return value.toLowerCase() === 'transparent' ? null : value;
}

function extractStudioRoot(args) {
  const remaining = [];
  let root;
  for (let index = 0; index < args.length; index++) {
    if (args[index] !== '--home') {
      remaining.push(args[index]);
      continue;
    }
    if (root !== undefined) throw new Error('--home can only be specified once.');
    root = args[++index];
    if (!root || root.startsWith('--')) throw new Error('--home requires an AIVEE home directory.');
  }
  return { root, remaining };
}

async function main(args) {
  const [command, ...commandArgs] = args;
  if (
    command === 'doctor' &&
    commandArgs[0] === '--webgl' &&
    (commandArgs.length === 1 || (commandArgs.length === 2 && commandArgs[1] === '--json'))
  ) {
    console.log(
      JSON.stringify(await runWithInterrupt((signal) => probeSceneWebgl({ signal }), 'WebGL probe'), null, 2),
    );
    return;
  }
  if (command === 'scene' && commandArgs.length === 3) {
    const [action, project, id] = commandArgs;
    if (!['init', 'inspect', 'validate'].includes(action))
      throw new TypeError('Usage: aivee scene init|inspect|validate <project> <id>');
    const operation = { init: createScene3d, inspect: inspectScene3d, validate: validateScene3d }[action];
    console.log(JSON.stringify(operation(resolve(project), id), null, 2));
    return;
  }
  if (command === 'guide' && commandArgs.length === 0) {
    const guidePath = new URL('../skills/aivee/SKILL.md', import.meta.url);
    const packagePath = new URL('../package.json', import.meta.url);
    const version = JSON.parse(readFileSync(packagePath, 'utf8')).version;
    const guide = readFileSync(guidePath, 'utf8')
      .replace(/^ {2}engine-version: .*$/m, `  engine-version: ${version}`)
      .replace(/^(This manual matches AIVEE )[^ ]+\./m, `$1${version}.`);
    process.stdout.write(guide);
    return;
  }
  if (command === 'template' && commandArgs[0] === 'compose' && commandArgs.length === 3) {
    console.log(JSON.stringify(composeProjectTemplates(resolve(commandArgs[1]), resolve(commandArgs[2])), null, 2));
    return;
  }
  if (command === 'template' && commandArgs[0] === 'export' && commandArgs.length >= 3 && commandArgs.length <= 5) {
    const [, projectPath, templatePath, slotsPath, renderSettingsPath] = commandArgs;
    console.log(
      JSON.stringify(
        exportProjectTemplate(resolve(projectPath), resolve(templatePath), {
          slots: slotsPath ? readJson(resolve(slotsPath)) : [],
          ...(renderSettingsPath ? { renderSettings: readJson(resolve(renderSettingsPath)) } : {}),
        }),
        null,
        2,
      ),
    );
    return;
  }
  if (command === 'template' && commandArgs[0] === 'inspect' && commandArgs.length === 2) {
    console.log(JSON.stringify(inspectProjectTemplate(resolve(commandArgs[1])), null, 2));
    return;
  }
  if (command === 'template' && commandArgs[0] === 'validate' && commandArgs.length === 2) {
    console.log(JSON.stringify(validateProjectTemplate(resolve(commandArgs[1])), null, 2));
    return;
  }
  if (
    command === 'template' &&
    commandArgs[0] === 'instantiate' &&
    commandArgs.length >= 3 &&
    commandArgs.length <= 5
  ) {
    const [, templatePath, slug, inputsPath, projectsDirectory] = commandArgs;
    const project = instantiateProjectTemplate(
      resolve(templatePath),
      slug,
      inputsPath ? readJson(resolve(inputsPath)) : {},
      projectsDirectory ? { projectsDirectory: resolve(projectsDirectory) } : {},
    );
    console.log(JSON.stringify({ project }, null, 2));
    return;
  }
  if (command === 'capabilities' && commandArgs.length === 0) {
    console.log(JSON.stringify(getEngineCapabilities(), null, 2));
    return;
  }
  if (command === 'presets' && commandArgs.length === 1 && commandArgs[0] === 'list') {
    console.log(JSON.stringify(listCanvasPresets(), null, 2));
    return;
  }
  if (command === 'studio' && commandArgs[0] === 'setup' && commandArgs.length >= 2) {
    const { root, remaining } = extractStudioRoot(commandArgs.slice(2));
    if (remaining.length) throw new Error('Usage: studio setup <studio-id> [--home <aivee-home>]');
    console.log(JSON.stringify(setupStudioWorkspace(commandArgs[1], root), null, 2));
    return;
  }
  if (command === 'studio' && commandArgs[0] === 'project' && commandArgs[1] === 'create' && commandArgs.length >= 4) {
    const { root, remaining } = extractStudioRoot(commandArgs.slice(4));
    const options = parseProjectOptions(remaining);
    const studioId = commandArgs[2];
    const project = createStudioProject(studioId, commandArgs[3], root, options);
    console.log(JSON.stringify({ project, studioData: join(project, 'studio-data', studioId) }, null, 2));
    return;
  }
  if (command === 'timeline' && commandArgs[0] === 'validate' && [2, 3].includes(commandArgs.length)) {
    const timeline = validateTimeline(readJson(resolve(commandArgs[1])));
    if (commandArgs[2] !== undefined) {
      readTimelineColorLuts(resolve(commandArgs[2]), timeline);
      readTimelineScenes(resolve(commandArgs[2]), timeline);
      readTimelineModels(resolve(commandArgs[2]), timeline);
    }
    console.log('Timeline valid.');
    return;
  }
  if (command === 'timeline' && commandArgs[0] === 'create' && commandArgs.length >= 2 && commandArgs.length <= 4) {
    const [, projectPath, secondArgument, thirdArgument] = commandArgs;
    const secondIsDuration =
      thirdArgument === undefined && secondArgument !== undefined && /^\d+(?:\.\d+)?$/.test(secondArgument);
    const outputPath = secondIsDuration ? undefined : secondArgument;
    const requestedDuration = secondIsDuration ? secondArgument : thirdArgument;
    const options = requestedDuration === undefined ? {} : { durationSeconds: Number(requestedDuration) };
    const timeline = createProjectTimeline(resolve(projectPath), options);
    const destination = resolve(outputPath ?? join(resolve(projectPath), 'timeline.json'));
    writeNewFile(destination, timeline);
    console.log(`Wrote ${destination}`);
    return;
  }
  if (command === 'timeline' && commandArgs[0] === 'inspect' && commandArgs.length >= 2 && commandArgs.length <= 4) {
    const [, input, queryPath, project = dirname(resolve(input))] = commandArgs;
    const query = queryPath === undefined ? undefined : readJson(resolve(queryPath));
    console.log(
      JSON.stringify(inspectTimeline(readJson(resolve(input)), query, { projectPath: resolve(project) }), null, 2),
    );
    return;
  }
  if (command === 'timeline' && commandArgs[0] === 'export-otio' && commandArgs.length === 4) {
    const [, project, timelinePath, outputPath] = commandArgs;
    writeNewTextFile(resolve(outputPath), exportTimelineToOtio(resolve(project), readJson(resolve(timelinePath))));
    console.log(`Wrote ${resolve(outputPath)}`);
    return;
  }
  if (command === 'timeline' && commandArgs[0] === 'import-otio' && commandArgs.length === 4) {
    const [, project, inputPath, outputPath] = commandArgs;
    if (existsSync(resolve(outputPath))) throw new Error(`Output already exists: ${resolve(outputPath)}`);
    writeNewFile(resolve(outputPath), importTimelineFromOtio(resolve(project), resolve(inputPath)));
    console.log(`Wrote ${resolve(outputPath)}`);
    return;
  }
  if (command === 'timeline' && commandArgs[0] === 'edit' && (commandArgs.length === 4 || commandArgs.length === 5)) {
    const [, inputPath, operationPath, outputPath, project = dirname(resolve(inputPath))] = commandArgs;
    const timeline = readJson(resolve(inputPath));
    const operation = readJson(resolve(operationPath));
    const options = { projectPath: resolve(project) };
    const edited = Array.isArray(operation)
      ? editTimelineBatch(timeline, operation, options)
      : editTimeline(timeline, operation, options);
    writeNewFile(resolve(outputPath), edited);
    console.log(`Wrote ${resolve(outputPath)}`);
    return;
  }
  if (
    command === 'timeline' &&
    commandArgs[0] === 'preview-edit' &&
    commandArgs.length >= 3 &&
    commandArgs.length <= 5
  ) {
    const [, inputPath, operationPath, ...previewOptions] = commandArgs;
    const projects = previewOptions.filter((option) => option !== '--plan');
    if (projects.length > 1 || projects[0]?.startsWith('--') || new Set(previewOptions).size !== previewOptions.length)
      throw new TypeError('Usage: aivee timeline preview-edit <timeline.json> <operation.json> [--plan] [project]');
    console.log(
      JSON.stringify(
        previewTimelineEdit(readJson(resolve(inputPath)), readJson(resolve(operationPath)), {
          includePlan: previewOptions.includes('--plan'),
          projectPath: resolve(projects[0] ?? dirname(resolve(inputPath))),
        }),
        null,
        2,
      ),
    );
    return;
  }
  if (command === 'timeline' && commandArgs[0] === 'plan-broll' && commandArgs.length >= 6 && commandArgs.length <= 7) {
    const [, timelinePath, sceneReviewPath, assetId, trackId, placementsPath, outputPath] = commandArgs;
    const plan = planSceneReviewPlacements(
      readJson(resolve(timelinePath)),
      readJson(resolve(sceneReviewPath)),
      assetId,
      trackId,
      readJson(resolve(placementsPath)),
    );
    if (outputPath) {
      writeNewFile(resolve(outputPath), plan);
      console.log(`Wrote ${resolve(outputPath)} (review required)`);
    } else console.log(JSON.stringify(plan, null, 2));
    return;
  }
  if (command === 'timeline' && commandArgs[0] === 'plan-reach' && [3, 4].includes(commandArgs.length)) {
    const [, timelinePath, requestPath, project = dirname(resolve(timelinePath))] = commandArgs;
    console.log(
      JSON.stringify(
        planSceneReach(readJson(resolve(timelinePath)), readJson(resolve(requestPath)), {
          projectPath: resolve(project),
        }),
        null,
        2,
      ),
    );
    return;
  }
  if (command === 'timeline' && commandArgs[0] === 'plan-motion' && commandArgs.length === 4) {
    const [, timelinePath, requestPath, project] = commandArgs;
    console.log(
      JSON.stringify(
        planSceneMotion(readJson(resolve(timelinePath)), readJson(resolve(requestPath)), {
          projectPath: resolve(project),
        }),
        null,
        2,
      ),
    );
    return;
  }
  if (command === 'timeline' && ['resolve-cues', 'plan-cues'].includes(commandArgs[0]) && commandArgs.length === 4) {
    const [action, timelinePath, requestPath, project] = commandArgs;
    const projectPath = resolve(project);
    const resolvedRequestPath = isAbsolute(requestPath) ? resolve(requestPath) : resolve(projectPath, requestPath);
    const requestRelativePath = relative(projectPath, resolvedRequestPath);
    const result = (action === 'resolve-cues' ? resolveTimelineCues : planTimelineCues)(
      readJson(resolve(timelinePath)),
      readJson(resolvedRequestPath),
      { projectPath, requestPath: requestRelativePath },
    );
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'timeline' && commandArgs[0] === 'apply-plan' && commandArgs.length === 3) {
    const [, timelinePath, planPath] = commandArgs;
    console.log(JSON.stringify(applyTimelineReviewPlan(resolve(timelinePath), readJson(resolve(planPath))), null, 2));
    return;
  }
  if (
    command === 'timeline' &&
    commandArgs[0] === 'project-edit' &&
    commandArgs.length >= 3 &&
    commandArgs.length <= 4
  ) {
    const [, timelinePath, operationPath, requestedLimit] = commandArgs;
    const limit = requestedLimit === undefined ? undefined : Number(requestedLimit);
    const result = editTimelineFile(
      resolve(timelinePath),
      readJson(resolve(operationPath)),
      limit === undefined ? {} : { limit },
    );
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'timeline' && commandArgs[0] === 'undo' && commandArgs.length === 2) {
    console.log(JSON.stringify(undoTimelineFile(resolve(commandArgs[1])), null, 2));
    return;
  }
  if (command === 'timeline' && commandArgs[0] === 'redo' && commandArgs.length === 2) {
    console.log(JSON.stringify(redoTimelineFile(resolve(commandArgs[1])), null, 2));
    return;
  }
  if (command === 'timeline' && commandArgs[0] === 'history' && commandArgs.length >= 2 && commandArgs.length <= 4) {
    const [, timelinePath, action = 'show', requestedLimit] = commandArgs;
    if (action === 'show' && requestedLimit === undefined) {
      console.log(JSON.stringify(getTimelineFileHistory(resolve(timelinePath)), null, 2));
      return;
    }
    if (action === 'reset') {
      const limit = requestedLimit === undefined ? undefined : Number(requestedLimit);
      console.log(
        JSON.stringify(resetTimelineFileHistory(resolve(timelinePath), limit === undefined ? {} : { limit }), null, 2),
      );
      return;
    }
    throw new Error('Usage: timeline history <timeline.json> [show|reset [limit]]');
  }
  if (command === 'timeline' && commandArgs[0] === 'captions' && commandArgs.length >= 3 && commandArgs.length <= 4) {
    const [, transcriptPath, outputPath, optionsPath] = commandArgs;
    const options = optionsPath ? readJson(resolve(optionsPath)) : {};
    writeNewFile(resolve(outputPath), createCaptionTrack(readJson(resolve(transcriptPath)), options));
    console.log(`Wrote ${resolve(outputPath)}`);
    return;
  }
  if (command === 'edit' && commandArgs.length >= 4 && commandArgs.length <= 6) {
    const [project, assetId, transcriptPath, edlPath, requestedOutputPath, requestedQuality] = commandArgs;
    const qualityOnly = commandArgs.length === 5 && ['draft', 'standard', 'high'].includes(requestedOutputPath);
    const outputPath = qualityOnly ? undefined : requestedOutputPath;
    const quality = qualityOnly ? requestedOutputPath : (requestedQuality ?? 'draft');
    const result = await runWithInterrupt((signal) =>
      renderEditedProjectAsync(
        resolve(project),
        assetId,
        readJson(resolve(transcriptPath)),
        readJson(resolve(edlPath)),
        {
          ...(outputPath ? { outputPath: resolve(outputPath) } : {}),
          quality,
          signal,
        },
      ),
    );
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'timeline' && commandArgs[0] === 'render' && commandArgs.length >= 3 && commandArgs.length <= 6) {
    const [, project, timelinePath, outputPath, quality = 'draft', optionsPath] = commandArgs;
    const options = readTimelineRenderOptions(project, optionsPath);
    console.log(
      JSON.stringify(
        await runWithInterrupt((signal) =>
          renderTimelineAsync(
            resolve(project),
            readJson(resolve(timelinePath)),
            outputPath ? resolve(outputPath) : undefined,
            quality,
            { ...options, signal },
          ),
        ),
        null,
        2,
      ),
    );
    return;
  }
  if (
    command === 'timeline' &&
    ((commandArgs[0] === 'render-range' && commandArgs.length >= 6 && commandArgs.length <= 8) ||
      (commandArgs[0] === 'preview' && commandArgs.length >= 6 && commandArgs.length <= 7))
  ) {
    const [action, project, timelinePath, startText, endText, outputPath, ...rest] = commandArgs;
    const startSeconds = Number(startText);
    const endSeconds = Number(endText);
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds))
      throw new TypeError('Timeline range start and end must be numbers in seconds.');
    const [quality, optionsPath] = action === 'preview' ? ['draft', rest[0]] : rest;
    const timeline = readJson(resolve(timelinePath));
    const options = readTimelineRenderOptions(project, optionsPath);
    const args = [resolve(project), timeline, startSeconds, endSeconds, resolve(outputPath)];
    const result = await runWithInterrupt((signal) =>
      action === 'preview'
        ? previewTimelineAsync(...args, { ...options, signal })
        : renderTimelineRangeAsync(...args, quality ?? 'draft', { ...options, signal }),
    );
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'timeline' && commandArgs[0] === 'from-edl' && commandArgs.length >= 4 && commandArgs.length <= 5) {
    const [, edlPath, assetId, outputPath, optionsPath] = commandArgs;
    const edl = readJson(resolve(edlPath));
    const options = optionsPath ? readJson(resolve(optionsPath)) : {};
    writeNewFile(resolve(outputPath), timelineFromEdl(edl, assetId, options));
    console.log(`Wrote ${resolve(outputPath)}`);
    return;
  }
  if (command === 'retime') {
    const [transcriptPath, edlPath, outputPath, ...extra] = commandArgs;
    if (!transcriptPath || !edlPath || !outputPath || extra.length) {
      throw new Error('Usage: aivee retime <transcript.json> <approved-edl.json> <new-output.json>');
    }
    const transcript = readJson(resolve(transcriptPath));
    const edl = readJson(resolve(edlPath));
    const result = retimeTranscript(transcript, edl);
    const destination = resolve(outputPath);
    writeNewFile(destination, result);
    console.log(`Wrote ${destination}`);
    return;
  }
  if (command === 'project' && commandArgs[0] === 'create' && commandArgs.length >= 2) {
    const [, slug, ...tokens] = commandArgs;
    const options = parseProjectOptions(tokens);
    const projectPath = createVideoProject(process.cwd(), slug, options);
    console.log(`Created ${projectPath}`);
    return;
  }
  if (command === 'project' && commandArgs[0] === 'save' && commandArgs.length === 3) {
    console.log(JSON.stringify(await saveProjectPackage(resolve(commandArgs[1]), resolve(commandArgs[2])), null, 2));
    return;
  }
  if (command === 'project' && commandArgs[0] === 'open' && commandArgs.length >= 3 && commandArgs.length <= 4) {
    const [, packagePath, slug, projectsDirectory] = commandArgs;
    console.log(
      JSON.stringify(
        await openProjectPackage(resolve(packagePath), slug, {
          ...(projectsDirectory ? { projectsDirectory: resolve(projectsDirectory) } : {}),
        }),
        null,
        2,
      ),
    );
    return;
  }
  if (command === 'asset' && commandArgs[0] === 'register-many' && commandArgs.length >= 3) {
    const [, project, ...mediaPaths] = commandArgs;
    let reportedBatchPercent = -1;
    const reportedAssetProgress = new Map();
    const result = await runWithInterrupt(
      (signal) =>
        registerMediaAssetsAsync(resolve(project), mediaPaths, {
          signal,
          onProgress(event) {
            if (event.stage === 'asset-batch' && event.phase === 'started') {
              process.stderr.write(`Media batch: started (${event.total} sources)\n`);
            } else if (event.stage === 'asset-batch' && event.phase === 'completed') {
              process.stderr.write(
                `Media batch: complete (${event.registered} registered, ${event.failed ?? 0} failed)\n`,
              );
            } else if (event.stage === 'asset-batch' && event.phase === 'progress') {
              const percent = Math.floor(event.percent);
              if (percent > reportedBatchPercent) {
                reportedBatchPercent = percent;
                process.stderr.write(`Media batch: ${event.completed}/${event.total} (${percent}%)\n`);
              }
            } else if (event.phase === 'progress' && Number.isFinite(event.percent)) {
              const key = `${event.assetId}:${event.stage}`;
              const percent = Math.floor(event.percent);
              if (percent > (reportedAssetProgress.get(key) ?? -1)) {
                reportedAssetProgress.set(key, percent);
                process.stderr.write(`${event.assetId}: ${event.stage} ${percent}%\n`);
              }
            } else if (event.phase === 'started') {
              process.stderr.write(`${event.assetId ?? event.stage}: ${event.stage} started\n`);
            } else if (event.phase === 'completed' && event.stage !== 'asset-batch') {
              process.stderr.write(`${event.assetId ?? event.stage}: ${event.stage} complete\n`);
            } else if (event.phase === 'failed') {
              process.stderr.write(`${event.assetId ?? event.stage}: ${event.stage} failed\n`);
            }
          },
        }),
      'Batch asset registration',
    );
    console.log(JSON.stringify(result, null, 2));
    if (result.failed.length > 0) process.exitCode = 1;
    return;
  }
  if (command === 'asset' && commandArgs[0] === 'register' && commandArgs.length >= 3 && commandArgs.length <= 4) {
    const [, project, media, id] = commandArgs;
    const reportedAssetProgress = new Map();
    const asset = await runWithInterrupt(
      (signal) =>
        registerMediaAssetAsync(resolve(project), media, {
          ...(id ? { id } : {}),
          signal,
          onProgress(event) {
            if (event.phase === 'progress' && Number.isFinite(event.percent)) {
              const percent = Math.floor(event.percent);
              if (percent > (reportedAssetProgress.get(event.stage) ?? -1)) {
                reportedAssetProgress.set(event.stage, percent);
                process.stderr.write(`${event.stage === 'asset-copy' ? 'Media copy' : 'Media publish'}: ${percent}%\n`);
              }
            } else if (event.phase === 'started') {
              process.stderr.write(`${event.stage}: started\n`);
            } else if (event.phase === 'completed') {
              process.stderr.write(`${event.stage}: complete\n`);
            } else if (event.phase === 'failed') {
              process.stderr.write(`${event.stage}: failed\n`);
            }
          },
        }),
      'Asset registration',
    );
    console.log(JSON.stringify(asset, null, 2));
    return;
  }
  if (command === 'asset' && commandArgs[0] === 'inspect' && commandArgs.length === 3) {
    console.log(JSON.stringify(inspectModelAsset(resolve(commandArgs[1]), commandArgs[2]), null, 2));
    return;
  }
  if (command === 'asset' && commandArgs[0] === 'list' && commandArgs.length === 2) {
    console.log(JSON.stringify(listProjectAssets(resolve(commandArgs[1])), null, 2));
    return;
  }
  if (command === 'asset' && commandArgs[0] === 'unregister' && commandArgs.length === 3) {
    console.log(JSON.stringify(unregisterProjectAsset(resolve(commandArgs[1]), commandArgs[2]), null, 2));
    return;
  }
  if (command === 'asset' && commandArgs[0] === 'verify' && commandArgs.length === 2) {
    let reportedVerifyPercent = -1;
    const results = await runWithInterrupt(
      (signal) =>
        verifyProjectAssetsAsync(resolve(commandArgs[1]), {
          signal,
          onProgress(event) {
            if (event.phase === 'progress') {
              const percent = Math.floor(event.percent);
              if (percent > reportedVerifyPercent) {
                reportedVerifyPercent = percent;
                process.stderr.write(`Asset integrity scan: ${percent}%\n`);
              }
            } else if (event.phase === 'started') {
              process.stderr.write('Asset integrity scan: started\n');
            } else if (event.phase === 'completed') {
              process.stderr.write('Asset integrity scan: complete\n');
            } else if (event.phase === 'failed') {
              process.stderr.write('Asset integrity scan: failed\n');
            }
          },
        }),
      'Asset verification',
    );
    console.log(JSON.stringify(results, null, 2));
    if (results.some((asset) => asset.status !== 'ok')) process.exitCode = 1;
    return;
  }
  if (command === 'asset' && commandArgs[0] === 'relink' && commandArgs.length === 4) {
    const [, project, assetId, media] = commandArgs;
    let reportedRelinkPercent = -1;
    const asset = await runWithInterrupt(
      (signal) =>
        relinkProjectAssetAsync(resolve(project), assetId, resolve(media), {
          signal,
          onProgress(event) {
            if (event.stage === 'asset-relink-copy' && event.phase === 'progress') {
              const percent = Math.floor(event.percent);
              if (percent > reportedRelinkPercent) {
                reportedRelinkPercent = percent;
                process.stderr.write(`Replacement media copy: ${percent}%\n`);
              }
            } else if (event.phase === 'started') {
              process.stderr.write(`${event.stage}: started\n`);
            } else if (event.phase === 'completed') {
              process.stderr.write(`${event.stage}: complete\n`);
            } else if (event.phase === 'failed') {
              process.stderr.write(`${event.stage}: failed\n`);
            }
          },
        }),
      'Asset relinking',
    );
    console.log(JSON.stringify(asset, null, 2));
    return;
  }
  if (
    command === 'asset' &&
    commandArgs[0] === 'proxy' &&
    commandArgs[1] === 'create' &&
    commandArgs.length >= 4 &&
    commandArgs.length <= 7
  ) {
    const [, , project, assetId, maxDimension, crf, frameRate] = commandArgs;
    let reportedProxyPercent = -1;
    const proxy = await runWithInterrupt(
      (signal) =>
        createAssetProxyAsync(resolve(project), assetId, {
          ...(maxDimension ? { maxDimension: Number(maxDimension) } : {}),
          ...(crf ? { crf: Number(crf) } : {}),
          ...(frameRate ? { frameRate: normalizeFrameRate(frameRate) } : {}),
          signal,
          onProgress(event) {
            if (event.stage === 'proxy-generation' && event.phase === 'progress') {
              const percent = Math.floor(event.percent);
              if (percent > reportedProxyPercent) {
                reportedProxyPercent = percent;
                process.stderr.write(`Proxy encoding: ${percent}%\n`);
              }
            } else if (event.phase === 'started') {
              process.stderr.write(`${event.stage}: started\n`);
            } else if (event.phase === 'completed') {
              process.stderr.write(`${event.stage}: complete\n`);
            } else if (event.phase === 'skipped') {
              process.stderr.write(`${event.stage}: skipped (${event.reason})\n`);
            }
          },
        }),
      'Proxy generation',
    );
    console.log(JSON.stringify(proxy, null, 2));
    return;
  }
  if (command === 'asset' && commandArgs[0] === 'preview' && (commandArgs.length === 3 || commandArgs.length === 4)) {
    const [, project, assetId, optionsPath] = commandArgs;
    const options = optionsPath ? readJson(resolve(optionsPath)) : {};
    const reportedPreviewProgress = new Map();
    const preview = await runWithInterrupt(
      (signal) =>
        generateAssetPreview(resolve(project), assetId, {
          ...options,
          signal,
          onProgress(event) {
            const stageName = event.stage === 'preview' ? '' : event.stage.replace('preview-', '');
            const label = `Asset preview${stageName ? ` ${stageName}` : ''}`;
            if (event.phase === 'progress' && Number.isFinite(event.percent)) {
              const percent = Math.floor(event.percent);
              if (percent > (reportedPreviewProgress.get(event.stage) ?? -1)) {
                reportedPreviewProgress.set(event.stage, percent);
                process.stderr.write(`${label}: ${percent}%\n`);
              }
            } else if (event.phase === 'started') {
              process.stderr.write(`${label}: started\n`);
            } else if (event.phase === 'completed') {
              process.stderr.write(`${label}: complete\n`);
            } else if (event.phase === 'skipped') {
              process.stderr.write(`${label}: skipped (${event.reason})\n`);
            } else if (event.phase === 'failed') {
              process.stderr.write(`${label}: failed\n`);
            }
          },
        }),
      'Asset preview',
    );
    console.log(JSON.stringify(preview, null, 2));
    return;
  }
  if (command === 'probe' && commandArgs.length === 1) {
    const media = await runWithInterrupt(
      (signal) => probeMediaAsync(commandArgs[0], { requireVideo: false, signal }),
      'Media probe',
    );
    console.log(JSON.stringify(media, null, 2));
    return;
  }
  if (command === 'media' && commandArgs[0] === 'support' && commandArgs.length === 2) {
    const report = await runWithInterrupt(
      (signal) => inspectMediaCompatibility(commandArgs[1], { signal }),
      'Media support inspection',
    );
    console.log(JSON.stringify(report, null, 2));
    if (!report.compatible) process.exitCode = 1;
    return;
  }
  if (command === 'sfx' && commandArgs.length >= 3 && commandArgs.length <= 4) {
    const [mediaPath, cuesPath, outputPath, optionsPath] = commandArgs;
    const cueFile = resolve(cuesPath);
    const result = mixSfx(
      mediaPath,
      resolveSfxCuePaths(readJson(cueFile), cueFile),
      outputPath,
      optionsPath ? readJson(resolve(optionsPath)) : {},
    );
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'apply-edl' && commandArgs.length >= 3 && commandArgs.length <= 4) {
    const [mediaPath, edlPath, outputPath, optionsPath] = commandArgs;
    const options = optionsPath ? readJson(resolve(optionsPath)) : {};
    const result = renderCuts(mediaPath, readJson(resolve(edlPath)), outputPath, options);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'plan-silence' && commandArgs.length === 2) {
    const [transcriptPath, outputPath] = commandArgs;
    writeNewFile(resolve(outputPath), planSilenceCuts(readJson(resolve(transcriptPath))));
    console.log(`Wrote ${resolve(outputPath)}`);
    return;
  }
  if (command === 'detect-silence' && commandArgs.length >= 2 && commandArgs.length <= 3) {
    const [mediaPath, outputPath, optionsPath] = commandArgs;
    writeNewFile(
      resolve(outputPath),
      detectAcousticSilence(resolve(mediaPath), optionsPath ? readJson(resolve(optionsPath)) : {}),
    );
    console.log(`Wrote ${resolve(outputPath)}`);
    return;
  }
  if (command === 'analyze' && commandArgs.length >= 3 && commandArgs.length <= 4) {
    const [mediaPath, providerPath, outputPath, optionsPath] = commandArgs;
    const providerModule = await import(pathToFileURL(resolve(providerPath)).href);
    const provider = providerModule.default ?? providerModule.mediaAnalysisProvider ?? providerModule.provider;
    const result = await analyzeMediaWithProvider(resolve(mediaPath), provider, {
      ...(optionsPath ? { providerOptions: readJson(resolve(optionsPath)) } : {}),
    });
    writeNewFile(resolve(outputPath), result);
    console.log(`Wrote ${resolve(outputPath)}`);
    return;
  }
  if (command === 'detect-scenes' && commandArgs.length >= 2 && commandArgs.length <= 3) {
    const [mediaPath, outputPath, optionsPath] = commandArgs;
    const result = await runWithInterrupt(
      (signal) =>
        detectSceneChangesAsync(resolve(mediaPath), {
          ...(optionsPath ? readJson(resolve(optionsPath)) : {}),
          signal,
        }),
      'Scene detection',
    );
    writeNewFile(resolve(outputPath), result);
    console.log(`Wrote ${resolve(outputPath)} (review required)`);
    return;
  }
  if (command === 'scene-review' && commandArgs.length >= 2 && commandArgs.length <= 3) {
    const [mediaPath, outputDirectory, optionsPath] = commandArgs;
    const result = await runWithInterrupt(
      (signal) =>
        createSceneReviewPackAsync(resolve(mediaPath), resolve(outputDirectory), {
          ...(optionsPath ? readJson(resolve(optionsPath)) : {}),
          signal,
          onProgress(event) {
            if (event.phase === 'progress' && Number.isFinite(event.percent)) {
              process.stderr.write(
                `Scene thumbnails: ${Math.floor(event.percent)}% (${event.completed}/${event.total})\n`,
              );
            } else if (event.phase === 'started') {
              process.stderr.write(`${event.stage}: started\n`);
            } else if (event.phase === 'completed') {
              process.stderr.write(`${event.stage}: complete\n`);
            } else if (event.phase === 'failed') {
              process.stderr.write(`${event.stage}: failed\n`);
            }
          },
        }),
      'Scene review pack generation',
    );
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'analysis-to-edl' && commandArgs.length >= 2 && commandArgs.length <= 3) {
    const [analysisPath, outputPath, optionsPath] = commandArgs;
    const result = readJson(resolve(analysisPath));
    writeNewFile(
      resolve(outputPath),
      mediaAnalysisToEdl(result.analysis ?? result, optionsPath ? readJson(resolve(optionsPath)) : {}),
    );
    console.log(`Wrote ${resolve(outputPath)} (review required)`);
    return;
  }
  if (command === 'approve-edl' && commandArgs.length === 2) {
    const [candidatePath, outputPath] = commandArgs;
    writeNewFile(resolve(outputPath), approveEdl(readJson(resolve(candidatePath))));
    console.log(`Wrote ${resolve(outputPath)} (approved)`);
    return;
  }
  if (command === 'transcript' && commandArgs[0] === 'correct' && commandArgs.length === 4) {
    const [, transcriptPath, correctionsPath, outputPath] = commandArgs;
    writeNewFile(
      resolve(outputPath),
      applyTranscriptCorrections(readJson(resolve(transcriptPath)), readJson(resolve(correctionsPath))),
    );
    console.log(`Wrote ${resolve(outputPath)}`);
    return;
  }
  if (command === 'transcript' && commandArgs[0] === 'export' && commandArgs.length === 4) {
    const [, transcriptPath, format, outputPath] = commandArgs;
    writeNewTextFile(resolve(outputPath), formatSubtitleText(readJson(resolve(transcriptPath)), format));
    console.log(`Wrote ${resolve(outputPath)}`);
    return;
  }
  if (command === 'mistake-candidates' && commandArgs.length === 1) {
    console.log(JSON.stringify(findMistakeCandidates(readJson(resolve(commandArgs[0]))), null, 2));
    return;
  }
  if (command === 'lint' && commandArgs.length === 1) {
    lintProject(commandArgs[0]);
    return;
  }
  if (command === 'preview' && commandArgs.length === 1) {
    previewProject(commandArgs[0]);
    return;
  }
  if (command === 'render' && commandArgs.length >= 1 && commandArgs.length <= 4) {
    const [projectPath, outputPath, quality = 'draft', optionsPath] = commandArgs;
    const options = optionsPath ? readJson(resolve(optionsPath)) : {};
    console.log(
      JSON.stringify(
        await runWithInterrupt((signal) =>
          renderProjectAsync(projectPath, outputPath, quality, { ...options, signal }),
        ),
        null,
        2,
      ),
    );
    return;
  }
  if (command === 'transcribe' && commandArgs.length >= 2 && commandArgs.length <= 4) {
    const [projectPath, mediaPath, model, language] = commandArgs;
    console.log(JSON.stringify(transcribeProject(projectPath, mediaPath, { model, language }), null, 2));
    return;
  }
  if (command === 'qa' && commandArgs[0] === 'flicker' && commandArgs.length >= 2 && commandArgs.length <= 3) {
    const [, mediaPath, optionsPath] = commandArgs;
    const options = optionsPath ? readJson(resolve(optionsPath)) : {};
    const report = await runWithInterrupt(
      (signal) => inspectRegionFlicker(resolve(mediaPath), { ...options, signal }),
      'Flicker inspection',
    );
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
    return;
  }
  if (command === 'qa' && commandArgs[0] === 'safe-zone' && commandArgs.length >= 2 && commandArgs.length <= 3) {
    const [, inputPath, optionsPath] = commandArgs;
    const report = inspectRegionSafeZone(
      readJson(resolve(inputPath)),
      optionsPath ? readJson(resolve(optionsPath)) : {},
    );
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
    return;
  }
  if (command === 'qa' && commandArgs[0] === 'layout' && commandArgs.length === 3) {
    const [, timelinePath, optionsPath] = commandArgs;
    const report = inspectCanvasLayout(readJson(resolve(timelinePath)), readJson(resolve(optionsPath)));
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
    return;
  }
  if (command === 'qa' && commandArgs[0] === 'proof' && commandArgs.length >= 5 && commandArgs.length <= 6) {
    const [, projectPath, timelinePath, outputPath, optionsPath, beforePath] = commandArgs;
    const report = await runWithInterrupt(
      (signal) =>
        createFrameProof(projectPath, readJson(resolve(timelinePath)), outputPath, readJson(resolve(optionsPath)), {
          ...(beforePath ? { before: readJson(resolve(beforePath)) } : {}),
          signal,
        }),
      'Frame proof',
    );
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
    return;
  }
  if (command === 'qa' && commandArgs[0] === 'audio' && commandArgs.length >= 2 && commandArgs.length <= 3) {
    const [, mediaPath, targetsPath] = commandArgs;
    const report = await runWithInterrupt(
      (signal) =>
        inspectAudioQuality(resolve(mediaPath), {
          ...(targetsPath ? { targets: readJson(resolve(targetsPath)) } : {}),
          signal,
        }),
      'Audio quality inspection',
    );
    console.log(JSON.stringify(report, null, 2));
    if (report.passed === false) process.exitCode = 1;
    return;
  }
  if (command === 'import-transcript' && commandArgs.length === 3) {
    const [projectPath, mediaPath, transcriptPath] = commandArgs;
    console.log(JSON.stringify(importProjectTranscript(projectPath, mediaPath, transcriptPath), null, 2));
    return;
  }
  throw new Error(`Usage: aivee
  project create <slug> [WIDTHxHEIGHT] [fps] [durationSeconds] [--fit <contain|cover|fill>] [--background-color <hex|transparent>]
  project save <project-directory> <new-package.aivee> | project open <package.aivee> <new-slug> [projects-directory]
  template export <project> <template-directory> [slots.json] [render-settings.json] | template inspect|validate <template-directory> | template instantiate <template-directory> <slug> [inputs.json] [projects-directory] | template compose <manifest.json> <output-template>
  project create <slug> --preset <name> [fps] [durationSeconds] [--fit <contain|cover|fill>] [--background-color <hex|transparent>]
  studio setup <studio-id> [--home <aivee-home>]
  studio project create <studio-id> <slug> [--home <aivee-home>] [canvas options]
  presets list | probe <media> | media support <media>
  asset inspect <project> <modelAssetId>
  asset register <project> <media> [assetId] | asset register-many <project> <media>...
  asset unregister <project> <asset-id>
  asset verify <project>
  asset relink <project> <assetId> <replacement-media>
  asset proxy create <project> <assetId> [maxDimension] [crf] [frameRate]
  edit <project> <assetId> <transcript.json> <approved-edl.json> [output.mp4] [draft|standard|high]
  timeline create <project> [output.json|durationSeconds] [durationSeconds] | timeline validate <timeline.json> [project] | timeline inspect <timeline.json> [query.json [project]] | timeline preview-edit <timeline.json> <operation.json> [--plan] [project] | timeline resolve-cues|plan-cues <timeline.json> <cues.json> <project> | timeline plan-broll <timeline.json> <scene-review.json> <asset-id> <video-track-id> <placements.json> [new-plan.json] | timeline plan-reach <timeline.json> <request.json> [project] | timeline plan-motion <timeline.json> <request.json> <project> | timeline apply-plan <timeline.json> <review-plan.json> | timeline edit <timeline.json> <operation.json> <new-timeline.json> [project]
  timeline project-edit <timeline.json> <operation.json> [history-limit] | timeline undo|redo <timeline.json> | timeline history <timeline.json> [show|reset [limit]]
  timeline export-otio <project> <timeline.json> <new-output.otio>
  timeline import-otio <project> <input.otio> <new-timeline.json>
  timeline captions <transcript.json> <new-track.json> [options.json]
  timeline from-edl <approved-edl.json> <assetId> <new-timeline.json> [options.json]
  timeline render <project> <timeline.json> [output.mp4] [draft|standard|high]
  timeline render-range <project> <timeline.json> <start-seconds> <end-seconds> <output.mp4> [draft|standard|high] [options.json]
  transcribe <project> <media> [model] [language] | import-transcript <project> <media> <transcript>
  plan-silence <transcript.json> <new-edl.json> | detect-silence <media> <new-edl.json> [options.json]
  analyze <media> <provider-module.mjs> <new-analysis.json> [provider-options.json]
  detect-scenes <media> <new-analysis.json> [options.json]
  scene-review <media> <new-output-directory> [options.json]
  qa proof <project> <timeline.json> <output-directory> <options.json> [before-timeline.json]
  qa flicker <media> [options.json] | qa safe-zone <timeline.json|boxes.json> [options.json] | qa layout <timeline.json> <options.json> | qa audio <media> [targets.json]
  analysis-to-edl <analysis.json> <review-required-edl.json> [options.json]
  approve-edl <reviewed-edl.json> <new-approved-edl.json>
  mistake-candidates <transcript.json> | transcript correct <transcript.json> <corrections.json> <new-transcript.json>
  transcript export <transcript.json> <srt|vtt> <new-subtitles-file>
  apply-edl <media> <approved-edl.json> <output.mp4|output.m4a|output.wav> [options.json] | retime <transcript.json> <approved-edl.json> <new-output.json>
  sfx <media> <cues.json> <output.mp4|output.m4a|output.wav> [options.json]
  asset preview <project> <asset-id> [options.json] |
  scene init|inspect|validate <project> <id> | doctor --webgl [--json]
  timeline preview <project> <timeline.json> <startSeconds> <endSeconds> <output.mp4> [options.json]
  lint <project> | preview <project> | render <project> [output.mp4|output.webm|output.mov|output.gif] [draft|standard|high]`);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
