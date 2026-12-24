const LAYOUT_KEYS = new Set(['width', 'height', 'columns', 'rows', 'spacingX', 'spacingY', 'margin', 'gutter']);

/** Build pixel-space grid guides for any canvas size without changing a project. */
export function createCanvasLayout(options) {
  assertPlainObject(options, 'Canvas layout');
  for (const key of Object.keys(options))
    if (!LAYOUT_KEYS.has(key)) throw new TypeError(`Canvas layout has unsupported field ${key}.`);
  const { width, height } = options;
  if (!positiveInteger(width) || !positiveInteger(height))
    throw new TypeError('Canvas layout width and height must be positive integers.');
  const margin = normalizeInsets(options.margin ?? 0, 'margin');
  const gutter = normalizePair(options.gutter ?? 0, 'gutter');
  const innerWidth = width - margin.left - margin.right;
  const innerHeight = height - margin.top - margin.bottom;
  if (innerWidth <= 0 || innerHeight <= 0)
    throw new TypeError('Canvas layout margins must leave positive usable canvas area.');
  const horizontal = resolveAxis(innerWidth, gutter.x, options.columns, options.spacingX, 'columns', 'spacingX');
  const vertical = resolveAxis(innerHeight, gutter.y, options.rows, options.spacingY, 'rows', 'spacingY');
  return {
    width,
    height,
    columns: horizontal.count,
    rows: vertical.count,
    cellWidth: horizontal.cell,
    cellHeight: vertical.cell,
    margin,
    gutter,
    guides: {
      x: guides(margin.left, horizontal.cell, gutter.x, horizontal.count),
      y: guides(margin.top, vertical.cell, gutter.y, vertical.count),
    },
  };
}

/** Snap a normalized canvas rectangle by the requested edge/center anchors. */
export function snapCanvasBounds(bounds, layout, { horizontal = 'left', vertical = 'top' } = {}) {
  validateBounds(bounds);
  validateLayout(layout);
  if (!['left', 'center', 'right'].includes(horizontal))
    throw new TypeError('Horizontal snap anchor must be left, center, or right.');
  if (!['top', 'center', 'bottom'].includes(vertical))
    throw new TypeError('Vertical snap anchor must be top, center, or bottom.');
  const x = bounds.x * layout.width;
  const y = bounds.y * layout.height;
  const width = bounds.width * layout.width;
  const height = bounds.height * layout.height;
  const targetX = anchorValue(x, width, horizontal);
  const targetY = anchorValue(y, height, vertical);
  const snappedX = nearest(
    layout.guides.x.filter((guide) => x + guide - targetX >= 0 && x + width + guide - targetX <= layout.width),
    targetX,
  );
  const snappedY = nearest(
    layout.guides.y.filter((guide) => y + guide - targetY >= 0 && y + height + guide - targetY <= layout.height),
    targetY,
  );
  const next = {
    ...bounds,
    x: (x + snappedX - targetX) / layout.width,
    y: (y + snappedY - targetY) / layout.height,
  };
  validateBounds(next);
  return next;
}

/** Align objects to the shared outer edge or center of their group. */
export function alignCanvasBounds(bounds, { horizontal, vertical } = {}) {
  const items = normalizeBoundsList(bounds, 1);
  if (horizontal !== undefined && !['left', 'center', 'right'].includes(horizontal))
    throw new TypeError('Horizontal alignment must be left, center, or right.');
  if (vertical !== undefined && !['top', 'center', 'bottom'].includes(vertical))
    throw new TypeError('Vertical alignment must be top, center, or bottom.');
  const left = Math.min(...items.map((item) => item.bounds.x));
  const top = Math.min(...items.map((item) => item.bounds.y));
  const right = Math.max(...items.map((item) => item.bounds.x + item.bounds.width));
  const bottom = Math.max(...items.map((item) => item.bounds.y + item.bounds.height));
  const centerX = (left + right) / 2;
  const centerY = (top + bottom) / 2;
  return items.map(({ item, bounds: rect }) => ({
    ...item,
    ...(horizontal === undefined
      ? {}
      : { x: horizontal === 'left' ? left : horizontal === 'right' ? right - rect.width : centerX - rect.width / 2 }),
    ...(vertical === undefined
      ? {}
      : { y: vertical === 'top' ? top : vertical === 'bottom' ? bottom - rect.height : centerY - rect.height / 2 }),
  }));
}

/** Evenly space objects between the first and last object's outer edges. */
export function distributeCanvasBounds(bounds, axis) {
  const items = normalizeBoundsList(bounds, 3);
  if (!['horizontal', 'vertical'].includes(axis))
    throw new TypeError('Distribution axis must be horizontal or vertical.');
  const key = axis === 'horizontal' ? 'x' : 'y';
  const size = axis === 'horizontal' ? 'width' : 'height';
  const ordered = [...items].sort((a, b) => a.bounds[key] - b.bounds[key]);
  const first = ordered[0].bounds[key];
  const last = ordered.at(-1).bounds[key] + ordered.at(-1).bounds[size];
  const occupied = ordered.reduce((sum, entry) => sum + entry.bounds[size], 0);
  const gap = (last - first - occupied) / (ordered.length - 1);
  if (gap < 0) throw new TypeError('Canvas objects overlap on the distribution axis.');
  let cursor = first;
  const positions = new Map();
  for (const entry of ordered) {
    positions.set(entry, cursor);
    cursor += entry.bounds[size] + gap;
  }
  return items.map((entry) => ({ ...entry.item, [key]: positions.get(entry) }));
}

function resolveAxis(inner, gutter, countValue, spacingValue, countName, spacingName) {
  if (countValue !== undefined && spacingValue !== undefined)
    throw new TypeError(`Specify ${countName} or ${spacingName}, not both.`);
  if (countValue !== undefined) {
    if (!positiveInteger(countValue)) throw new TypeError(`Canvas layout ${countName} must be a positive integer.`);
    const cell = (inner - gutter * (countValue - 1)) / countValue;
    if (!Number.isFinite(cell) || cell <= 0)
      throw new TypeError(`Canvas layout ${countName} and gutter leave no usable cell.`);
    return { count: countValue, cell };
  }
  if (spacingValue !== undefined) {
    if (!Number.isFinite(spacingValue) || spacingValue <= 0)
      throw new TypeError(`Canvas layout ${spacingName} must be positive.`);
    const count = Math.floor((inner + gutter) / (spacingValue + gutter));
    if (count < 1) throw new TypeError(`Canvas layout ${spacingName} does not fit within the usable canvas.`);
    return { count, cell: spacingValue };
  }
  return { count: 1, cell: inner };
}

function normalizeInsets(value, label) {
  if (typeof value === 'number') value = { left: value, right: value, top: value, bottom: value };
  assertPlainObject(value, `Canvas layout ${label}`);
  for (const key of Object.keys(value))
    if (!['left', 'right', 'top', 'bottom'].includes(key))
      throw new TypeError(`Canvas layout ${label} has unsupported field ${key}.`);
  const result = { left: value.left ?? 0, right: value.right ?? 0, top: value.top ?? 0, bottom: value.bottom ?? 0 };
  if (!Object.values(result).every((item) => Number.isFinite(item) && item >= 0))
    throw new TypeError(`Canvas layout ${label} values must be finite and non-negative.`);
  return result;
}

function normalizePair(value, label) {
  if (typeof value === 'number') value = { x: value, y: value };
  assertPlainObject(value, `Canvas layout ${label}`);
  for (const key of Object.keys(value))
    if (!['x', 'y'].includes(key)) throw new TypeError(`Canvas layout ${label} has unsupported field ${key}.`);
  const result = { x: value.x ?? 0, y: value.y ?? 0 };
  if (!Object.values(result).every((item) => Number.isFinite(item) && item >= 0))
    throw new TypeError(`Canvas layout ${label} values must be finite and non-negative.`);
  return result;
}

function guides(start, cell, gutter, count) {
  const result = [];
  for (let index = 0; index < count; index++) result.push(start + index * (cell + gutter));
  result.push(start + count * cell + (count - 1) * gutter);
  return result;
}

function nearest(values, value) {
  if (values.length === 0) throw new TypeError('No canvas layout guide can snap these bounds inside the canvas.');
  return values.reduce(
    (best, candidate) => (Math.abs(candidate - value) < Math.abs(best - value) ? candidate : best),
    values[0],
  );
}

function anchorValue(start, size, anchor) {
  return anchor === 'center' ? start + size / 2 : anchor === 'right' || anchor === 'bottom' ? start + size : start;
}

function normalizeBoundsList(items, minimum) {
  if (!Array.isArray(items) || items.length < minimum)
    throw new TypeError(`Canvas bounds must contain at least ${minimum} object${minimum === 1 ? '' : 's'}.`);
  return items.map((item) => {
    assertPlainObject(item, 'Canvas object');
    validateBounds(item);
    return { item, bounds: item };
  });
}

function validateBounds(bounds) {
  if (
    !bounds ||
    typeof bounds !== 'object' ||
    Array.isArray(bounds) ||
    !['x', 'y', 'width', 'height'].every((key) => Number.isFinite(bounds[key])) ||
    bounds.width <= 0 ||
    bounds.height <= 0 ||
    bounds.x < 0 ||
    bounds.y < 0 ||
    bounds.x + bounds.width > 1 ||
    bounds.y + bounds.height > 1
  ) {
    throw new TypeError('Canvas bounds must be finite normalized x/y/width/height within 0..1.');
  }
}

function validateLayout(layout) {
  if (
    !layout ||
    !positiveInteger(layout.width) ||
    !positiveInteger(layout.height) ||
    !Array.isArray(layout.guides?.x) ||
    !Array.isArray(layout.guides?.y) ||
    layout.guides.x.length < 2 ||
    layout.guides.y.length < 2
  ) {
    throw new TypeError('Canvas layout must come from createCanvasLayout().');
  }
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function assertPlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} must be an object.`);
}
