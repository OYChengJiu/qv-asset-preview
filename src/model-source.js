import { fetchFnOSDependency } from './fnos.js';
import assimpScript from 'assimpjs/dist/assimpjs.js?url';
import assimpWasm from 'assimpjs/dist/assimpjs.wasm?url';

const projectAsset = path => new URL(import.meta.env.BASE_URL + path, document.baseURI).href;
export const studioEnvironment = () => projectAsset('engine/studio_v01.env');
const emptyImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB1sAAAAASUVORK5CYII=';

async function convert(primary, files, signal) {
  const worker = new Worker(projectAsset('engine/convert_v01.js'));
  try {
    return await new Promise((resolve, reject) => {
      signal.throwIfAborted();
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      worker.onerror = e => reject(new Error(e.message || '浏览器无法启动离线模型转换器。'));
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data);
      worker.postMessage({
        primary,
        // Assimp needs material libraries. External bitmaps are resolved in the glTF pass.
        sidecars: files.filter(file => /\.mtl$/i.test(file.name)),
        script: new URL(assimpScript, document.baseURI).href,
        wasm: new URL(assimpWasm, document.baseURI).href
      });
    });
  } finally {
    worker.terminate();
  }
}

function normalized(path) {
  let text = path;
  try { text = decodeURIComponent(path); } catch { /* A literal percent is legal in a filename. */ }
  const out = [];
  for (const component of text.replaceAll('\\', '/').toLowerCase().split('/')) {
    if (component === '..') out.pop();
    else if (component && component !== '.') out.push(component);
  }
  return out.join('/');
}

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

function whiteModel(file, doc, binStart) {
  // Keep primitive material indices and modes so they can be matched after loading.
  const json = new TextEncoder().encode(JSON.stringify({
    ...doc, images: [], textures: [],
    materials: doc.materials?.map(({ name, doubleSided }) => ({
      name, doubleSided, pbrMetallicRoughness: { baseColorFactor: [.82, .82, .82, 1], metallicFactor: 0, roughnessFactor: .72 },
    })),
  }));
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

export async function modelSource(primary, entries, signal) {
  let file = primary;
  const files = Array.from(entries || []);
  const warnings = [];
  if (/\.(fbx|obj)$/i.test(file.name)) {
    const converted = await convert(primary, files, signal);
    file = new File([converted.glb], 'converted.glb');
    warnings.push(...converted.warnings);
  }
  const { doc, binStart } = await gltfHeader(file);
  const unsupported = ['KHR_draco_mesh_compression','EXT_meshopt_compression','KHR_meshopt_compression','KHR_texture_basisu'];
  const compression = doc.extensionsRequired?.find(ext => unsupported.includes(ext));
  if (compression) throw new Error('此离线版本无法解码 ' + compression + '，请导出未压缩的 glTF / GLB。');
  const hasGeometry = doc.meshes?.some(mesh => mesh.primitives?.length);
  if (!hasGeometry) throw new Error('模型中没有可显示的网格。');
  const urls = new Map();
  const fromFolder = normalized(primary.webkitRelativePath || primary.name).split('/').slice(0, -1).join('/');
  const imageUris = new Set((doc.images || []).filter(i => i.uri).map(i => normalized(i.uri)));
  const staged = Boolean(doc.images?.length || /\.fbx$/i.test(primary.name));
  const paths = files.map(f => ({ file: f, path: normalized(f.webkitRelativePath || f.name) }));
  let previewPaths = null;
  // Babylon passes the loader root separately, including for files opened via the NAS association.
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
    file, first: staged ? whiteModel(file, doc, binStart) : file, staged, warnings,
    usePreviewFiles(files) {
      previewPaths = files?.map(file => ({ file, path: normalized(file.webkitRelativePath || file.name) })) ?? null;
    },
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
    release() { for (const url of urls.values()) URL.revokeObjectURL(url); }
  };
}

