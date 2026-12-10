// Babylon 会把一个 glTF 节点按材质拆成多个网格，形态键仍由原节点统一控制。
function groupOwner(mesh) {
  const pointers = mesh._internalMetadata?.gltf?.pointers || [];
  const primitive = pointers.find(path => /^\/meshes\/\d+\/primitives\/\d+$/.test(path));
  if (!primitive || !mesh.parent || pointers.some(path => /^\/nodes\/\d+$/.test(path))) return { key: mesh, owner: mesh };
  // 蒙皮网格也可能都挂到同一个骨架下。只有同一 glTF 网格的不同图元才合并。
  const prefix = primitive.slice(0, primitive.lastIndexOf('/') + 1);
  const siblings = mesh.parent.getChildren(other => other._internalMetadata?.gltf?.pointers
    ?.some(path => path !== primitive && path.startsWith(prefix)));
  return siblings.length
    ? { key: mesh.parent.uniqueId + ':' + prefix, owner: mesh.parent }
    : { key: mesh, owner: mesh };
}

// 管理形态键分组及其手动权重。
export function createMorphControls() {
  const groups = new Map();
  const edited = new Map();
  let animation;

  // 登记当前模型可用的形态键。
  function attach(meshes, clip = null) {
    groups.clear();
    edited.clear();
    animation = clip;
    const owners = new Map();
    const seen = new Set();
    for (const mesh of meshes) {
      const manager = mesh.morphTargetManager;
      if (!manager?.numTargets || seen.has(manager)) continue;
      seen.add(manager);
      const { key, owner } = groupOwner(mesh);
      let group = owners.get(key);
      if (!group) {
        const id = String(manager.uniqueId);
        group = { id, name: owner.name || mesh.name || '网格', managers: [] };
        groups.set(id, group);
        owners.set(key, group);
      }
      group.managers.push(manager);
    }
  }

  // Babylon 在重新播放时会唤醒所有轨道。只暂停手动调过的形态键，骨骼和其他表情继续动。
  function pauseEdited(clip = animation) {
    animation = clip;
    if (!edited.size) return;
    for (const track of animation?.animatables ?? []) {
      if (edited.has(track.target)) track.pause();
    }
    for (const [target, value] of edited) target.influence = value;
  }

  // 列出形态键分组和当前权重。
  function list() {
    return [...groups.values()].map(({ id, name, managers }) => {
      const manager = managers[0];
      const targets = Array.from({ length: manager.numTargets }, (_, index) => {
        const target = manager.getTarget(index);
        return { id: String(index), name: target.name || '形态键 ' + (index + 1), value: target.influence };
      });
      return { id, name, targets };
    });
  }

  // 设置指定形态键权重并处理相关动画。
  function setWeight(groupId, targetId, value) {
    const group = groups.get(String(groupId));
    const index = Number(targetId);
    if (!group || !Number.isInteger(index) || index < 0 || String(index) !== String(targetId) ||
        group.managers.some(manager => index >= manager.numTargets)) {
      throw new Error('形态键已切换，请重新选择。');
    }
    if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('形态键权重需在 0 到 1 之间。');
    for (const manager of group.managers) {
      const target = manager.getTarget(index);
      edited.set(target, value);
    }
    pauseEdited();
  }

  return { attach, list, setWeight, pauseEdited };
}
