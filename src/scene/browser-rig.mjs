// Serialized with the native scene capture adapter. Each occurrence receives new pivots.
export function createBrowserRig(THREE, scene, definition, bindControl, rootPosition = [0, 0, 0]) {
  const joints = new Map();
  const expected = new Map();
  const pending = [...definition.joints];
  while (pending.length) {
    const remaining = [];
    for (const joint of pending) {
      const parent = joint.parent === null ? scene : joints.get(joint.parent);
      if (!parent) {
        remaining.push(joint);
        continue;
      }
      const pivot = new THREE.Group();
      pivot.name = `aivee-rig-${joint.id}`;
      pivot.position.fromArray(joint.offset);
      pivot.quaternion.fromArray(joint.restQuaternion);
      pivot.scale.set(1, 1, 1);
      parent.add(pivot);
      joints.set(joint.id, pivot);
      expected.set(joint.id, {
        parent,
        position: joint.parent === null ? [...rootPosition] : [...joint.offset],
      });
      bindControl(joint.id, pivot);
    }
    if (remaining.length === pending.length)
      throw new TypeError(`Rig hierarchy has an unavailable parent: ${remaining.map(({ id }) => id).join(', ')}.`);
    pending.length = 0;
    pending.push(...remaining);
  }
  for (const landmark of definition.landmarks) {
    const marker = new THREE.Object3D();
    marker.name = landmark.id;
    marker.position.fromArray(landmark.point);
    joints.get(landmark.joint).add(marker);
  }
  function assertIntegrity(checkRootPosition = false) {
    const rootId = definition.joints.find(({ parent }) => parent === null)?.id;
    if (scene.scale.x !== 1 || scene.scale.y !== 1 || scene.scale.z !== 1)
      throw new TypeError('Rig parent scene must keep unit scale.');
    for (const [id, pivot] of joints) {
      const { parent, position } = expected.get(id);
      if (
        pivot.parent !== parent ||
        ((id !== rootId || checkRootPosition) &&
          (pivot.position.x !== position[0] || pivot.position.y !== position[1] || pivot.position.z !== position[2])) ||
        pivot.scale.x !== 1 ||
        pivot.scale.y !== 1 ||
        pivot.scale.z !== 1
      )
        throw new TypeError(`Rig joint ${id} changed its authored parent, offset, or unit scale.`);
    }
  }
  function attach(jointId, object) {
    const pivot = joints.get(jointId);
    if (!pivot) throw new TypeError(`Unknown rig joint ${jointId}.`);
    if (!(object instanceof THREE.Object3D) || object.parent)
      throw new TypeError(`Rig attachment for ${jointId} must be a distinct, unattached Three.js Object3D.`);
    let unsupportedSkin = false;
    object.traverse((node) => {
      if (node.isBone || node.isSkinnedMesh) unsupportedSkin = true;
    });
    if (unsupportedSkin) throw new TypeError('Rig attachments cannot contain a skinned GLB hierarchy.');
    pivot.add(object);
    return object;
  }
  assertIntegrity();
  return Object.freeze({
    id: definition.id,
    appearanceId: definition.appearanceId,
    materials: definition.materials,
    expressions: definition.expressions,
    attach,
    assertIntegrity,
  });
}
