const limit = 100;

// 保存节点的局部值，避免从检查器显示的角度和舍入后的小数还原。
function snapshot(node) {
  return {
    position: node.position.clone(),
    scaling: node.scaling.clone(),
    rotation: (node.rotationQuaternion ?? node.rotation).clone(),
  };
}

function sameRotation(a, b) {
  if (a.w === undefined || b.w === undefined)
    return a.w === b.w && a.equalsWithEpsilon(b, 1e-12);
  // q 和 -q 表示同一朝向。
  return a.equalsWithEpsilon(b, 1e-12) || a.equalsWithEpsilon(b.scale(-1), 1e-12);
}

function restore(node, values) {
  if (values.position) node.position.copyFrom(values.position);
  if (values.scaling) node.scaling.copyFrom(values.scaling);
  if (!values.rotation) return;
  if (values.rotation.w === undefined) {
    node.rotationQuaternion = null;
    node.rotation.copyFrom(values.rotation);
  } else if (node.rotationQuaternion) node.rotationQuaternion.copyFrom(values.rotation);
  else node.rotationQuaternion = values.rotation.clone();
}

export function createTransformHistory() {
  const entries = [];
  let cursor = 0, pending = null;

  function begin(node) {
    pending = { node, before: snapshot(node) };
  }

  function commit(didEdit = true) {
    if (!pending) return false;
    const { node, before } = pending;
    pending = null;
    if (!didEdit) return false;
    const after = snapshot(node);
    // 只回放本次改变的属性，保留其他属性此后的动画状态。
    for (const key of Object.keys(before)) {
      const same = key === 'rotation' ? sameRotation(before[key], after[key])
        : before[key].equals(after[key]);
      if (same) {
        delete before[key];
        delete after[key];
      }
    }
    if (!Object.keys(before).length) return false;
    entries.length = cursor;
    entries.push({ node, before, after });
    if (entries.length > limit) entries.shift();
    cursor = entries.length;
    return true;
  }

  function step(redo) {
    const entry = entries[redo ? cursor : cursor - 1];
    if (!entry || pending) return null;
    restore(entry.node, redo ? entry.after : entry.before);
    cursor += redo ? 1 : -1;
    return entry.node;
  }

  return {
    begin, commit, step,
    state: () => ({ canUndo: cursor > 0, canRedo: cursor < entries.length }),
    clear() {
      pending = null;
      entries.length = cursor = 0;
    },
  };
}
