import { asciiFbx, binaryFbx } from './fbx-layout.mjs';

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

// 扫描 OBJ 面索引以判断是否需要补法线。
function needsObjNormals(bytes) {
  // 大多数生产用 OBJ 已有完整法线，直接扫描现有缓冲区里的面索引，
  // 省去整份模型解码和数组分配。
  let line = 0;
  while (line < bytes.length) {
    let eol = bytes.indexOf(10, line);
    if (eol < 0) eol = bytes.length;
    let p = line;
    while (p < eol && bytes[p] <= 32) p++;
    if (bytes[p] === 102 && bytes[p + 1] <= 32) {
      p++;
      while (p < eol) {
        while (p < eol && bytes[p] <= 32) p++;
        if (p === eol || bytes[p] === 35) break;
        let slashes = 0,
          normal = false;
        while (p < eol && bytes[p] > 32 && bytes[p] !== 35) {
          if (bytes[p] === 92) return true; // 将跨行拼接交给完整解析器。
          if (bytes[p] === 47) slashes++;
          else if (slashes === 2) normal = true;
          p++;
        }
        if (!normal) return true;
      }
    }
    line = eol + 1;
  }
  return false;
}

// 将顶点索引划分为各个多边形。
function meshFaces(indices) {
  const faces = [];
  let begin = 0;
  for (let i = 0; i < indices.length; i++) {
    if (indices[i] < 0) {
      faces.push([begin, i + 1]);
      indices[i] = -1 - indices[i];
      begin = i + 1;
    }
  }
  if (begin !== indices.length) throw new Error('多边形索引不完整');
  return faces;
}

// 计算多边形的面积加权法线。
function faceNormal(positions, polygon) {
  let x = 0,
    y = 0,
    z = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i] * 3,
      b = polygon[(i + 1) % polygon.length] * 3;
    x += (positions[a + 1] - positions[b + 1]) * (positions[a + 2] + positions[b + 2]);
    y += (positions[a + 2] - positions[b + 2]) * (positions[a] + positions[b]);
    z += (positions[a] - positions[b]) * (positions[a + 1] + positions[b + 1]);
  }
  return [x, y, z];
}

// 把累积向量转换为单位法线。
function normalized(vector) {
  const len = Math.hypot(...vector);
  return len > 0 ? vector.map((n) => n / len) : [0, 0, 0];
}

// 在 Assimp 丢弃平滑组声明之前补齐 OBJ 的面角法线索引。
// 原始法线照常保留。每个原始多边形在同一顶点只计入一次，
// 并按面积加权累加到各自编号或命名的平滑组。
export function objNormals(bytes) {
  if (!needsObjNormals(bytes)) return bytes;
  const source = textDecoder.decode(bytes);
  const lines = source.replace(/\\\r?\n/g, ' ').split(/\r?\n/);
  const positions = [],
    faces = [],
    sums = new Map();
  let group = '',
    vnCount = 0,
    missing = false;
  for (let line = 0; line < lines.length; line++) {
    const clean = lines[line].split('#', 1)[0].trim();
    const command = /^(v|vn|s|f)\s+(.+)$/.exec(clean);
    if (!command) continue;
    const [, op, args] = command;
    if (op === 's') {
      group = /^(?:0|off)$/i.test(args.trim()) ? '' : /^on$/i.test(args.trim()) ? '1' : args.trim();
      continue;
    }
    if (op === 'vn') {
      vnCount++;
      continue;
    }
    if (op === 'v') {
      const v = args.trim().split(/\s+/, 3).map(Number);
      positions.push(...v);
      continue;
    }
    const corners = args
      .trim()
      .split(/\s+/)
      .map((token) => token.split('/'));
    const verts = corners.map((c) => (+c[0] < 0 ? positions.length / 3 + +c[0] : +c[0] - 1));
    if (
      corners.length < 3 ||
      verts.some((v) => !Number.isInteger(v) || v < 0 || 3 * v + 2 >= positions.length)
    )
      return bytes;
    const normal = faceNormal(positions, verts);
    if (!normal.every(Number.isFinite)) return bytes;
    if (corners.some((c) => !c[2])) missing = true;
    if (group) {
      let ns = sums.get(group);
      if (!ns) {
        ns = new Map();
        sums.set(group, ns);
      }
      for (const vertex of new Set(verts)) {
        let sum = ns.get(vertex);
        if (!sum) {
          sum = [0, 0, 0];
          ns.set(vertex, sum);
        }
        for (let k = 0; k < 3; k++) sum[k] += normal[k];
      }
    }
    faces.push({ line, corners, verts, normal, vnCount, group });
  }
  if (!missing || !faces.length) return bytes;
  const generated = [],
    ids = new Map();
  for (const face of faces) {
    face.added = face.corners.map((corner, i) => {
      if (corner[2]) return 0;
      const vector = face.group ? sums.get(face.group).get(face.verts[i]) : face.normal;
      if (!ids.has(vector)) {
        ids.set(vector, generated.length + 1);
        generated.push('vn ' + normalized(vector).join(' '));
      }
      return ids.get(vector);
    });
  }
  for (const face of faces) {
    const tokens = face.corners.map((c, i) => {
      let id = face.added[i];
      if (!id) {
        const original = +c[2];
        id = generated.length + (original < 0 ? face.vnCount + original + 1 : original);
      }
      return c[0] + '/' + (c[1] || '') + '/' + id;
    });
    lines[face.line] = 'f ' + tokens.join(' ');
  }
  return textEncoder.encode(generated.join('\n') + '\n' + lines.join('\n'));
}

const child = (n, key) => n.children.find((k) => k.name === key);

// 修整 FBX 中转换器无法导入的法线布局。
async function normalizeFbxNormals(geometry, layer, tree) {
  const mappingNode = child(layer, 'MappingInformationType'),
    refNode = child(layer, 'ReferenceInformationType');
  const mapping = tree.string(mappingNode),
    reference = tree.string(refNode);
  const byPoint = ['ByVertice', 'ByVertex', 'ByControlPoint'].includes(mapping);
  if (byPoint && reference === 'Direct') {
    if (mapping !== 'ByVertice') tree.setString(mappingNode, 'ByVertice');
    return;
  }
  const byFace = mapping === 'ByPolygon' || mapping === 'AllSame';
  if ((!byPoint && !byFace) || !['Direct', 'IndexToDirect', 'Index'].includes(reference)) return;
  const dataNode = child(layer, 'Normals'),
    normals = await tree.array(dataNode);
  const indices =
    reference === 'Direct'
      ? null
      : await tree.array(child(layer, 'NormalsIndex') || child(layer, 'NormalIndex'));
  if (!normals?.length || (reference !== 'Direct' && !indices?.length)) return;
  const topology = byFace ? await tree.array(child(geometry, 'PolygonVertexIndex')) : null;
  if (byFace && !topology?.length) return;
  const count = byPoint ? indices.length : topology.length;
  const direct = new Float64Array(count * 3);
  let face = 0;
  for (let i = 0; i < count; i++) {
    const attributed = byPoint ? i : mapping === 'AllSame' ? 0 : face;
    const id = indices ? indices[attributed] : attributed;
    if (!Number.isInteger(id) || id < 0 || 3 * id + 2 >= normals.length) return;
    for (let k = 0; k < 3; k++) direct[i * 3 + k] = normals[id * 3 + k];
    if (byFace && topology[i] < 0) face++;
  }
  tree.setString(mappingNode, byPoint ? 'ByVertice' : 'ByPolygonVertex');
  tree.setString(refNode, 'Direct');
  tree.setArray(dataNode, direct);
}

// 使用 FBX 几何层声明的类型索引来定位层元素。
// 若同时导出了按边和按面记录的平滑数据，
// 任一明确标记为硬边时都要保留边界。
function smoothingLayers(geometry, tree) {
  const layers = geometry.children.filter((node) => node.name === 'LayerElementSmoothing');
  if (layers.length < 2) return layers;
  const base = geometry.children.find((node) => node.name === 'Layer' && tree.integer(node) === 0);
  const refs =
    base?.children.filter((node) => tree.string(child(node, 'Type')) === 'LayerElementSmoothing') || [];
  const ids = refs.map((node) => tree.integer(child(node, 'TypedIndex')));
  const bound = layers.filter((node) => ids.includes(tree.integer(node)));
  return bound.length ? bound : layers;
}

// 读取几何层声明的平滑数据。
async function readSmoothing(geometry, layers, tree) {
  let faceFlags = null,
    edgeFlags = null,
    edgeRefs = null,
    allFaces = null;
  for (const layer of layers) {
    const mapping = tree.string(child(layer, 'MappingInformationType'));
    const reference = tree.string(child(layer, 'ReferenceInformationType'));
    if (!['ByPolygon', 'ByEdge', 'AllSame'].includes(mapping)) continue;
    let flags = await tree.array(child(layer, 'Smoothing'));
    if (!flags?.length || flags.some((value) => !Number.isInteger(value))) continue;
    if (reference === 'IndexToDirect' || reference === 'Index') {
      const indices = await tree.array(
        child(layer, 'SmoothingIndex') || child(layer, 'SmoothingIndices')
      );
      if (!indices?.length || indices.some((i) => !Number.isInteger(i) || i < 0 || i >= flags.length))
        continue;
      flags = Int32Array.from(indices, (i) => flags[i]);
    } else if (reference !== 'Direct') continue;
    if (mapping === 'ByEdge' && !edgeFlags) {
      const refs = await tree.array(child(geometry, 'Edges'));
      if (refs?.length && flags.length >= refs.length) {
        edgeRefs = refs;
        edgeFlags = flags.subarray(0, refs.length);
      }
    } else if (mapping === 'ByPolygon' && !faceFlags) faceFlags = flags;
    else if (mapping === 'AllSame' && allFaces === null) allFaces = flags[0];
  }
  if (!faceFlags && !edgeFlags && allFaces === null) return null;
  return { faceFlags, edgeFlags, edgeRefs, allFaces };
}

// 构造用于判断相邻面平滑关系的拓扑。
async function shadingTopology(geometry, rules, tree) {
  const positions = await tree.array(child(geometry, 'Vertices'));
  const corners = await tree.array(child(geometry, 'PolygonVertexIndex'));
  if (!positions?.length || !corners?.length) return null;
  const faces = meshFaces(corners);
  if (corners.some((i) => !Number.isInteger(i) || i < 0 || i * 3 + 2 >= positions.length)) return null;
  if (rules.faceFlags && rules.faceFlags.length < faces.length && !rules.edgeFlags) return null;
  if (rules.edgeRefs?.some((i) => !Number.isInteger(i) || i < 0 || i >= corners.length)) return null;
  const faceFlags =
    (rules.faceFlags?.length >= faces.length ? rules.faceFlags.subarray(0, faces.length) : null) ||
    (rules.allFaces !== null ? new Int32Array(faces.length).fill(rules.allFaces) : null);
  if (!faceFlags && !rules.edgeFlags) return null;
  const marked = new Uint8Array(positions.length / 3);
  let generated;
  return {
    corners,
    faces,
    marked,
    pointCount: positions.length / 3,
    get normals() {
      return (generated ??= smoothFbx(
        positions,
        corners,
        faces,
        faceFlags,
        rules.edgeFlags,
        rules.edgeRefs,
        marked
      ));
    }
  };
}

// 同一控制点上的一条原始法线无法表达多个独立的平滑区域。
// 对没有歧义的顶点保留原始法线。
// 仅在已存储的平滑规则确实要求不同法线时拆点。
function pointConflicts(topology) {
  const { corners, normals, pointCount, marked } = topology;
  const first = new Int32Array(pointCount).fill(-1);
  const conflict = new Uint8Array(pointCount);
  for (let c = 0; c < corners.length; c++) {
    const point = corners[c];
    if (!marked[point]) continue;
    if (first[point] < 0) {
      first[point] = c;
      continue;
    }
    const other = first[point] * 3,
      here = c * 3;
    // 这个容差仅用于共面接缝上的浮点舍入误差。
    if (
      Math.abs(normals[other] - normals[here]) > 1e-6 ||
      Math.abs(normals[other + 1] - normals[here + 1]) > 1e-6 ||
      Math.abs(normals[other + 2] - normals[here + 2]) > 1e-6
    )
      conflict[point] = 1;
  }
  return conflict;
}

// 按平滑关系修复已有法线层的映射。
async function reconcileLayer(geometry, layer, tree, rules, getTopology) {
  const mappingNode = child(layer, 'MappingInformationType'),
    referenceNode = child(layer, 'ReferenceInformationType');
  const mapping = tree.string(mappingNode),
    reference = tree.string(referenceNode);
  const node = child(layer, 'Normals');
  if (!node || !mappingNode || !referenceNode) {
    const topology = await getTopology();
    if (!topology) return false;
    tree.writeCornerNormals(layer, topology.normals);
    return true;
  }
  const byPoint = ['ByVertice', 'ByVertex', 'ByControlPoint'].includes(mapping);
  if (!byPoint && !['ByPolygonVertex', 'ByPolygon', 'AllSame'].includes(mapping)) return false;
  if (!['Direct', 'IndexToDirect', 'Index'].includes(reference)) return false;
  const normals = await tree.array(node);
  if (!normals) {
    const topology = await getTopology();
    if (!topology) return false;
    tree.writeCornerNormals(layer, topology.normals);
    return true;
  }
  const indices =
    reference === 'Direct'
      ? null
      : await tree.array(child(layer, 'NormalsIndex') || child(layer, 'NormalIndex'));
  const canSplit =
    rules.edgeFlags?.some((v) => !v) ||
    rules.allFaces === 0 ||
    (rules.faceFlags &&
      (rules.faceFlags[0] === 0 || rules.faceFlags.some((v) => v !== rules.faceFlags[0])));
  const valid = (i) =>
    Number.isInteger(i) &&
    i >= 0 &&
    3 * i + 2 < normals.length &&
    Number.isFinite(normals[3 * i] + normals[3 * i + 1] + normals[3 * i + 2]) &&
    (normals[3 * i] !== 0 || normals[3 * i + 1] !== 0 || normals[3 * i + 2] !== 0);
  // 无须拆点且原始层完整时，沿用原始数据布局。
  // 同时校验映射长度，以便为截断的法线层补齐缺失的尾部。
  let count = null,
    topology;
  if (byPoint) {
    const coordinates = tree.arrayLength(child(geometry, 'Vertices'));
    if (coordinates !== null) count = coordinates / 3;
  } else if (mapping === 'ByPolygonVertex')
    count = tree.arrayLength(child(geometry, 'PolygonVertexIndex'));
  else if (mapping === 'AllSame') count = 1;
  if (count === null) {
    topology = await getTopology();
    if (!topology) return false;
    count = byPoint
      ? topology.pointCount
      : mapping === 'ByPolygonVertex'
        ? topology.corners.length
        : topology.faces.length;
  }
  let complete = true;
  const direct = reference === 'Direct' || (!indices && normals.length === count * 3);
  const indexOf = (element) => (indices ? indices[element] : direct ? element : -1);
  for (let i = 0; i < count; i++)
    if (!valid(indexOf(i))) {
      complete = false;
      break;
    }
  let conflicts;
  if (byPoint && canSplit) {
    topology ??= await getTopology();
    if (!topology) return false;
    conflicts = topology.conflicts ??= pointConflicts(topology);
  }
  const supportedCorner =
    mapping !== 'ByPolygonVertex' ||
    reference === 'Direct' ||
    (reference === 'IndexToDirect' && !!child(layer, 'NormalsIndex'));
  if (complete && supportedCorner && !conflicts?.includes(1)) return false;
  topology ??= await getTopology();
  if (!topology) return false;
  const output = new Float64Array(topology.corners.length * 3);
  topology.faces.forEach(([begin, end], face) => {
    for (let c = begin; c < end; c++) {
      const p = topology.corners[c],
        element = byPoint ? p : mapping === 'ByPolygonVertex' ? c : mapping === 'ByPolygon' ? face : 0;
      const id = indexOf(element);
      const regenerate = !valid(id) || Boolean(conflicts?.[p]);
      const src = regenerate ? topology.normals : normals,
        from = (regenerate ? c : id) * 3;
      output[c * 3] = src[from];
      output[c * 3 + 1] = src[from + 1];
      output[c * 3 + 2] = src[from + 2];
    }
  });
  tree.writeCornerNormals(layer, output);
  return true;
}

// 检查并修复单个几何体的法线布局。
async function fixGeometry(geometry, tree) {
  const normals = geometry.children.filter((node) => node.name === 'LayerElementNormal');
  const smoothing = smoothingLayers(geometry, tree);
  const rules = smoothing.length ? await readSmoothing(geometry, smoothing, tree) : null;
  let topology;
  const getTopology = () => (topology ??= shadingTopology(geometry, rules, tree));
  if (normals.length) {
    for (const layer of normals) {
      if (!rules || !(await reconcileLayer(geometry, layer, tree, rules, getTopology)))
        await normalizeFbxNormals(geometry, layer, tree);
    }
  } else if (rules) {
    const shading = await getTopology(),
      activeLayer = child(geometry, 'Layer');
    if (shading && activeLayer) tree.addNormals(geometry, activeLayer, shading.normals);
  }
}

// 按 FBX 的平滑设置处理几何法线。
function smoothFbx(positions, indices, polygons, faceFlags, edgeFlags, edgeRefs, marked) {
  const island = Int32Array.from(indices, (_, i) => i),
    contribution = new Float64Array(3 * indices.length);
  const findIsland = (i) => {
    while (island[i] !== i) {
      island[i] = island[island[i]];
      i = island[i];
    }
    return i;
  };
  const joinIslands = (a, b) => {
    island[findIsland(a)] = findIsland(b);
  };
  const nextCorner = new Int32Array(indices.length),
    cornerFace = new Int32Array(indices.length);
  polygons.forEach(([begin, end], faceId) => {
    const weightedFaceNormal = faceNormal(positions, indices.subarray(begin, end));
    for (let corner = begin; corner < end; corner++) {
      nextCorner[corner] = corner + 1 < end ? corner + 1 : begin;
      cornerFace[corner] = faceId;
      contribution.set(weightedFaceNormal, corner * 3);
    }
  });
  const edgeKey = (corner) => {
    const a = indices[corner],
      b = indices[nextCorner[corner]];
    return a < b ? a + '/' + b : b + '/' + a;
  };
  const explicitEdges = new Map();
  if (edgeRefs)
    edgeRefs.forEach((corner, i) => {
      if (corner >= 0 && corner < indices.length)
        explicitEdges.set(edgeKey(corner), Boolean(edgeFlags[i]));
    });
  const edgeCorners = new Map();
  for (let corner = 0; corner < indices.length; corner++) {
    const key = edgeKey(corner);
    let neighbors = edgeCorners.get(key);
    if (!neighbors) {
      neighbors = [];
      edgeCorners.set(key, neighbors);
    }
    neighbors.push(corner);
  }
  for (const [key, neighbors] of edgeCorners) {
    // 绕序不匹配或非流形的边没有唯一的相邻边可供平滑。
    if (neighbors.length !== 2) continue;
    const [a, b] = neighbors;
    if (indices[a] !== indices[nextCorner[b]] || indices[b] !== indices[nextCorner[a]]) continue;
    const edgeSmooth = explicitEdges.get(key);
    if (edgeSmooth === false || (faceFlags && !(faceFlags[cornerFace[a]] & faceFlags[cornerFace[b]]))) {
      marked[indices[a]] = marked[indices[b]] = 1;
      continue;
    }
    if (edgeFlags && edgeSmooth === undefined && !faceFlags) continue;
    joinIslands(a, nextCorner[b]);
    joinIslands(nextCorner[a], b);
  }
  const sums = new Float64Array(contribution.length),
    out = new Float64Array(contribution.length);
  // 平滑组之间的重叠关系不可传递。若同一角点涉及组 1、3、2，
  // 组 3 的面会纳入两侧相邻面的法线，组 1 和组 2 仍彼此独立。
  const mixedGroups = faceFlags?.some((mask) => (mask & (mask - 1)) !== 0);
  if (mixedGroups) {
    const groupsByIsland = new Map();
    for (let corner = 0; corner < indices.length; corner++) {
      const root = findIsland(corner),
        mask = faceFlags[cornerFace[corner]];
      if (!groupsByIsland.has(root)) groupsByIsland.set(root, new Map());
      const groups = groupsByIsland.get(root);
      if (!groups.has(mask)) groups.set(mask, [0, 0, 0]);
      const vector = groups.get(mask);
      for (let k = 0; k < 3; k++) vector[k] += contribution[corner * 3 + k];
    }
    for (let corner = 0; corner < indices.length; corner++) {
      const mask = faceFlags[cornerFace[corner]],
        sum = [0, 0, 0];
      const groups = groupsByIsland.get(findIsland(corner));
      for (const [other, vector] of groups) {
        if (other !== mask && !(other & mask)) marked[indices[corner]] = 1;
        if (mask === other || mask & other) for (let k = 0; k < 3; k++) sum[k] += vector[k];
      }
      out.set(normalized(sum), corner * 3);
    }
    return out;
  }
  for (let corner = 0; corner < indices.length; corner++)
    for (let k = 0; k < 3; k++) sums[findIsland(corner) * 3 + k] += contribution[corner * 3 + k];
  for (let corner = 0; corner < indices.length; corner++) {
    const offset = findIsland(corner) * 3;
    out.set(normalized([sums[offset], sums[offset + 1], sums[offset + 2]]), corner * 3);
  }
  return out;
}

// Assimp 转出的 GLB 保留 FBX 的坐标数值，但不保留每单位对应的厘米数。
function fbxUnit(tree) {
  const settings = child(tree.root, 'GlobalSettings');
  if (!settings) return;
  const properties = child(settings, 'Properties70') ?? child(settings, 'Properties60');
  for (const item of properties?.children ?? []) {
    const fields = tree.fields(item);
    if (fields[0] !== 'UnitScaleFactor') continue;
    const factor = Number(fields.at(-1));
    if (Number.isFinite(factor) && factor > 0) return factor;
  }
}

// 保留动画、蒙皮、材质绑定、UV、原始面角法线及输入文件。
// 只修复 Assimp 无法导入的法线布局。
export async function fbxNormals(bytes, warnings, onShapes, onUnit) {
  const tree =
    textDecoder.decode(bytes.subarray(0, 18)) === 'Kaydara FBX Binary'
      ? binaryFbx(bytes)
      : asciiFbx(bytes);
  const objects = child(tree.root, 'Objects');
  if (onUnit) {
    try { onUnit(fbxUnit(tree)); } catch { /* 单位字段损坏时仍要读取模型。 */ }
  }
  // 复用这次解析的节点表，普通模型不保留整棵 FBX 树。
  if (onShapes && objects?.children.some(n => n.name === 'Geometry' && tree.fields(n)[2] === 'Shape')) {
    onShapes(tree);
  }
  if (objects)
    for (const g of objects.children) {
      if (g.name !== 'Geometry') continue;
      if (warnings && child(g, 'PolygonVertexIndex')) {
        // FBX 的 eMedium 和 eFine 会启用细分曲面。
        // eHull 和 eRough 即使保留了细分等级也明确关闭细分。
        const mode = tree.integer(child(g, 'Smoothness'));
        if ((mode === 2 || mode === 3) && (tree.integer(child(g, 'PreviewDivisionLevels')) > 0 ||
            tree.integer(child(g, 'RenderDivisionLevels')) > 0)) {
          warnings.add('FBX 中有网格保存了细分设置，此处显示其控制网格。如需保留细分后的轮廓，请导出已细分网格。3ds Max 可在 FBX 导出设置中关闭 TurboSmooth 选项。');
        }
      }
      await fixGeometry(g, tree);
    }
  return tree.finish();
}
