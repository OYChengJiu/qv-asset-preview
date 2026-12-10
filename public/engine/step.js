// 将 STEP 离散网格写成 GLB，继续使用应用已有的三维渲染和检查功能。
async function meshGlb(meshes) {
  const { appendGlbData } = await import('./glb-data.mjs');
  const blocks = [];
  const nodes = [], materials = [], bufferViews = [], accessors = [];
  const doc = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes, meshes: [], materials, bufferViews, accessors, buffers: [{}] };
  nodes.push({ children: [], rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] });
  let offset = 0;

  // 附加四字节对齐的顶点或索引数据，并记录对应的 GLB 访问器。
  function add(array, componentType, type, count, bounds = {}) {
    const bufferView = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: array.byteLength });
    blocks.push(array);
    offset += array.byteLength;
    return accessors.push({ bufferView, componentType, type, count, ...bounds }) - 1;
  }

  for (const mesh of meshes) {
    const data = mesh.attributes.position.array;
    if (!data.length || !mesh.index.array.length) continue;
    const positions = Float32Array.from(data);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) {
      const axis = i % 3;
      min[axis] = Math.min(min[axis], positions[i]);
      max[axis] = Math.max(max[axis], positions[i]);
    }
    const count = positions.length / 3;
    const attributes = { POSITION: add(positions, 5126, 'VEC3', count, { min, max }) };
    if (mesh.attributes.normal?.array.length === positions.length)
      attributes.NORMAL = add(Float32Array.from(mesh.attributes.normal.array), 5126, 'VEC3', count);
    const indices = add(Uint32Array.from(mesh.index.array), 5125, 'SCALAR', mesh.index.array.length);
    const material = materials.push({ name: mesh.name || 'STEP 材质', doubleSided: true,
      pbrMetallicRoughness: { baseColorFactor: [...(mesh.color || [.68, .70, .73]), 1], metallicFactor: 0, roughnessFactor: .72 },
    }) - 1;
    const index = doc.meshes.push({ primitives: [{ attributes, indices, material }] }) - 1;
    nodes[0].children.push(nodes.push({ mesh: index, name: mesh.name || 'STEP 零件' }) - 1);
  }
  if (!doc.meshes.length) throw new Error('STEP 文件中没有可显示的实体或曲面。');
  return appendGlbData(doc, new Uint8Array(), blocks).buffer;
}

// 在工作线程内加载本地建模内核，避免复杂曲面的离散化阻塞界面。
self.onmessage = async ({ data }) => {
  try {
    importScripts(data.script);
    const occt = await self.occtimportjs({ locateFile: () => data.wasm });
    const result = occt.ReadStepFile(new Uint8Array(await data.file.arrayBuffer()), { linearUnit: 'meter' });
    if (!result.success) throw new Error('无法读取 STEP 文件，请检查文件是否完整。');
    const glb = await meshGlb(result.meshes);
    self.postMessage({ glb, warnings: [] }, [glb]);
  } catch (error) {
    self.postMessage({ error: error.message || '无法生成 STEP 预览。' });
  }
};
