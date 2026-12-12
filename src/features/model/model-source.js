import { fetchFnOSDependency } from '../../platform/fnos/fnos.js';
import assimpScript from 'assimpjs/dist/assimpjs.js?url';
import assimpWasm from 'assimpjs/dist/assimpjs.wasm?url';
import { extension, extraModelFormats } from '../../app/preview-formats.js';

// 转换器和环境贴图随应用打包在公开目录，飞牛会在应用地址前加一段路径。
const projectAsset = path => new URL(import.meta.env.BASE_URL + path, document.baseURI).href;
export const studioEnvironment = () => projectAsset('engine/studio.env');
// 没读到配套贴图时先用不透明白像素，别让底色或 Alpha 跟着变黑。
const emptyImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGP4/x8AAwAB//wl3FEAAAAASUVORK5CYII=';

// 请求转换线程把模型转换为可加载的数据。
async function convert(primary, files, signal) {
  const worker = new Worker(projectAsset('engine/convert.js'));
  try {
    return await new Promise((resolve, reject) => {
      signal.throwIfAborted();
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      worker.onerror = e => reject(new Error(e.message || '浏览器无法启动离线模型转换器。'));
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data);
      worker.postMessage({
        primary,
        // Assimp 转换时只需要材质库。外置贴图等 glTF 加载时再按路径读取。
        sidecars: files.filter(file => /\.mtl$/i.test(file.name)),
        script: new URL(assimpScript, document.baseURI).href,
        wasm: new URL(assimpWasm, document.baseURI).href
      });
    });
  } finally {
    worker.terminate();
  }
}

// 规范化配套文件的相对路径。
function normalized(path) {
  let text = path;
  try { text = decodeURIComponent(path); } catch { /* 文件名允许包含原样的百分号。 */ }
  const out = [];
  for (const component of text.replaceAll('\\', '/').toLowerCase().split('/')) {
    if (component === '..') out.pop();
    else if (component && component !== '.') out.push(component);
  }
  return out.join('/');
}

// 读取模型数据中的 glTF 文档头。
async function gltfHeader(file) {
  if (/\.gltf$/i.test(file.name)) return { doc: JSON.parse(await file.text()), binStart: 0 };
  const header = new Uint8Array(await file.slice(0, 20).arrayBuffer());
  if (header.length < 20) throw new Error('GLB 文件不完整。');
  const dv = new DataView(header.buffer);
  if (dv.getUint32(0, true) !== 0x46546c67 || dv.getUint32(16, true) !== 0x4e4f534a) {
    throw new Error('无法读取 GLB 2.0 文件头。');
  }
  const length = dv.getUint32(12, true);
  if (length > file.size - 20) throw new Error('GLB 文件数据不完整。');
  return { doc: JSON.parse(await file.slice(20, 20 + length).text()), binStart: 20 + length };
}

// 用占位材质生成先行展示的模型。
function whiteModel(file, doc, binStart) {
  // 白模先去掉贴图，保留每块网格对应的材质索引和绘制方式，方便稍后换回真实材质。
  return rewriteModel(file, {
    ...doc, images: [], textures: [],
    materials: doc.materials?.map(({ name, doubleSided }) => ({
      name, doubleSided, pbrMetallicRoughness: { baseColorFactor: [.82, .82, .82, 1], metallicFactor: 0, roughnessFactor: .72 },
    })),
  }, binStart);
}

// 替换 GLB 的描述头，沿用动画和几何数据所在的原始二进制块。
function rewriteModel(file, doc, binStart) {
  const json = new TextEncoder().encode(JSON.stringify(doc));
  if (!binStart) return new File([json], file.name);
  const padded = Math.ceil(json.length / 4) * 4;
  const prefix = new Uint8Array(20 + padded);
  const view = new DataView(prefix.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, prefix.length + file.size - binStart, true);
  view.setUint32(12, padded, true);
  view.setUint32(16, 0x4e4f534a, true);
  prefix.fill(0x20, 20);
  prefix.set(json, 20);
  return new File([prefix, file.slice(binStart)], file.name);
}

// 从外部 FBX 读取节点变换动画，跳过随动作文件附带的网格、贴图和形态键。
export async function animationSource(primary, signal) {
  if (extension(primary.name) !== 'fbx') throw new Error('请选择 FBX 动画文件。');
  let file, header;
  try {
    const converted = await convert(primary, [], signal);
    file = new File([converted.glb], 'motion.glb');
    header = await gltfHeader(file);
  } catch (error) {
    if (signal.aborted) throw error;
    const { readFbxSkeleton } = await import('./fbx-skeleton.js');
    const rig = await readFbxSkeleton(primary, signal).catch(() => null);
    signal.throwIfAborted();
    if (!rig) throw error;
    file = new File([], 'motion.gltf');
    header = { doc: rig.doc, binStart: 0 };
  }
  const { doc, binStart } = header;
  const animations = (doc.animations ?? []).map(clip => ({ ...clip,
    channels: clip.channels.filter(channel => ['translation', 'rotation', 'scale'].includes(channel.target.path)),
  })).filter(clip => clip.channels.length);
  if (!animations.length) throw new Error('此文件没有可导入的骨骼动画。');
  const nodes = doc.nodes.map(({ name, children, matrix, translation, rotation, scale }) =>
    ({ name, children, matrix, translation, rotation, scale }));
  return rewriteModel(file, {
    asset: doc.asset, scene: doc.scene, scenes: doc.scenes, nodes, animations,
    accessors: doc.accessors, bufferViews: doc.bufferViews, buffers: doc.buffers,
  }, binStart);
}

// 为查看器提供模型入口和相关文件。
export async function modelSource(primary, entries, signal) {
  let file = primary;
  const files = Array.from(entries || []);
  const warnings = [];
  const format = extension(file.name);
  let header, centimetersPerUnit, fallbackJoints = [];
  if (extraModelFormats.has(format) || format === 'fbx' || format === 'obj') {
    try {
      const converted = ['fbx', 'obj', '3ds'].includes(format)
        ? await convert(primary, files, signal)
        : await (await import('./extra-model.js')).convertExtraModel(primary, format, signal);
      signal.throwIfAborted();
      file = new File([converted.glb], 'converted.glb');
      header = await gltfHeader(file);
      centimetersPerUnit = converted.centimetersPerUnit;
      warnings.push(...converted.warnings);
    } catch (error) {
      if (format !== 'fbx' || signal.aborted) throw error;
      header = { error };
    }
  }
  // Assimp 可能省略没有蒙皮网格的骨骼，从 FBX 源文件补读这些显式关节。
  if (format === 'fbx' && !header.doc?.meshes?.some(mesh => mesh.primitives?.length)) {
    const { readFbxSkeleton } = await import('./fbx-skeleton.js');
    const rig = await readFbxSkeleton(primary, signal).catch(error => {
      if (signal.aborted) throw error;
      return null;
    });
    if (rig?.joints.length) {
      file = new File([JSON.stringify(rig.doc)], 'skeleton.gltf');
      header = { doc: rig.doc, binStart: 0 };
      fallbackJoints = rig.joints;
      centimetersPerUnit ??= rig.centimetersPerUnit;
    } else if (header.error) throw header.error;
  }
  const { doc, binStart } = header ?? await gltfHeader(file);
  const unsupported = ['KHR_draco_mesh_compression','EXT_meshopt_compression','KHR_meshopt_compression','KHR_texture_basisu'];
  const compression = doc.extensionsRequired?.find(ext => unsupported.includes(ext));
  if (compression) throw new Error('此离线版本无法解码 ' + compression + '，请导出未压缩的 glTF / GLB。');
  const hasGeometry = doc.meshes?.some(mesh => mesh.primitives?.length);
  const joints = new Set([...fallbackJoints, ...(doc.skins ?? []).flatMap(skin => skin.joints ?? [])]
    .filter(index => Number.isInteger(index) && doc.nodes?.[index]));
  if (!hasGeometry && !joints.size) throw new Error('文件中没有可显示的网格或骨架。');
  const urls = new Map();
  const fromFolder = normalized(primary.webkitRelativePath || primary.name).split('/').slice(0, -1).join('/');
  const imageUris = new Set((doc.images || []).filter(i => i.uri).map(i => normalized(i.uri)));
  const staged = Boolean(hasGeometry && (doc.images?.length || format === 'fbx'));
  const paths = files.map(f => ({ file: f, path: normalized(f.webkitRelativePath || f.name) }));
  let previewPaths = null;
  // Babylon 会另传加载根路径。先去掉这个前缀，再按原模型所在目录查找配套文件。
  async function preprocessUrlAsync(url, root = '') {
    signal.throwIfAborted();
    const reference = root && url.startsWith(root) ? url.slice(root.length) : url;
    const path = normalized(reference);
    const relative = normalized(fromFolder + '/' + reference);
    const available = previewPaths || paths;
    let matches = available.filter(item => item.path === relative);
    if (!matches.length && previewPaths && imageUris.has(path)) {
      matches = available.filter(item => item.path.split('/').pop() === path.split('/').pop());
      if (matches.length !== 1) return emptyImage;
    }
    if (!matches.length) {
      const sibling = await fetchFnOSDependency(primary, reference, signal);
      if (sibling) matches = [{ file: sibling, path: relative }];
      else matches = paths.filter(item => item.path === path);
    }
    if (!matches.length) matches = paths.filter(item => item.path.split('/').pop() === path.split('/').pop());
    signal.throwIfAborted();
    if (matches.length === 1) {
      const matched = matches[0].file;
      if (!urls.has(matched)) urls.set(matched, URL.createObjectURL(matched));
      return urls.get(matched);
    }
    if (imageUris.has(path)) {
      const message = (matches.length ? '存在重名贴图 ' : '缺少贴图 ') + path + '，已使用白色占位。';
      if (!warnings.includes(message)) warnings.push(message);
      return emptyImage;
    }
    throw new Error('找不到唯一的模型依赖 ' + path + '。请打开包含模型与配套文件的目录。');
  }
  return {
    file, first: staged ? whiteModel(file, doc, binStart) : file, staged, warnings, joints, centimetersPerUnit,
    // 切换是否优先使用预览用文件。
    usePreviewFiles(files) {
      previewPaths = files?.map(file => ({ file, path: normalized(file.webkitRelativePath || file.name) })) ?? null;
    },
    // 把补充文件加入可解析的路径列表。
    addFiles(files) {
      const known = new Set(paths.map(entry => entry.path));
      for (const file of files) {
        const path = normalized(file.webkitRelativePath || file.name);
        if (known.has(path)) continue;
        paths.push({ file, path });
        known.add(path);
      }
    },
    options: {
      pluginExtension: /\.gltf$/i.test(file.name) ? '.gltf' : '.glb',
      rootUrl: 'asset:/', pluginOptions: { gltf: { preprocessUrlAsync, animationStartMode: 0, useGltfTextureNames: true } }
    },
    // 释放加载过程中创建的对象地址。
    release() { for (const url of urls.values()) URL.revokeObjectURL(url); }
  };
}

