import { frameRateNumber } from '../media/frame-rate.mjs';
import { frameToSeconds } from '../media/frame-time.mjs';
import { sampleVisualProperty } from '../timeline/keyframes.mjs';
import { createCanvasLayout, snapCanvasBounds } from '../timeline/layout.mjs';
import { validateTimeline } from '../timeline/validate.mjs';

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
  options.constraints.forEach((constraint, index) => {
    validateConstraint(constraint, index, clips, timeline.project);
    const excluded = new Set(constraint.exceptions ?? []);
    const selected = constraint.clipIds.filter((id) => !excluded.has(id)).map((id) => ({ id, ...clips.get(id) }));
    const minimumSelected = constraint.type === 'grid' ? 1 : constraint.type === 'distribution' ? 3 : 2;
    if (selected.length > 0 && selected.length < minimumSelected) {
      throw new TypeError(`Canvas layout constraint ${index} has too few non-exempt clip ids.`);
    }
    if (constraint.projectFrames !== undefined) {
      let checked = false;
      for (const projectFrame of constraint.projectFrames) {
        const time = frameToSeconds(projectFrame, timeline.project.fps);
        const active = selected.filter((subject) => activeAt(subject, projectFrame, timeline.project.fps));
        const sample = { constraintIndex: index, projectFrame, timeSeconds: time, clipIds: active.map(({ id }) => id) };
        if (active.length < minimumSelected) {
          projectFrameSamples.push({ ...sample, status: 'not-applicable' });
          continue;
        }
        const unsupportedClipIds = active.filter(({ clip }) => clip.composition || clip.scene3d).map(({ id }) => id);
        if (unsupportedClipIds.length > 0) {
          incomplete = true;
          projectFrameSamples.push({ ...sample, status: 'unsupported', unsupportedClipIds });
          continue;
        }
        checked = true;
        const sampled = active.map((subject) => ({
          ...subject,
          bounds: boundsAt(subject.track, subject.clip, Math.max(0, time - subject.clip.timelineStart)),
        }));
        const findings = [];
        inspectConstraint(sampled, constraint, index, layout, timeline.project, null, findings);
        diagnostics.push(...findings.map((finding) => ({ ...finding, projectFrame, timeSeconds: time })));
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
    passed: diagnostics.length > 0 ? false : incomplete ? null : true,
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
  return sampleVisualProperty(clip.keyframes, 'opacity', localTime, 1) > 0;
}

function validateConstraint(constraint, index, clips, project) {
  if (!constraint || typeof constraint !== 'object' || Array.isArray(constraint))
    throw new TypeError(`Canvas layout constraint ${index} must be an object.`);
  for (const key of Object.keys(constraint))
    if (!CONSTRAINT_KEYS.has(key))
      throw new TypeError(`Canvas layout constraint ${index} has unsupported field ${key}.`);
  if (!['grid', 'align', 'distribution'].includes(constraint.type))
    throw new TypeError(`Canvas layout constraint ${index} type must be grid, align, or distribution.`);
  const minimumClips = constraint.type === 'grid' ? 1 : constraint.type === 'distribution' ? 3 : 2;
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
      constraint.projectFrames.length > 18000 ||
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

function boundsAt(track, clip, time) {
  const defaults =
    track.kind === 'overlay' && typeof clip.text === 'string'
      ? { x: clip.x ?? 0.08, y: clip.y ?? 0.76, width: clip.width ?? 0.84, height: clip.height ?? 0.16 }
      : { x: clip.x ?? 0, y: clip.y ?? 0, width: clip.width ?? 1, height: clip.height ?? 1 };
  if (time === null || !clip.keyframes) return defaults;
  return Object.fromEntries(
    Object.keys(defaults).map((property) => [
      property,
      sampleVisualProperty(clip.keyframes, property, time, defaults[property]),
    ]),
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
