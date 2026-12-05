// Assimp's glTF exporter shares one skin, even when FBX meshes have different bind spaces.
export function restoreSkinBindings(glb, source, warnings) {
  const input = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLength = input.getUint32(12, true);
  const doc = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
  if (!doc.skins?.length) return glb;
  const originalBinOffset = 28 + jsonLength;
  const binLength = input.getUint32(20 + jsonLength, true);
  const binary = new Uint8Array(glb.buffer, glb.byteOffset + originalBinOffset, binLength);
  const bindings = new Map();
  const nodes = [source.rootnode];
  function bind(name, meshes) {
    if (!bindings.has(name)) bindings.set(name, meshes);
    else bindings.set(name, null);
  }
  while (nodes.length) {
    const node = nodes.pop();
    if (node.meshes?.length) bind(node.name, node.meshes);
    for (const child of node.children || []) nodes.push(child);
  }
  const extras = [];
  let length = binLength;
  for (const node of doc.nodes) {
    if (node.mesh == null || node.skin == null) continue;
    const indices = bindings.get(node.name);
    const skin = doc.skins[node.skin];
    const accessor = doc.accessors[skin.inverseBindMatrices];
    const view = accessor && doc.bufferViews[accessor.bufferView];
    if (!indices || indices.length !== doc.meshes[node.mesh].primitives.length ||
        !view || accessor.type !== 'MAT4' || accessor.componentType !== 5126 ||
        accessor.count !== skin.joints.length || (view.byteStride && view.byteStride !== 64)) {
      warnings.add('部分骨骼网格无法匹配原始绑定数据，已保留转换器的绑定。');
      continue;
    }
    const offsets = new Map();
    let conflict = false;
    for (const index of indices) {
      for (const bone of source.meshes[index].bones || []) {
        const prior = offsets.get(bone.name);
        if (prior?.some((value, i) => Math.abs(value - bone.offsetmatrix[i]) > 1e-5)) conflict = true;
        offsets.set(bone.name, bone.offsetmatrix);
      }
    }
    if (conflict || !offsets.size) {
      if (conflict) warnings.add('同一网格中存在冲突的骨骼绑定，已保留转换器的绑定。');
      continue;
    }
    const base = (view.byteOffset || 0) + (accessor.byteOffset || 0);
    const bytes = binary.slice(base, base + accessor.count * 64);
    const matrices = new DataView(bytes.buffer);
    let changed = false;
    for (const [index, joint] of skin.joints.entries()) {
      const matrix = offsets.get(doc.nodes[joint].name);
      if (!matrix) continue;
      for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) {
        const at = index * 64 + (col * 4 + row) * 4;
        const value = Math.fround(matrix[row * 4 + col]);
        if (matrices.getFloat32(at, true) !== value) changed = true;
        matrices.setFloat32(at, value, true);
      }
    }
    if (!changed) continue;
    const bufferView = doc.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length }) - 1;
    const inverseBindMatrices = doc.accessors.push({
      bufferView, componentType: 5126, count: accessor.count, type: 'MAT4',
    }) - 1;
    node.skin = doc.skins.push({ ...skin, inverseBindMatrices }) - 1;
    extras.push(bytes);
    length += bytes.length;
  }
  if (!extras.length) return glb;
  doc.buffers[0].byteLength = length;
  const json = new TextEncoder().encode(JSON.stringify(doc));
  const padded = Math.ceil(json.length / 4) * 4;
  const output = new Uint8Array(28 + padded + length);
  const header = new DataView(output.buffer);
  header.setUint32(0, 0x46546c67, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, output.length, true);
  header.setUint32(12, padded, true);
  header.setUint32(16, 0x4e4f534a, true);
  output.fill(0x20, 20, 20 + padded);
  output.set(json, 20);
  header.setUint32(20 + padded, length, true);
  header.setUint32(24 + padded, 0x004e4942, true);
  let offset = 28 + padded;
  for (const block of [binary, ...extras]) {
    output.set(block, offset);
    offset += block.length;
  }
  return output;
}
