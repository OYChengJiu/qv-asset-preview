import { asciiFbx, binaryFbx } from './fbx-layout.mjs';
import { appendGlbData } from './glb-data.mjs';

const decoder = new TextDecoder();
const child = (node, name) => node.children.find(item => item.name === name);
const pivots = new Set(['Lcl Rotation', 'RotationOffset', 'RotationPivot', 'PreRotation',
  'PostRotation', 'ScalingOffset', 'ScalingPivot', 'GeometricTranslation', 'GeometricRotation']);
const scales = new Set(['Lcl Scaling', 'GeometricScaling']);
const helper = /_\$AssimpFbx\$_[A-Za-z]+$/;

// 父级链接冲突时保留歧义标记，避免将变换写到错误的节点。
function bindParent(parents, node, parent) {
  if (!parents.has(node)) parents.set(node, parent);
  else if (parents.get(node) !== parent) parents.set(node, null);
}

// 使用完整层级区分同名对象；合成根和已识别的辅助节点不计入路径。
function hierarchyPath(id, parents, nameOf, skip) {
  const names = [], seen = new Set();
  for (let next = id; next !== undefined; next = parents.get(next)) {
    if (next === null || seen.has(next)) return null;
    seen.add(next);
    const name = nameOf(next);
    if (!name) return null;
    if (!skip(next, name)) names.push(name);
  }
  return JSON.stringify(names.reverse());
}

// 仅修复无旋转、缩放和枢轴变换的局部微小位移。
function simpleOffset(model, defaults, tree) {
  const props = new Map(defaults);
  const properties = child(model, 'Properties70') ?? child(model, 'Properties60');
  let offset;
  for (const property of properties?.children ?? []) {
    const fields = tree.fields(property);
    const value = fields.slice(-3).map(Number);
    if (fields[0] === 'Lcl Translation') {
      if (offset) return null;
      offset = value;
    }
    props.set(fields[0], value);
  }
  for (const [name, offset] of props) {
    if (pivots.has(name) && (offset.length !== 3 || offset.some(value => value !== 0))) return null;
    if (scales.has(name) && (offset.length !== 3 || offset.some(value => value !== 1))) return null;
  }
  return offset?.length === 3 && offset.every(value => Number.isFinite(value) && Math.abs(value) <= .01) &&
    offset.some(value => value !== 0) ? offset : null;
}

// 补回 Assimp 导出 GLB 时视为单位矩阵而省略的微小位移。
export function restoreFbxTranslations(glb, source, sourceLayout = null) {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLength = view.getUint32(12, true);
  const doc = JSON.parse(decoder.decode(glb.subarray(20, 20 + jsonLength)));
  const nodes = doc.nodes ?? [];
  const binaryOffset = 20 + jsonLength;
  if (!doc.buffers?.length || binaryOffset + 8 > glb.byteLength || view.getUint32(binaryOffset + 4, true) !== 0x004e4942) return glb;
  if (!nodes.some(node => node.name && !node.matrix && !node.translation && !node.rotation && !node.scale)) return glb;

  const tree = sourceLayout ?? (decoder.decode(source.subarray(0, 18)) === 'Kaydara FBX Binary'
    ? binaryFbx(source) : asciiFbx(source));
  const objects = child(tree.root, 'Objects'), connections = child(tree.root, 'Connections');
  if (!objects || !connections) return glb;
  const models = new Map(), parents = new Map();
  for (const model of objects.children) {
    if (model.name !== 'Model') continue;
    const [id, rawName] = tree.fields(model);
    if (models.has(id)) return glb;
    if (id && rawName) models.set(id, { model, name: rawName.replace(/^Model::/, '') });
  }
  for (const link of connections.children) {
    const [type, from, to] = tree.fields(link);
    if (type === 'OO' && models.has(from) && models.has(to)) bindParent(parents, from, to);
  }

  const defaults = new Map();
  const definitions = child(tree.root, 'Definitions');
  const modelType = definitions?.children.find(node => node.name === 'ObjectType' && tree.fields(node)[0] === 'Model');
  const template = modelType && modelType.children.find(node => node.name === 'PropertyTemplate' && tree.fields(node)[0] === 'FbxNode');
  for (const property of (template && child(template, 'Properties70'))?.children ?? []) {
    const fields = tree.fields(property);
    defaults.set(fields[0], fields.slice(-3).map(Number));
  }

  const sourceByPath = new Map();
  for (const id of models.keys()) {
    const path = hierarchyPath(id, parents, key => models.get(key)?.name, () => false);
    if (path) sourceByPath.set(path, sourceByPath.has(path) ? null : models.get(id).model);
  }
  const gltfParents = new Map();
  for (const [id, node] of nodes.entries()) {
    for (const item of node.children ?? []) bindParent(gltfParents, item, id);
  }
  const roots = new Set((doc.scenes ?? []).flatMap(scene => scene.nodes ?? []));
  const skip = (id, name) => helper.test(name) || (roots.has(id) && name === 'RootNode' && nodes[id].mesh == null);
  const targetByPath = new Map();
  for (const [id, node] of nodes.entries()) {
    if (!node.name || skip(id, node.name)) continue;
    const path = hierarchyPath(id, gltfParents, key => nodes[key]?.name, skip);
    if (path) targetByPath.set(path, targetByPath.has(path) ? null : id);
  }
  const animated = new Set((doc.animations ?? []).flatMap(animation => animation.channels.map(channel => channel.target.node)));
  const skinned = new Set((doc.skins ?? []).flatMap(skin => skin.joints ?? []));
  let changed = false;
  for (const [path, id] of targetByPath) {
    const node = nodes[id], model = sourceByPath.get(path);
    if (!node || !model || node.matrix || node.translation || node.rotation || node.scale || node.skin != null ||
        animated.has(id) || skinned.has(id) || nodes[gltfParents.get(id)]?.name?.startsWith(node.name + '_$AssimpFbx$_')) continue;
    const offset = simpleOffset(model, defaults, tree);
    if (offset) { node.translation = offset; changed = true; }
  }
  if (!changed) return glb;
  const binary = glb.subarray(binaryOffset + 8, binaryOffset + 8 + view.getUint32(binaryOffset, true));
  return appendGlbData(doc, binary, []);
}
