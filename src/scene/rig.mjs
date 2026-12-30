const limits = { joints: 64, landmarks: 32, materialSlots: 16, appearances: 16, expressions: 16 };
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const unitQuaternion = (value) =>
  Array.isArray(value) &&
  value.length === 4 &&
  value.every(Number.isFinite) &&
  Math.abs(Math.hypot(...value) - 1) <= 1e-5;
const vector = (value) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
const identifier = (value) => typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(value);

/** Validate a bounded, project-local articulated rig definition. */
export function validateSceneRig(rig, label = 'scene rig') {
  const fail = (message) => {
    throw new TypeError(`${label}: ${message}`);
  };
  if (
    !isRecord(rig) ||
    Object.keys(rig).some(
      (key) =>
        !['schemaVersion', 'id', 'joints', 'landmarks', 'materialSlots', 'appearances', 'expressions'].includes(key),
    ) ||
    rig.schemaVersion !== 1 ||
    !identifier(rig.id)
  )
    fail('expected a v1 rig with known fields.');
  if (Buffer.byteLength(JSON.stringify(rig)) > 64 * 1024) fail('must not exceed 65536 bytes.');
  const bounded = (name, value) => {
    if (!Array.isArray(value) || value.length > limits[name])
      fail(`${name} must be an array with at most ${limits[name]} entries.`);
  };
  bounded('joints', rig.joints);
  bounded('landmarks', rig.landmarks);
  bounded('materialSlots', rig.materialSlots);
  bounded('appearances', rig.appearances);
  bounded('expressions', rig.expressions);
  if (rig.appearances.length === 0) fail('must define at least one appearance preset.');
  const joints = new Map();
  for (const joint of rig.joints) {
    if (
      !isRecord(joint) ||
      Object.keys(joint).some((key) => !['id', 'parent', 'offset', 'restQuaternion'].includes(key)) ||
      !identifier(joint.id) ||
      joints.has(joint.id) ||
      (joint.parent !== null && !identifier(joint.parent)) ||
      !vector(joint.offset) ||
      !unitQuaternion(joint.restQuaternion)
    )
      fail('each joint needs a unique id, valid parent, finite offset, and unit restQuaternion.');
    if (joint.parent !== null && Math.hypot(...joint.offset) <= 1e-8) fail(`joint ${joint.id} has a zero-length link.`);
    joints.set(joint.id, joint);
  }
  if ([...joints.values()].filter(({ parent }) => parent === null).length !== 1)
    fail('must have exactly one root joint.');
  const root = [...joints.values()].find(({ parent }) => parent === null);
  if (root.offset.some((value) => value !== 0)) fail('root joint offset must be [0, 0, 0].');
  for (const joint of joints.values())
    if (joint.parent !== null && !joints.has(joint.parent))
      fail(`joint ${joint.id} references missing parent ${joint.parent}.`);
  for (const joint of joints.values()) {
    const seen = new Set();
    let current = joint;
    while (current.parent !== null) {
      if (seen.has(current.id)) fail(`joint hierarchy contains a cycle at ${current.id}.`);
      seen.add(current.id);
      current = joints.get(current.parent);
    }
  }
  const slots = new Set(rig.materialSlots);
  if (slots.size !== rig.materialSlots.length || rig.materialSlots.some((slot) => !identifier(slot)))
    fail('materialSlots must be unique strings.');
  const appearances = new Map();
  for (const appearance of rig.appearances) {
    if (
      !isRecord(appearance) ||
      Object.keys(appearance).some((key) => !['id', 'materials'].includes(key)) ||
      !identifier(appearance.id) ||
      appearances.has(appearance.id) ||
      !isRecord(appearance.materials) ||
      Object.keys(appearance.materials).length !== slots.size ||
      [...slots].some((slot) => !/^#[0-9a-f]{6}$/i.test(appearance.materials[slot] ?? '')) ||
      Object.keys(appearance.materials).some((slot) => !slots.has(slot))
    )
      fail('each appearance must uniquely and completely define six-digit colors for all material slots.');
    appearances.set(appearance.id, appearance);
  }
  const landmarkIds = new Set();
  for (const landmark of rig.landmarks)
    if (
      !isRecord(landmark) ||
      Object.keys(landmark).some((key) => !['id', 'joint', 'point'].includes(key)) ||
      !identifier(landmark.id) ||
      landmarkIds.has(landmark.id) ||
      !joints.has(landmark.joint) ||
      !vector(landmark.point)
    )
      fail('landmarks must have unique ids, known joints, and finite local points.');
    else landmarkIds.add(landmark.id);
  if (new Set(rig.expressions).size !== rig.expressions.length || rig.expressions.some((name) => !identifier(name)))
    fail('expressions must be unique strings.');
  return {
    ...rig,
    joints: rig.joints.map((joint) => ({ ...joint })),
    appearances: rig.appearances.map((item) => ({ ...item, materials: { ...item.materials } })),
  };
}

/** Resolve a validated rig against scene parameters without mutating either input. */
export function resolveSceneRig(rig, descriptor, parameters) {
  const definition = validateSceneRig(rig);
  const appearanceId = parameters.appearance ?? definition.appearances[0]?.id;
  const appearance = definition.appearances.find(({ id }) => id === appearanceId);
  if (!appearance) throw new TypeError(`Unknown rig appearance: ${appearanceId}.`);
  for (const expression of definition.expressions)
    if (descriptor.parameters?.[expression]?.type !== 'number')
      throw new TypeError(`Rig expression ${expression} must name a declared numeric scene parameter.`);
  return Object.freeze({
    id: definition.id,
    appearanceId,
    materials: Object.freeze({ ...appearance.materials }),
    expressions: Object.freeze(Object.fromEntries(definition.expressions.map((name) => [name, parameters[name]]))),
    joints: definition.joints.map((joint) => ({ ...joint, length: Math.hypot(...joint.offset) })),
    landmarks: definition.landmarks,
  });
}
