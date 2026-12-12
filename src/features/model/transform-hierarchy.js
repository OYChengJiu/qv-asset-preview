const authored = node => node._internalMetadata?.gltf?.pointers?.some(path => /^\/nodes\/\d+$/.test(path));

// 保留原始父子关系和动画绑定，只为层级树和点选建立一份逻辑索引。
export function createTransformHierarchy(root, nodes, skinnedNodes) {
  const byId = new Map(), byMesh = new Map(), byNode = new Map();
  const physicalSkins = [];
  const stack = [{ node: root, parent: null }];
  while (stack.length) {
    const { node, parent } = stack.pop();
    const skinOwner = skinnedNodes?.get(node);
    if (skinOwner) {
      physicalSkins.push({ node, skinOwner });
      continue;
    }
    const mesh = node.getTotalVertices?.() > 0;
    // 不把坐标系转换节点、FBX 枢轴辅助节点和同一物体拆出的材质绘制块当成 GameObject。
    const helper = !mesh && node !== root && (
      (node.name === '__root__' && !authored(node)) ||
      (parent?.node === root && node.name === 'RootNode' && /\.fbx$/i.test(root.name)) ||
      node.name.includes('_$AssimpFbx$_')
    );
    const primitive = mesh && !authored(node) && parent && authored(parent.node);
    let item = parent;
    if (!helper && !primitive) {
      item = { id: node.uniqueId, node, target: node, parent, children: [], meshes: [] };
      parent?.children.push(item);
      byId.set(item.id, item);
      byNode.set(node, item);
    }
    if (mesh) {
      item.meshes.push(node);
      byMesh.set(node, item);
    }
    const children = node.getChildren();
    for (let i = children.length - 1; i >= 0; i--)
      if (nodes.has(children[i])) stack.push({ node: children[i], parent: item });
  }

  // 导入器将蒙皮绘制节点移到骨架旁边。层级仍沿用资产中的位置，变换作用到实际网格。
  for (const { node, skinOwner } of physicalSkins) {
    const item = byNode.get(skinOwner);
    if (!item) continue;
    item.target = node;
    for (const mesh of [node, ...node.getChildren()]) {
      if (!mesh.getTotalVertices?.()) continue;
      item.meshes.push(mesh);
      byMesh.set(mesh, item);
    }
  }
  const model = byNode.get(root);
  let previousHit = null;
  function pick(mesh) {
    const hit = byMesh.get(mesh);
    const useParent = hit && hit !== previousHit && hit.parent && hit.parent !== model;
    previousHit = hit;
    return useParent ? hit.parent : hit;
  }
  function direct(id) {
    previousHit = null;
    return byId.get(id);
  }
  function list() {
    return Array.from(byId.values(), ({ id, node, parent, meshes }) => ({
      id, name: node.name, parentId: parent?.id ?? null, hasMesh: Boolean(meshes.length),
    }));
  }
  return { pick, direct, list };
}

// 同一节点的所有材质绘制块用一个轮廓，后代的轮廓另用一种颜色。
export function selectionParts(item) {
  const descendants = [];
  const stack = item ? [...item.children].reverse() : [];
  while (stack.length) {
    const child = stack.pop();
    for (const mesh of child.meshes) descendants.push(mesh);
    for (let i = child.children.length - 1; i >= 0; i--) stack.push(child.children[i]);
  }
  return { own: item?.meshes ?? [], descendants };
}
