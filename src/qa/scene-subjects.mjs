import { frameRateNumber } from '../media/frame-rate.mjs';
import { assertRectInsideFrame, resolveFrameRect } from './frame-rect.mjs';

/** @typedef {{ id: string, object: string, point: [number, number, number] }} SceneSubjectLandmark */
/** @typedef {{ id: string, anchor?: string, widthPx?: number, heightPx?: number, rect?: object, mask?: { minRGB: [number, number, number], maxRGB: [number, number, number], alphaThreshold?: number }, minPixels?: number }} SceneSubjectRegion */
/** @typedef {{ schemaVersion: 1, trackId: string, clipId: string, landmarks: SceneSubjectLandmark[], regions: SceneSubjectRegion[], checks: object[], frames?: number[], expectedEvidenceSha256?: string }} SceneSubjectsRequest */

const REQUEST_KEYS = new Set([
  'schemaVersion',
  'trackId',
  'clipId',
  'landmarks',
  'regions',
  'checks',
  'frames',
  'expectedEvidenceSha256',
]);
const LANDMARK_KEYS = new Set(['id', 'object', 'point']);
const REGION_KEYS = new Set(['id', 'anchor', 'widthPx', 'heightPx', 'rect', 'mask', 'minPixels']);
const MASK_KEYS = new Set(['minRGB', 'maxRGB', 'alphaThreshold']);
const CHECK_KEYS = new Set(['id', 'type', 'region', 'reference', 'min', 'max', 'minPixels', 'inside', 'frames']);
const ID = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;

function fail(message) {
  throw new TypeError(`sceneSubjects ${message}`);
}
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object.`);
}
function only(value, allowed, label) {
  object(value, label);
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(`${label} has unknown field "${key}".`);
}
function identifier(value, label) {
  if (typeof value !== 'string' || !ID.test(value)) fail(`${label} must be a stable identifier.`);
}
function finiteVector(value, length, label, integer = false) {
  if (
    !Array.isArray(value) ||
    value.length !== length ||
    value.some((n) => !Number.isFinite(n) || (integer && !Number.isInteger(n)))
  )
    fail(`${label} must contain ${length} finite ${integer ? 'integers' : 'numbers'}.`);
}
function unique(items, label) {
  const seen = new Set();
  for (const item of items) {
    if (seen.has(item.id)) fail(`${label} id "${item.id}" is duplicated.`);
    seen.add(item.id);
  }
  return seen;
}

/** Validate the strict opt-in decoded-pixel subject request. */
export function validateSceneSubjects(timeline, request, selectedFrames) {
  only(request, REQUEST_KEYS, 'request');
  if (!Array.isArray(selectedFrames)) fail('selected frame context must be an array.');
  if (request.schemaVersion !== 1) fail('schemaVersion must be 1.');
  identifier(request.trackId, 'trackId');
  identifier(request.clipId, 'clipId');
  const tracks = timeline.tracks.filter((track) => track.id === request.trackId);
  const clips = tracks.length === 1 ? tracks[0].clips.filter((clip) => clip.id === request.clipId) : [];
  if (clips.length !== 1 || !clips[0].scene3d) fail('trackId and clipId must select one scene3d occurrence.');
  const clip = clips[0];
  const fps = frameRateNumber(timeline.project.fps);
  const start = Math.ceil(clip.timelineStart * fps - 1e-8);
  const end = Math.ceil((clip.timelineStart + clip.durationSeconds) * fps - 1e-8);
  if (!Array.isArray(request.landmarks) || request.landmarks.length < 1 || request.landmarks.length > 32)
    fail('landmarks must contain 1–32 entries.');
  for (const [i, item] of request.landmarks.entries()) {
    only(item, LANDMARK_KEYS, `landmarks[${i}]`);
    identifier(item.id, `landmarks[${i}].id`);
    identifier(item.object, `landmarks[${i}].object`);
    finiteVector(item.point, 3, `landmarks[${i}].point`);
  }
  const landmarkIds = unique(request.landmarks, 'landmark');
  if (!Array.isArray(request.regions) || request.regions.length < 1 || request.regions.length > 16)
    fail('regions must contain 1–16 entries.');
  for (const [i, region] of request.regions.entries()) {
    only(region, REGION_KEYS, `regions[${i}]`);
    identifier(region.id, `regions[${i}].id`);
    if (region.rect !== undefined) {
      if (region.anchor !== undefined || region.widthPx !== undefined || region.heightPx !== undefined)
        fail(`regions[${i}] rect cannot be combined with anchor dimensions.`);
      const rect = resolveFrameRect(region.rect, timeline.project.width, timeline.project.height);
      assertRectInsideFrame(rect, timeline.project.width, timeline.project.height, `regions[${i}].rect`);
    } else if (
      !landmarkIds.has(region.anchor) ||
      !Number.isSafeInteger(region.widthPx) ||
      region.widthPx < 1 ||
      !Number.isSafeInteger(region.heightPx) ||
      region.heightPx < 1
    )
      fail(`regions[${i}] requires a known anchor and positive integer widthPx/heightPx, or rect.`);
    if (region.widthPx * region.heightPx > 1_000_000) fail(`regions[${i}] exceeds one million pixels.`);
    if (region.minPixels !== undefined && (!Number.isSafeInteger(region.minPixels) || region.minPixels < 0))
      fail(`regions[${i}].minPixels must be a nonnegative integer.`);
    if (region.mask !== undefined) {
      only(region.mask, MASK_KEYS, `regions[${i}].mask`);
      for (const key of ['minRGB', 'maxRGB']) {
        finiteVector(region.mask[key], 3, `regions[${i}].mask.${key}`, true);
        if (region.mask[key].some((n) => n < 0 || n > 255)) fail(`regions[${i}].mask.${key} values must be bytes.`);
      }
      if (region.mask.minRGB.some((n, j) => n > region.mask.maxRGB[j]))
        fail(`regions[${i}].mask minimum exceeds maximum.`);
      if (
        region.mask.alphaThreshold !== undefined &&
        (!Number.isInteger(region.mask.alphaThreshold) ||
          region.mask.alphaThreshold < 0 ||
          region.mask.alphaThreshold > 255)
      )
        fail(`regions[${i}].mask.alphaThreshold must be a byte.`);
    }
  }
  const regionIds = unique(request.regions, 'region');
  if (
    request.frames !== undefined &&
    (!Array.isArray(request.frames) ||
      !request.frames.length ||
      new Set(request.frames).size !== request.frames.length ||
      request.frames.some((f) => !Number.isSafeInteger(f) || !selectedFrames.includes(f)))
  )
    fail('frames must contain unique selected project frames.');
  const requestedFrames = request.frames ?? selectedFrames.filter((frame) => frame >= start && frame < end);
  if (!requestedFrames.length) fail('at least one selected frame must fall inside the occurrence.');
  if (!Array.isArray(request.checks) || request.checks.length < 1 || request.checks.length > 32)
    fail('checks must contain 1–32 entries.');
  unique(request.checks, 'check');
  for (const [i, check] of request.checks.entries()) {
    only(check, CHECK_KEYS, `checks[${i}]`);
    identifier(check.id, `checks[${i}].id`);
    if (
      !['visibility', 'aspect-ratio', 'framing', 'luminance', 'luminance-ratio', 'luminance-difference'].includes(
        check.type,
      )
    )
      fail(`checks[${i}].type is unsupported.`);
    const fieldsByType = {
      visibility: ['id', 'type', 'region', 'minPixels', 'frames'],
      'aspect-ratio': ['id', 'type', 'region', 'min', 'max', 'frames'],
      framing: ['id', 'type', 'region', 'inside', 'frames'],
      luminance: ['id', 'type', 'region', 'min', 'max', 'frames'],
      'luminance-ratio': ['id', 'type', 'region', 'reference', 'min', 'max', 'frames'],
      'luminance-difference': ['id', 'type', 'region', 'reference', 'min', 'max', 'frames'],
    };
    const allowedFields = new Set(fieldsByType[check.type]);
    for (const key of Object.keys(check))
      if (!allowedFields.has(key)) fail(`checks[${i}] field "${key}" does not apply to ${check.type}.`);
    if (!regionIds.has(check.region)) fail(`checks[${i}] names an unknown region.`);
    if (
      check.type === 'visibility' &&
      check.minPixels !== undefined &&
      (!Number.isSafeInteger(check.minPixels) || check.minPixels < 0)
    )
      fail(`checks[${i}].minPixels must be a nonnegative integer.`);
    if (
      ['visibility', 'aspect-ratio', 'framing'].includes(check.type) &&
      !request.regions.find((region) => region.id === check.region)?.mask
    )
      fail(`checks[${i}] requires a region foreground mask.`);
    if (
      ['aspect-ratio', 'luminance-ratio', 'luminance-difference'].includes(check.type) &&
      (!Number.isFinite(check.min) || check.min < 0)
    )
      fail(`checks[${i}].min must be finite and nonnegative.`);
    if (
      check.max !== undefined &&
      (!Number.isFinite(check.max) || check.max < 0 || (check.min !== undefined && check.max < check.min))
    )
      fail(`checks[${i}].max must be finite and at least min.`);
    if (check.type === 'framing') {
      const rect = resolveFrameRect(check.inside, timeline.project.width, timeline.project.height);
      assertRectInsideFrame(rect, timeline.project.width, timeline.project.height, `checks[${i}].inside`);
    }
    if (['luminance-ratio', 'luminance-difference'].includes(check.type) && !regionIds.has(check.reference))
      fail(`checks[${i}] names an unknown reference region.`);
    if (
      check.frames !== undefined &&
      (!Array.isArray(check.frames) ||
        !check.frames.length ||
        check.frames.some((f) => !Number.isSafeInteger(f) || !requestedFrames.includes(f) || f < start || f >= end))
    )
      fail(`checks[${i}].frames must be selected frames inside the occurrence.`);
  }
  const scope = requestedFrames;
  if (scope.some((frame) => frame < start || frame >= end))
    fail('requested frames must fall inside the selected occurrence.');
  if (request.expectedEvidenceSha256 !== undefined && !/^[a-f0-9]{64}$/.test(request.expectedEvidenceSha256))
    fail('expectedEvidenceSha256 must be a lowercase SHA-256 digest.');
  const pixels = request.regions.reduce(
    (sum, region) =>
      sum +
      (region.rect
        ? Math.ceil(resolveFrameRect(region.rect, timeline.project.width, timeline.project.height).width) *
          Math.ceil(resolveFrameRect(region.rect, timeline.project.width, timeline.project.height).height)
        : region.widthPx * region.heightPx),
    0,
  );
  if (pixels * requestedFrames.length > 16_000_000)
    fail('regions across selected frames exceed 16 million total analyzed pixels.');
  return { clip, occurrenceStart: start, occurrenceEnd: end, frames: scope };
}

function boundsRect(region, anchor, width, height) {
  if (region.rect) return resolveFrameRect(region.rect, width, height);
  const w = region.widthPx;
  const h = region.heightPx;
  return { x: Math.round(anchor.pixel[0] - w / 2), y: Math.round(anchor.pixel[1] - h / 2), width: w, height: h };
}
function luminance(r, g, b) {
  const linear = (c) => {
    const x = c / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return (0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)) * 100;
}
function projectWorld(point, sample, width, height) {
  const multiply = (matrix, vector) => {
    const out = [0, 0, 0, 0];
    for (let row = 0; row < 4; row++)
      out[row] =
        matrix[row] * vector[0] +
        matrix[row + 4] * vector[1] +
        matrix[row + 8] * vector[2] +
        matrix[row + 12] * vector[3];
    return out;
  };
  const view = multiply(sample.cameraView, [...point, 1]);
  const clip = multiply(sample.cameraProjection, view);
  if (!Number.isFinite(clip[3]) || Math.abs(clip[3]) < 1e-12) return undefined;
  const ndc = clip.slice(0, 3).map((value) => value / clip[3]);
  return { ndc, pixel: [((ndc[0] + 1) * width) / 2, ((1 - ndc[1]) * height) / 2] };
}
function within(pixel, mask) {
  return (
    pixel[3] >= (mask.alphaThreshold ?? 1) &&
    pixel[0] >= mask.minRGB[0] &&
    pixel[0] <= mask.maxRGB[0] &&
    pixel[1] >= mask.minRGB[1] &&
    pixel[1] <= mask.maxRGB[1] &&
    pixel[2] >= mask.minRGB[2] &&
    pixel[2] <= mask.maxRGB[2]
  );
}

/** Measure one region from a full-resolution RGBA frame. */
export function measureSubjectRegion(rgba, width, height, region, anchor) {
  if (!Buffer.isBuffer(rgba) && !(rgba instanceof Uint8Array))
    throw new TypeError('Decoded subject pixels must be bytes.');
  if (rgba.length !== width * height * 4)
    throw new TypeError('Decoded subject pixel byte count does not match canvas dimensions.');
  const rect = boundsRect(region, anchor, width, height);
  const left = Math.max(0, Math.floor(rect.x));
  const top = Math.max(0, Math.floor(rect.y));
  const right = Math.min(width, Math.ceil(rect.x + rect.width));
  const bottom = Math.min(height, Math.ceil(rect.y + rect.height));
  const roiWidth = Math.max(0, right - left);
  const roiHeight = Math.max(0, bottom - top);
  const foreground = new Uint8Array(roiWidth * roiHeight);
  for (let y = top; y < bottom; y++)
    for (let x = left; x < right; x++) {
      const i = (y * width + x) * 4;
      foreground[(y - top) * roiWidth + x - left] = region.mask
        ? rgba[i + 3] >= (region.mask.alphaThreshold ?? 1) &&
          rgba[i] >= region.mask.minRGB[0] &&
          rgba[i] <= region.mask.maxRGB[0] &&
          rgba[i + 1] >= region.mask.minRGB[1] &&
          rgba[i + 1] <= region.mask.maxRGB[1] &&
          rgba[i + 2] >= region.mask.minRGB[2] &&
          rgba[i + 2] <= region.mask.maxRGB[2]
          ? 1
          : 0
        : rgba[i + 3] > 0
          ? 1
          : 0;
    }
  const visited = new Uint8Array(foreground.length);
  const components = [];
  for (let seed = 0; seed < foreground.length; seed++) {
    if (!foreground[seed] || visited[seed]) continue;
    const queue = [seed];
    visited[seed] = 1;
    let head = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    let sum = 0;
    let sumX = 0;
    let sumY = 0;
    let containsAnchor = false;
    let touchesWindowEdge = false;
    while (head < queue.length) {
      const index = queue[head++];
      const x = left + (index % roiWidth);
      const y = top + Math.floor(index / roiWidth);
      sum++;
      sumX += x;
      sumY += y;
      touchesWindowEdge ||= x === left || x === right - 1 || y === top || y === bottom - 1;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      if (anchor && Math.round(anchor.pixel[0]) === x && Math.round(anchor.pixel[1]) === y) containsAnchor = true;
      for (const next of [index - 1, index + 1, index - roiWidth, index + roiWidth]) {
        if (next < 0 || next >= foreground.length || visited[next] || !foreground[next]) continue;
        if ((next === index - 1 || next === index + 1) && Math.floor(next / roiWidth) !== Math.floor(index / roiWidth))
          continue;
        visited[next] = 1;
        queue.push(next);
      }
    }
    components.push({
      count: sum,
      bounds: { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 },
      centroid: [sumX / sum, sumY / sum],
      containsAnchor,
      touchesWindowEdge,
    });
  }
  components.sort((a, b) => Number(b.containsAnchor) - Number(a.containsAnchor) || b.count - a.count);
  let ambiguous = false;
  if (components.length > 1 && !components[0].containsAnchor) {
    const [first, second] = components;
    const firstDistance = anchor
      ? Math.hypot(first.centroid[0] - anchor.pixel[0], first.centroid[1] - anchor.pixel[1])
      : 0;
    const secondDistance = anchor
      ? Math.hypot(second.centroid[0] - anchor.pixel[0], second.centroid[1] - anchor.pixel[1])
      : 0;
    ambiguous = first.count >= second.count * 0.8 && (!anchor || Math.abs(firstDistance - secondDistance) < 2);
  }
  const chosen = components.find((component) => component.containsAnchor) ?? components[0];
  const count = chosen?.count ?? 0;
  let sum = 0;
  const b = chosen?.bounds ?? null;
  if (chosen)
    for (let y = b.y; y < b.y + b.height; y++)
      for (let x = b.x; x < b.x + b.width; x++) {
        const i = (y * width + x) * 4;
        const selected = region.mask ? within(rgba.subarray(i, i + 4), region.mask) : rgba[i + 3] > 0;
        if (selected && foreground[(y - top) * roiWidth + x - left])
          sum += luminance(rgba[i], rgba[i + 1], rgba[i + 2]);
      }
  const windowClipped = rect.x < 0 || rect.y < 0 || rect.x + rect.width > width || rect.y + rect.height > height;
  const canvasEdge = b !== null && (b.x === 0 || b.y === 0 || b.x + b.width === width || b.y + b.height === height);
  const truncated = Boolean(region.mask && chosen?.touchesWindowEdge && !canvasEdge);
  return {
    id: region.id,
    rect,
    sampledPixels: roiWidth * roiHeight,
    pixelCount: count,
    componentCount: components.length,
    ambiguous,
    bounds: b,
    centroid: chosen?.centroid ?? null,
    aspectRatio: b ? b.width / b.height : null,
    meanLuminance: count ? sum / count : null,
    windowClipped,
    canvasEdge,
    truncated,
  };
}

/** Evaluate declarations against measured regions and return deterministic per-frame diagnostics. */
export function evaluateSceneSubjects(request, observations, decodedFrames, { width, height }) {
  const frames = [];
  let failed = false;
  let incomplete = false;
  for (const projectFrame of request.frames ?? decodedFrames.map((frame) => frame.projectFrame)) {
    const observation = observations.find((item) => item.projectFrame === projectFrame);
    const decoded = decodedFrames.find((item) => item.projectFrame === projectFrame);
    const frame = { projectFrame, sourceTimeSeconds: observation?.sourceTimeSeconds, checks: [], regions: [] };
    const points = new Map((observation?.points ?? []).map((point) => [point.id, point]));
    const measurements = new Map();
    if (!decoded?.rgba || !observation) {
      frame.status = 'unobservable';
      frame.reason = 'missing-frame-or-decoded-pixels';
      incomplete = true;
      frames.push(frame);
      continue;
    }
    for (const region of request.regions) {
      const point = region.anchor ? points.get(region.anchor) : undefined;
      const projected =
        point?.world && observation.cameraView && observation.cameraProjection
          ? projectWorld(point.world, observation, width, height)
          : undefined;
      let reason;
      if (region.anchor && !point) reason = 'missing-landmark-observation';
      else if (region.anchor && point?.reason) reason = point.reason;
      else if (region.anchor && !point?.visible) reason = 'hidden-ancestor';
      else if (region.anchor && point?.behindCamera) reason = 'behind-camera';
      else if (region.anchor && (point?.singular || point?.sheared || point?.mirrored))
        reason = 'unsupported-landmark-transform';
      else if (region.anchor && !point?.inFrustum) reason = 'outside-frustum';
      else if (region.anchor && !projected) reason = 'invalid-camera-projection';
      const anchor = reason ? undefined : projected;
      if (region.anchor && reason) {
        const item = { id: region.id, status: 'unobservable', reason };
        frame.regions.push(item);
        measurements.set(region.id, item);
        continue;
      }
      const measured = measureSubjectRegion(decoded.rgba, width, height, region, anchor);
      delete measured.pixels;
      const status = measured.windowClipped || measured.ambiguous || measured.truncated ? 'unobservable' : 'measured';
      const item = {
        ...measured,
        status,
        ...(measured.windowClipped
          ? { reason: 'region-window-clipped' }
          : measured.ambiguous
            ? { reason: 'ambiguous-foreground' }
            : measured.truncated
              ? { reason: 'foreground-component-truncated' }
              : {}),
      };
      frame.regions.push(item);
      measurements.set(region.id, item);
    }
    for (const check of request.checks) {
      if (check.frames && !check.frames.includes(projectFrame)) continue;
      const value = measurements.get(check.region);
      const result = { id: check.id, type: check.type, region: check.region, status: 'checked' };
      if (check.type === 'framing' && value?.canvasEdge) {
        result.passed = false;
        result.reason = 'foreground-at-canvas-edge';
        failed = true;
        frame.checks.push(result);
        continue;
      }
      if (value?.status !== 'measured') {
        result.status = 'unobservable';
        result.reason = value?.reason ?? 'region-unobservable';
        incomplete = true;
        frame.checks.push(result);
        continue;
      }
      const regionDef = request.regions.find((item) => item.id === check.region);
      if (check.type === 'visibility') {
        const threshold = check.minPixels ?? regionDef.minPixels ?? 1;
        result.measured = value.pixelCount;
        result.threshold = threshold;
        result.passed = value.pixelCount >= threshold;
      } else if (check.type === 'aspect-ratio') {
        if (!regionDef.mask || value.pixelCount === 0) {
          result.status = 'unobservable';
          result.reason = 'foreground-mask-required';
          incomplete = true;
        } else {
          result.measured = value.aspectRatio;
          result.min = check.min;
          if (check.max !== undefined) result.max = check.max;
          result.passed = value.aspectRatio >= check.min && (check.max === undefined || value.aspectRatio <= check.max);
        }
      } else if (check.type === 'framing') {
        const inside = resolveFrameRect(check.inside, width, height);
        result.bounds = value.bounds;
        result.inside = inside;
        result.passed =
          value.bounds !== null &&
          value.bounds.x >= inside.x &&
          value.bounds.y >= inside.y &&
          value.bounds.x + value.bounds.width <= inside.x + inside.width &&
          value.bounds.y + value.bounds.height <= inside.y + inside.height;
      } else if (check.type === 'luminance') {
        result.measured = value.meanLuminance;
        result.min = check.min ?? 0;
        result.passed =
          value.meanLuminance >= result.min && (check.max === undefined || value.meanLuminance <= check.max);
      } else {
        const reference = measurements.get(check.reference);
        if (reference?.status !== 'measured' || reference.meanLuminance === null) {
          result.status = 'unobservable';
          result.reason = 'reference-region-unobservable';
          incomplete = true;
        } else if (check.type === 'luminance-ratio' && reference.meanLuminance <= 1e-6) {
          result.status = 'unobservable';
          result.reason = 'reference-luminance-too-low';
          incomplete = true;
        } else {
          result.reference = check.reference;
          result.measured =
            check.type === 'luminance-ratio'
              ? value.meanLuminance / reference.meanLuminance
              : value.meanLuminance - reference.meanLuminance;
          result.min = check.min;
          result.passed = result.measured >= check.min && (check.max === undefined || result.measured <= check.max);
        }
      }
      if (result.passed === false) failed = true;
      frame.checks.push(result);
    }
    frame.status = 'measured';
    frames.push(frame);
  }
  const passed = failed ? false : incomplete ? null : true;
  const checks = request.checks.map((check) => {
    const expected = (request.frames ?? decodedFrames.map((frame) => frame.projectFrame)).filter(
      (projectFrame) => !check.frames || check.frames.includes(projectFrame),
    );
    const results = frames.flatMap((frame) =>
      frame.checks
        .filter((item) => item.id === check.id)
        .map((item) => ({ ...item, projectFrame: frame.projectFrame, sourceTimeSeconds: frame.sourceTimeSeconds })),
    );
    const violations = results.filter((item) => item.passed === false);
    const checked = results.filter((item) => item.status === 'checked');
    const measured = checked.filter((item) => Number.isFinite(item.measured));
    let worstFrame;
    for (const item of measured) {
      const score = Math.max(
        check.min === undefined ? 0 : check.min - item.measured,
        check.max === undefined ? 0 : item.measured - check.max,
        0,
      );
      if (
        !worstFrame ||
        score > worstFrame.score ||
        (score === worstFrame.score && item.projectFrame < worstFrame.projectFrame)
      )
        worstFrame = {
          projectFrame: item.projectFrame,
          sourceTimeSeconds: item.sourceTimeSeconds,
          measured: item.measured,
          score,
        };
    }
    return {
      id: check.id,
      type: check.type,
      expectedFrames: expected.length,
      checkedFrames: checked.length,
      unobservableFrames: expected.length - checked.length,
      passed: violations.length ? false : expected.length !== checked.length ? null : true,
      ...(violations[0]
        ? {
            firstFailure: {
              projectFrame: violations[0].projectFrame,
              sourceTimeSeconds: violations[0].sourceTimeSeconds,
              measured: violations[0].measured,
              reason: violations[0].reason,
            },
          }
        : {}),
      ...(worstFrame ? { worstFrame } : {}),
    };
  });
  return {
    schemaVersion: 1,
    evaluator: 'aivee-decoded-scene-subjects-v1',
    passed,
    checkedFrames: frames.length,
    checks,
    frames,
  };
}
