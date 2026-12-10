import { appendGlbData } from './glb-data.mjs';

const child = (node, name) => node.children.find(item => item.name === name);
const expansionLimit = 192 * 1024 * 1024;

// 严格沿着 FBX 的对象连接找形态键。同名模型或一个通道有多段中间形态时不猜对应关系。
function modelShapes(tree) {
  const objects = new Map(), links = new Map(), models = new Map();
  for (const node of child(tree.root, 'Objects').children) {
    if (!['Model', 'Geometry', 'Deformer'].includes(node.name)) continue;
    const [id, label, type] = tree.fields(node);
    if (!id || !type || typeof label !== 'string') continue;
    const name = label.replace(/^(?:Model|Geometry|Deformer|SubDeformer)::/, '');
    const item = { node, id, name, type };
    if (objects.has(id)) throw new Error('FBX 中存在重复对象 ID。');
    objects.set(id, item);
    if (node.name === 'Model' && name) models.set(name, models.has(name) ? null : item);
  }
  for (const link of child(tree.root, 'Connections')?.children || []) {
    if (link.name !== 'C') continue;
    const [kind, from, to] = tree.fields(link);
    if (kind !== 'OO' || !objects.has(from) || !objects.has(to)) continue;
    if (!links.has(to)) links.set(to, []);
    links.get(to).push(objects.get(from));
  }
  const attached = (item, type) => (links.get(item.id) || []).filter(entry => entry.type === type);
  const result = new Map();
  for (const [name, model] of models) {
    if (!model) continue;
    const meshes = attached(model, 'Mesh').filter(item => item.node.name === 'Geometry');
    if (meshes.length !== 1) continue;
    const mesh = meshes[0];
    const channels = attached(mesh, 'BlendShape').flatMap(item => attached(item, 'BlendShapeChannel'));
    if (!channels.length) continue;
    const shapes = channels.map(channel => {
      const targets = attached(channel, 'Shape');
      if (targets.length !== 1) return null;
      const target = targets[0];
      return { channel: channel.node, node: target.node, name: channel.name || target.name };
    });
    result.set(name, { geometry: mesh.node, shapes });
  }
  return result;
}

// 读取并按三个分量整理向量。
function vectors(doc, binary, index) {
  const accessor = doc.accessors[index];
  const view = doc.bufferViews[accessor?.bufferView];
  if (!view || accessor.type !== 'VEC3' || accessor.componentType !== 5126 || accessor.sparse ||
      (view.byteStride && view.byteStride !== 12)) throw new Error('无法读取网格顶点。');
  const start = (view.byteOffset || 0) + (accessor.byteOffset || 0);
  if (start + accessor.count * 12 > binary.byteLength) throw new Error('顶点数据不完整。');
  return new Float32Array(binary.buffer, binary.byteOffset + start, accessor.count * 3);
}

// 按浮点精度构造控制点匹配键。
function pointKey(values, i) {
  return Math.fround(values[i]) + ',' + Math.fround(values[i + 1]) + ',' + Math.fround(values[i + 2]);
}

// Assimp 会沿 UV 缝、硬边和三角形拆点。按 GLB 的 float32 精度一一回查，绝不按距离找最近点。
function controlPoints(vertices) {
  const indices = new Map();
  for (let i = 0; i < vertices.length; i += 3) {
    const key = pointKey(vertices, i);
    indices.set(key, indices.has(key) ? -1 : i / 3);
  }
  return positions => {
    const points = new Uint32Array(positions.length / 3);
    for (let i = 0; i < positions.length; i += 3) {
      const point = indices.get(pointKey(positions, i));
      if (point == null || point < 0) throw new Error('找不到唯一的原始控制点。');
      points[i / 3] = point;
    }
    return points;
  };
}

// 读取单个形态目标的索引和增量。
async function readShape(tree, shape, count) {
  const { node, channel } = shape;
  const array = key => {
    const field = child(node, key);
    return tree.arrayLength(field) === 0 ? [] : tree.array(field);
  };
  const indices = await array('Indexes');
  const positions = await array('Vertices');
  const normals = await tree.array(child(node, 'Normals'));
  const weights = await tree.array(child(channel, 'FullWeights'));
  const percent = Number(tree.fields(child(channel, 'DeformPercent'))[0] ?? 0);
  const full = weights?.[0] ?? 100;
  if (!indices || positions?.length !== indices.length * 3 || !positions.every(Number.isFinite) ||
      !Number.isFinite(percent) || !Number.isFinite(full) || full <= 0 || weights?.some(v => v !== full))
    throw new Error('形态键数据不完整。');
  const offsets = new Int32Array(count).fill(-1);
  for (let i = 0; i < indices.length; i++) {
    const index = indices[i];
    if (!Number.isInteger(index) || index < 0 || index >= count || offsets[index] !== -1)
      throw new Error('形态键控制点编号无效。');
    offsets[index] = i * 3;
  }
  return { offsets, positions, normals: normals?.length === positions.length ? normals : null, weight: percent / full };
}

// 将控制点增量扩展到导出顶点。
function expand(shape, points, baseNormals) {
  const positions = new Float32Array(points.length * 3);
  const normals = shape.normals && baseNormals ? new Float32Array(positions.length) : null;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.length; i++) {
    const from = shape.offsets[points[i]], to = 3 * i;
    for (let k = 0; k < 3; k++) {
      const value = from < 0 ? 0 : Math.fround(shape.positions[from + k]);
      if (!Number.isFinite(value)) throw new Error('形态键位移超出范围。');
      positions[to + k] = value;
      min[k] = Math.min(min[k], value);
      max[k] = Math.max(max[k], value);
    }
    if (!normals || from < 0) continue;
    // 同一个控制点的两个硬边角可能有不同法线。增量只用于能还原单位法线的那一侧。
    const x = shape.normals[from], y = shape.normals[from + 1], z = shape.normals[from + 2];
    const length = Math.hypot(baseNormals[to] + x, baseNormals[to + 1] + y, baseNormals[to + 2] + z);
    if (Math.abs(length - 1) < .001) {
      normals[to] = x;
      normals[to + 1] = y;
      normals[to + 2] = z;
    }
  }
  return { positions, normals, min, max };
}

// 检查导出的形态目标数据是否完整。
function invalidTargets(mesh, doc) {
  const count = mesh.primitives[0].targets?.length || 0;
  return mesh.primitives.some(p => (p.targets?.length || 0) !== count ||
    p.targets?.some(target => Object.values(target).some(index =>
      doc.accessors[index]?.count !== doc.accessors[p.attributes.POSITION].count)));
}

// 将遗漏的 FBX 形态键补回转换后的模型。
export async function restoreFbxShapes(glb, tree, warnings) {
  const bytes = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLength = bytes.getUint32(12, true);
  const doc = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
  const binary = glb.subarray(28 + jsonLength, 28 + jsonLength + bytes.getUint32(20 + jsonLength, true));
  const sources = modelShapes(tree);
  const blocks = [];
  let length = binary.byteLength, changed = false, reported = false;
  // 追加形态数据并登记缓冲区视图。
  function append(array, bounds = {}) {
    const bufferView = doc.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: array.byteLength }) - 1;
    blocks.push(array);
    length += array.byteLength;
    return doc.accessors.push({ bufferView, componentType: 5126, type: 'VEC3', count: array.length / 3, ...bounds }) - 1;
  }

  const meshNodes = new Map(), animated = new Set();
  for (const node of doc.nodes) {
    if (node.mesh == null) continue;
    if (!meshNodes.has(node.mesh)) meshNodes.set(node.mesh, []);
    meshNodes.get(node.mesh).push(node);
  }
  for (const animation of doc.animations || []) for (const { target } of animation.channels) {
    if (target.path === 'weights') animated.add(doc.nodes[target.node]?.mesh);
  }
  for (const [meshIndex, mesh] of doc.meshes.entries()) {
    const nodes = meshNodes.get(meshIndex) || [];
    const source = nodes.length === 1 && sources.get(nodes[0].name);
    const invalid = invalidTargets(mesh, doc);
    if (!source && !invalid) continue;
    try {
      if (!source || animated.has(meshIndex)) throw new Error('无法确认原始形态键顺序。');
      if (source.shapes.some(shape => !shape)) throw new Error('暂不支持含多段中间形态或缺失目标的通道。');
      const total = mesh.primitives.reduce((n, p) => n + doc.accessors[p.attributes.POSITION].count, 0);
      if (length - binary.byteLength + total * 24 * source.shapes.length > expansionLimit)
        throw new Error('形态键展开后超过预览上限。');
      const vertices = await tree.array(child(source.geometry, 'Vertices'));
      if (!vertices?.length || vertices.length % 3) throw new Error('原始控制点数据不完整。');
      const lookup = controlPoints(vertices);
      const parts = mesh.primitives.map(p => ({
        points: lookup(vectors(doc, binary, p.attributes.POSITION)),
        normals: p.attributes.NORMAL == null ? null : vectors(doc, binary, p.attributes.NORMAL),
        targets: [],
      }));
      const weights = [];
      for (const item of source.shapes) {
        const shape = await readShape(tree, item, vertices.length / 3);
        weights.push(shape.weight);
        for (const part of parts) part.targets.push(expand(shape, part.points, part.normals));
      }
      // 全部验证通过后再替换目标，原网格的 UV、顶点索引和蒙皮权重原样保留。
      for (const [index, part] of parts.entries()) {
        mesh.primitives[index].targets = part.targets.map(({ positions, normals, min, max }) => {
          const target = { POSITION: append(positions, { min, max }) };
          if (normals) target.NORMAL = append(normals);
          return target;
        });
      }
      mesh.extras = { ...mesh.extras, targetNames: source.shapes.map((item, i) => item.name || '形态键 ' + (i + 1)) };
      mesh.weights = weights;
      changed = true;
    } catch (error) {
      // 已有完整目标就让 glTF 照常播放。没有目标时把失败原因带回界面，白模仍能打开。
      if (!invalid && mesh.primitives[0].targets?.length) continue;
      warnings.add((mesh.name || '网格') + ' 的形态键未能恢复。' + error.message);
      reported = true;
      if (!invalid) continue;
      for (const p of mesh.primitives) delete p.targets;
      for (const node of nodes) delete node.weights;
      delete mesh.weights;
      for (const animation of doc.animations || []) {
        animation.channels = animation.channels.filter(({ target }) =>
          target.path !== 'weights' || doc.nodes[target.node]?.mesh !== meshIndex);
      }
      changed = true;
    }
  }
  if (!reported && !doc.meshes.some(mesh => mesh.primitives[0].targets?.length))
    warnings.add('FBX 中有形态键，但无法确认对应的网格。');
  if (changed && doc.animations) doc.animations = doc.animations.filter(animation => animation.channels.length);
  return changed ? appendGlbData(doc, binary, blocks) : glb;
}
