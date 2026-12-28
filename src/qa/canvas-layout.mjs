import { frameRateNumber } from '../media/frame-rate.mjs';
import { frameToSeconds } from '../media/frame-time.mjs';
import { sampleVisualProperty, sampleVisualPropertyFromBase } from '../timeline/keyframes.mjs';
import { createCanvasLayout, snapCanvasBounds } from '../timeline/layout.mjs';
import { validateTimeline } from '../timeline/validate.mjs';
import {
  CANVAS_LAYOUT_LIMITS,
  CANVAS_LAYOUT_PREFLIGHT_RULES,
  CANVAS_LAYOUT_STATIC_RULES,
} from './canvas-layout-limits.mjs';
import { axisAlignedBounds } from './frame-rect.mjs';

const CONSTRAINT_KEYS = new Set([
  'type',
  'clipIds',
  'exceptions',
  'axis',
  'edge',
  'horizontal',
  'vertical',
  'sampleTimes',
  'projectFrames',
  'tolerancePixels',
  'severity',
  'minPixels',
  'minFrames',
  'maxPixelsPerFrame',
  'expectedCuts',
  'intentionalOverlap',
]);

/** Inspect explicitly constrained timeline objects without changing the timeline. */
export function inspectCanvasLayout(timeline, options = {}) {
  validateTimeline(timeline);
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new TypeError('Canvas layout QA options must be an object.');
  for (const key of Object.keys(options))
    if (!['layout', 'constraints'].includes(key))
      throw new TypeError(`Canvas layout QA has unsupported option ${key}.`);
  if (!Array.isArray(options.constraints) || options.constraints.length === 0)
    throw new TypeError('Canvas layout QA constraints must be a non-empty array.');
  const layout = createCanvasLayout({
    ...(options.layout ?? {}),
    width: timeline.project.width,
    height: timeline.project.height,
  });
  const clips = new Map();
  for (const track of timeline.tracks) {
    if (track.kind === 'audio') continue;
    for (const clip of track.clips) {
      clips.set(clip.id, clips.has(clip.id) ? null : { clip, track });
    }
  }
  const diagnostics = [];
  const projectFrameSamples = [];
  let incomplete = false;
  let preflightSamples = 0;
  options.constraints.forEach((constraint, index) => {
    validateConstraint(constraint, index, clips, timeline.project);
    const excluded = new Set(constraint.exceptions ?? []);
    const selected = constraint.clipIds.filter((id) => !excluded.has(id)).map((id) => ({ id, ...clips.get(id) }));
    const minimumSelected = minimumClipsFor(constraint.type);
    const preflight = CANVAS_LAYOUT_PREFLIGHT_RULES.includes(constraint.type);
    if (preflight) {
      preflightSamples += constraint.projectFrames.length * Math.max(1, selected.length);
      if (preflightSamples > CANVAS_LAYOUT_LIMITS.maxPreflightClipFrameSamples)
        throw new TypeError('Canvas layout preflight exceeds 18000 clip-frame samples.');
    }
    if (selected.length > 0 && selected.length < minimumSelected) {
      throw new TypeError(`Canvas layout constraint ${index} has too few non-exempt clip ids.`);
    }
    if (constraint.projectFrames !== undefined) {
      let checked = false;
      const cuts = new Set(constraint.expectedCuts ?? []);
      for (const projectFrame of constraint.projectFrames) {
        const time = frameToSeconds(projectFrame, timeline.project.fps);
        const active = selected.filter((subject) => activeAt(subject, projectFrame, timeline.project.fps));
        const applicable =
          constraint.type === 'motion' && !cuts.has(projectFrame)
            ? active.filter((subject) => projectFrame > 0 && activeAt(subject, projectFrame - 1, timeline.project.fps))
            : active;
        const sample = { constraintIndex: index, projectFrame, timeSeconds: time, clipIds: active.map(({ id }) => id) };
        if (applicable.length < minimumSelected) {
          projectFrameSamples.push({ ...sample, status: 'not-applicable' });
          continue;
        }
        if (
          (constraint.type === 'overlap' && constraint.intentionalOverlap === true) ||
          (constraint.type === 'motion' && cuts.has(projectFrame))
        ) {
          checked = true;
          projectFrameSamples.push({
            ...sample,
            status: 'exempt',
            reason: constraint.type === 'motion' ? 'expected-cut' : 'intentional-overlap',
          });
          continue;
        }
        const unsupportedClipIds = applicable
          .filter(({ clip }) => clip.composition || clip.scene3d)
          .map(({ id }) => id);
        if (unsupportedClipIds.length > 0) {
          incomplete = true;
          projectFrameSamples.push({ ...sample, status: 'unsupported', unsupportedClipIds });
          continue;
        }
        checked = true;
        const sampled = applicable.map((subject) => ({
          ...subject,
          bounds: boundsAt(
            subject.track,
            subject.clip,
            Math.max(0, time - subject.clip.timelineStart),
            sampleVisualPropertyFromBase,
          ),
        }));
        const findings = [];
        if (preflight) {
          inspectPreflight(sampled, constraint, timeline.project, projectFrame, findings);
        } else {
          inspectConstraint(sampled, constraint, index, layout, timeline.project, null, findings);
        }
        diagnostics.push(
          ...findings.map((finding) => ({
            ...finding,
            ...(preflight ? { constraintIndex: index, severity: constraint.severity ?? 'error' } : {}),
            projectFrame,
            timeSeconds: time,
          })),
        );
        projectFrameSamples.push({ ...sample, status: 'checked', passed: findings.length === 0 });
      }
      if (!checked) incomplete = true;
      return;
    }
    for (const time of constraint.sampleTimes ?? [null]) {
      const sampled = selected.map((subject) => ({ ...subject, bounds: boundsAt(subject.track, subject.clip, time) }));
      inspectConstraint(sampled, constraint, index, layout, timeline.project, time, diagnostics);
    }
  });
  return {
    schemaVersion: 1,
    kind: 'canvas-layout',
    passed: diagnostics.some(({ severity }) => severity !== 'warning') ? false : incomplete ? null : true,
    frame: { width: timeline.project.width, height: timeline.project.height },
    layout,
    diagnostics,
    ...(projectFrameSamples.length === 0 ? {} : { projectFrameSamples }),
  };
}

function inspectConstraint(sampled, constraint, index, layout, frame, time, diagnostics) {
  if (constraint.type === 'grid') inspectGrid(sampled, constraint, index, layout, time, diagnostics);
  if (constraint.type === 'align') inspectAlignment(sampled, constraint, index, frame, time, diagnostics);
  if (constraint.type === 'distribution') inspectDistribution(sampled, constraint, index, frame, time, diagnostics);
}

function activeAt({ track, clip }, frame, fps) {
  if (track.visible === false || clip.enabled === false) return false;
  const rate = frameRateNumber(fps);
  // Match safe-zone QA's half-open rendered frame span.
  const start = Math.ceil(clip.timelineStart * rate - 1e-9);
  const end = Math.ceil((clip.timelineStart + clip.durationSeconds) * rate - 1e-9);
  if (frame < start || frame >= end) return false;
  const localTime = Math.max(0, frameToSeconds(frame, fps) - clip.timelineStart);
  return sampleVisualPropertyFromBase(clip.keyframes, 'opacity', localTime, 1) > 0;
}

function minimumClipsFor(type) {
  if (['grid', 'bounds', 'short-lived', 'motion'].includes(type)) return 1;
  return type === 'distribution' ? 3 : 2;
}

function inspectPreflight(subjects, rule, project, frame, findings) {
  const rects = subjects.map(({ id, clip, bounds }) => {
    const localTime = Math.max(0, frameToSeconds(frame, project.fps) - clip.timelineStart);
    return {
      clipId: id,
      rect: pixelRect(bounds, project, sampleVisualPropertyFromBase(clip.keyframes, 'rotationDegrees', localTime, 0)),
    };
  });
  if (rule.type === 'overlap' || rule.type === 'spacing') {
    const [{ rect: a }, { rect: b }] = rects;
    const gapX = Math.max(a.x, b.x) - Math.min(a.right, b.right);
    const gapY = Math.max(a.y, b.y) - Math.min(a.bottom, b.bottom);
    const tolerance = rule.tolerancePixels ?? 1;
    if (rule.type === 'overlap' && gapX < -tolerance && gapY < -tolerance)
      findings.push({ code: 'overlap', layers: rects, overlapPixels: { width: -gapX, height: -gapY } });
    if (rule.type === 'spacing') {
      const gapPixels = rule.axis === 'horizontal' ? gapX : gapY;
      if (gapPixels + tolerance < rule.minPixels)
        findings.push({ code: 'insufficient-spacing', layers: rects, gapPixels, minimumPixels: rule.minPixels });
    }
    return;
  }
  for (let index = 0; index < subjects.length; index++) {
    const subject = subjects[index];
    const layer = rects[index];
    if (rule.type === 'bounds') {
      const { rect } = layer;
      const padding = rule.minPixels ?? 0;
      const marginPixels = {
        left: rect.x,
        top: rect.y,
        right: project.width - rect.right,
        bottom: project.height - rect.bottom,
      };
      const tolerance = rule.tolerancePixels ?? 1;
      if (rect.right <= rect.x || rect.bottom <= rect.y) findings.push({ code: 'empty-bounds', ...layer });
      else if (Object.values(marginPixels).some((margin) => margin < -tolerance))
        findings.push({ code: 'canvas-overflow', ...layer, marginPixels });
      else if (Object.values(marginPixels).some((margin) => margin + tolerance < padding))
        findings.push({ code: 'insufficient-padding', ...layer, marginPixels, minimumPixels: padding });
    }
    if (rule.type === 'motion') {
      const priorTime = Math.max(0, frameToSeconds(frame - 1, project.fps) - subject.clip.timelineStart);
      const previous = pixelRect(
        boundsAt(subject.track, subject.clip, priorTime, sampleVisualPropertyFromBase),
        project,
        sampleVisualPropertyFromBase(subject.clip.keyframes, 'rotationDegrees', priorTime, 0),
      );
      const deltaPixels = Math.max(...Object.keys(previous).map((edge) => Math.abs(previous[edge] - layer.rect[edge])));
      if (deltaPixels > rule.maxPixelsPerFrame)
        findings.push({
          code: 'motion-discontinuity',
          ...layer,
          previousFrame: frame - 1,
          deltaPixels,
          maximumPixels: rule.maxPixelsPerFrame,
        });
    }
    if (rule.type === 'short-lived' && (frame === 0 || !activeAt(subject, frame - 1, project.fps))) {
      let spanFrames = 1;
      const frameCount = Math.round(project.durationSeconds * frameRateNumber(project.fps));
      while (
        spanFrames < rule.minFrames &&
        frame + spanFrames < frameCount &&
        activeAt(subject, frame + spanFrames, project.fps)
      )
        spanFrames++;
      if (spanFrames < rule.minFrames)
        findings.push({
          code: 'short-lived-layer',
          ...layer,
          endFrameExclusive: frame + spanFrames,
          spanFrames,
          minimumFrames: rule.minFrames,
        });
    }
  }
}

function pixelRect(bounds, { width, height }, rotationDegrees) {
  const {
    x,
    y,
    width: w,
    height: h,
  } = axisAlignedBounds(
    { x: bounds.x * width, y: bounds.y * height, width: bounds.width * width, height: bounds.height * height },
    rotationDegrees,
  );
  return { x, y, right: x + w, bottom: y + h };
}

function validateConstraint(constraint, index, clips, project) {
  if (!constraint || typeof constraint !== 'object' || Array.isArray(constraint))
    throw new TypeError(`Canvas layout constraint ${index} must be an object.`);
  for (const key of Object.keys(constraint))
    if (!CONSTRAINT_KEYS.has(key))
      throw new TypeError(`Canvas layout constraint ${index} has unsupported field ${key}.`);
  if (!CANVAS_LAYOUT_STATIC_RULES.includes(constraint.type) && !CANVAS_LAYOUT_PREFLIGHT_RULES.includes(constraint.type))
    throw new TypeError(`Canvas layout constraint ${index} has unknown type.`);
  const minimumClips = minimumClipsFor(constraint.type);
  if (
    !Array.isArray(constraint.clipIds) ||
    constraint.clipIds.length < minimumClips ||
    constraint.clipIds.some((id) => typeof id !== 'string') ||
    new Set(constraint.clipIds).size !== constraint.clipIds.length
  ) {
    throw new TypeError(`Canvas layout constraint ${index} clipIds must contain unique clip ids.`);
  }
  if (
    constraint.exceptions !== undefined &&
    (!Array.isArray(constraint.exceptions) || constraint.exceptions.some((id) => !constraint.clipIds.includes(id)))
  ) {
    throw new TypeError(`Canvas layout constraint ${index} exceptions must be selected clip ids.`);
  }
  for (const id of constraint.clipIds) {
    const clip = clips.get(id);
    if (clip === undefined)
      throw new TypeError(`Canvas layout constraint ${index} references unknown visual clip ${id}.`);
    if (clip === null && !constraint.exceptions?.includes(id))
      throw new TypeError(`Canvas layout QA clip id ${id} is ambiguous.`);
  }
  if (
    constraint.sampleTimes !== undefined &&
    (!Array.isArray(constraint.sampleTimes) ||
      constraint.sampleTimes.length === 0 ||
      constraint.sampleTimes.some(
        (time) =>
          !Number.isFinite(time) ||
          time < 0 ||
          constraint.clipIds
            .filter((id) => !constraint.exceptions?.includes(id))
            .some((id) => time > clips.get(id).clip.durationSeconds),
      ))
  ) {
    throw new TypeError(`Canvas layout constraint ${index} sampleTimes must fit every selected clip duration.`);
  }
  if (constraint.projectFrames !== undefined) {
    const frameCount = Math.round(project.durationSeconds * frameRateNumber(project.fps));
    if (constraint.sampleTimes !== undefined)
      throw new TypeError(`Canvas layout constraint ${index} cannot combine projectFrames and sampleTimes.`);
    if (
      !Array.isArray(constraint.projectFrames) ||
      constraint.projectFrames.length === 0 ||
      constraint.projectFrames.length > CANVAS_LAYOUT_LIMITS.maxProjectFramesPerConstraint ||
      new Set(constraint.projectFrames).size !== constraint.projectFrames.length ||
      constraint.projectFrames.some((frame) => !Number.isSafeInteger(frame) || frame < 0 || frame >= frameCount)
    ) {
      throw new TypeError(
        `Canvas layout constraint ${index} projectFrames must contain 1–18000 unique in-range frames.`,
      );
    }
  }
  if (
    constraint.tolerancePixels !== undefined &&
    (!Number.isFinite(constraint.tolerancePixels) || constraint.tolerancePixels < 0)
  ) {
    throw new TypeError(`Canvas layout constraint ${index} tolerancePixels must be non-negative.`);
  }
  if (CANVAS_LAYOUT_PREFLIGHT_RULES.includes(constraint.type)) {
    validatePreflight(constraint, project, index);
    return;
  }
  for (const key of ['severity', 'minPixels', 'minFrames', 'maxPixelsPerFrame', 'expectedCuts', 'intentionalOverlap']) {
    if (constraint[key] !== undefined) throw new TypeError(`Canvas layout constraint ${index} cannot use ${key}.`);
  }
  if (constraint.type === 'grid') {
    if (constraint.horizontal !== undefined && !['left', 'center', 'right'].includes(constraint.horizontal))
      throw new TypeError(`Canvas layout constraint ${index} horizontal anchor is invalid.`);
    if (constraint.vertical !== undefined && !['top', 'center', 'bottom'].includes(constraint.vertical))
      throw new TypeError(`Canvas layout constraint ${index} vertical anchor is invalid.`);
  } else if (constraint.axis !== 'horizontal' && constraint.axis !== 'vertical') {
    throw new TypeError(`Canvas layout constraint ${index} axis must be horizontal or vertical.`);
  }
  if (constraint.type === 'align') {
    const edges = constraint.axis === 'horizontal' ? ['left', 'center', 'right'] : ['top', 'center', 'bottom'];
    if (!edges.includes(constraint.edge))
      throw new TypeError(`Canvas layout constraint ${index} edge is invalid for its axis.`);
  }
}

function validatePreflight(rule, project, index) {
  const { type } = rule;
  const specificKeys = {
    bounds: ['minPixels', 'tolerancePixels'],
    overlap: ['tolerancePixels', 'intentionalOverlap'],
    spacing: ['axis', 'minPixels', 'tolerancePixels'],
    'short-lived': ['minFrames'],
    motion: ['maxPixelsPerFrame', 'expectedCuts'],
  };
  const allowed = new Set(['type', 'clipIds', 'exceptions', 'projectFrames', 'severity', ...specificKeys[type]]);
  const invalid = (field) => new TypeError(`Canvas layout constraint ${index} has invalid ${field} for ${type}.`);
  for (const key of Object.keys(rule)) if (!allowed.has(key)) throw invalid(key);
  if (!rule.projectFrames) throw invalid('projectFrames');
  if (!['error', 'warning'].includes(rule.severity ?? 'error')) throw invalid('severity');
  if (['overlap', 'spacing'].includes(type) && (rule.clipIds.length !== 2 || rule.exceptions?.length))
    throw invalid('clipIds (expected one pair without exceptions)');
  if (type === 'spacing' && !['horizontal', 'vertical'].includes(rule.axis)) throw invalid('axis');
  if ((type === 'spacing' || rule.minPixels !== undefined) && (!Number.isFinite(rule.minPixels) || rule.minPixels < 0))
    throw invalid('minPixels');
  if (type === 'motion' && (!Number.isFinite(rule.maxPixelsPerFrame) || rule.maxPixelsPerFrame <= 0))
    throw invalid('maxPixelsPerFrame');
  if (
    type === 'short-lived' &&
    (!Number.isSafeInteger(rule.minFrames) ||
      rule.minFrames < CANVAS_LAYOUT_LIMITS.minShortLivedThresholdFrames ||
      rule.minFrames > CANVAS_LAYOUT_LIMITS.maxShortLivedThresholdFrames)
  )
    throw invalid('minFrames (expected 2–120)');
  if (rule.intentionalOverlap !== undefined && typeof rule.intentionalOverlap !== 'boolean')
    throw invalid('intentionalOverlap');
  if (rule.expectedCuts !== undefined) {
    const frameCount = Math.round(project.durationSeconds * frameRateNumber(project.fps));
    if (
      !Array.isArray(rule.expectedCuts) ||
      rule.expectedCuts.length > CANVAS_LAYOUT_LIMITS.maxProjectFramesPerConstraint ||
      rule.expectedCuts.some((frame) => !Number.isSafeInteger(frame) || frame < 1 || frame >= frameCount)
    )
      throw invalid('expectedCuts');
  }
}

function inspectGrid(subjects, constraint, index, layout, time, diagnostics) {
  for (const subject of subjects) {
    let snapped;
    try {
      snapped = snapCanvasBounds(subject.bounds, layout, {
        horizontal: constraint.horizontal ?? 'left',
        vertical: constraint.vertical ?? 'top',
      });
    } catch (error) {
      diagnostics.push({
        code: 'no-grid-guide',
        constraintIndex: index,
        clipId: subject.id,
        ...(time === null ? {} : { sampleTime: time }),
        message: error.message,
      });
      continue;
    }
    const dx = (snapped.x - subject.bounds.x) * layout.width;
    const dy = (snapped.y - subject.bounds.y) * layout.height;
    const tolerance = constraint.tolerancePixels ?? 1;
    if (Math.abs(dx) > tolerance)
      diagnostics.push(makeDiagnostic('off-grid-x', index, subject, time, dx, 0, tolerance));
    if (Math.abs(dy) > tolerance)
      diagnostics.push(makeDiagnostic('off-grid-y', index, subject, time, dy, 0, tolerance));
  }
}

function inspectAlignment(subjects, constraint, index, frame, time, diagnostics) {
  const axis = constraint.axis === 'horizontal' ? 'x' : 'y';
  const dimension = constraint.axis === 'horizontal' ? 'width' : 'height';
  const anchor =
    constraint.edge === 'center' ? 0.5 : constraint.edge === 'right' || constraint.edge === 'bottom' ? 1 : 0;
  const values = subjects.map((subject) => subject.bounds[axis] + subject.bounds[dimension] * anchor);
  const expected = values[0];
  const scale = constraint.axis === 'horizontal' ? frame.width : frame.height;
  subjects.slice(1).forEach((subject, offset) => {
    const delta = (values[offset + 1] - expected) * scale;
    if (Math.abs(delta) > (constraint.tolerancePixels ?? 1))
      diagnostics.push(makeDiagnostic('misaligned', index, subject, time, delta, 0, constraint.tolerancePixels ?? 1));
  });
}

function inspectDistribution(subjects, constraint, index, frame, time, diagnostics) {
  const axis = constraint.axis === 'horizontal' ? 'x' : 'y';
  const dimension = constraint.axis === 'horizontal' ? 'width' : 'height';
  const scale = constraint.axis === 'horizontal' ? frame.width : frame.height;
  const ordered = [...subjects].sort((a, b) => a.bounds[axis] - b.bounds[axis]);
  const gaps = ordered
    .slice(1)
    .map((subject, i) => subject.bounds[axis] - ordered[i].bounds[axis] - ordered[i].bounds[dimension]);
  const expected = gaps[0];
  ordered.slice(2).forEach((subject, offset) => {
    const delta = (gaps[offset + 1] - expected) * scale;
    if (Math.abs(delta) > (constraint.tolerancePixels ?? 1))
      diagnostics.push(
        makeDiagnostic('unequal-spacing', index, subject, time, delta, 0, constraint.tolerancePixels ?? 1),
      );
  });
}

function boundsAt(track, clip, time, sample = sampleVisualProperty) {
  const defaults =
    track.kind === 'overlay' && typeof clip.text === 'string'
      ? { x: clip.x ?? 0.08, y: clip.y ?? 0.76, width: clip.width ?? 0.84, height: clip.height ?? 0.16 }
      : { x: clip.x ?? 0, y: clip.y ?? 0, width: clip.width ?? 1, height: clip.height ?? 1 };
  if (time === null || !clip.keyframes) return defaults;
  return Object.fromEntries(
    Object.keys(defaults).map((property) => [property, sample(clip.keyframes, property, time, defaults[property])]),
  );
}

function makeDiagnostic(code, constraintIndex, subject, time, delta, expected, tolerance) {
  return {
    code,
    constraintIndex,
    clipId: subject.id,
    ...(time === null ? {} : { sampleTime: time }),
    deltaPixels: delta,
    expectedPixels: expected,
    tolerancePixels: tolerance,
  };
}
