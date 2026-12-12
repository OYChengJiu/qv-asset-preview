import { extension } from '../../app/preview-formats.js';
import { references } from '../../platform/fnos/fnos.js';
import { packageLimits } from './unity-package-reader.js';

const allowed = {
  gltf: /\.(?:bin|png|jpe?g|webp|avif|bmp|gif)$/i,
  obj: /\.mtl$/i,
  mtl: /\.(?:png|jpe?g|webp|avif|bmp|gif)$/i,
};
const folder = path => path.slice(0, path.lastIndexOf('/') + 1);
const key = path => path.normalize('NFC').toLowerCase();
const tooLarge = () => new Error('模型和配套文件合计超过 256 MiB，无法在包内预览。');

function addUnique(index, name, item) {
  index.set(name, index.has(name) ? null : item);
}

// GLB 只读第一块的 JSON，几何和内嵌图片都不需要展开。
async function glbJson(file) {
  const header = new DataView(await file.slice(0, 20).arrayBuffer());
  if (header.byteLength < 20 || header.getUint32(0, true) !== 0x46546c67 ||
      header.getUint32(4, true) !== 2 || header.getUint32(16, true) !== 0x4e4f534a)
    throw new Error('无法读取 GLB 2.0 文件头。');
  const length = header.getUint32(12, true);
  if (length > file.size - 20) throw new Error('GLB 文件数据不完整。');
  return file.slice(20, 20 + length);
}

// 允许指向包内的上级目录，拒绝越出包根、绝对路径和外部地址。
function resolvePath(parent, reference) {
  const parts = folder(parent).split('/').filter(Boolean);
  for (const part of reference.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return key(parts.join('/'));
}

// 与 fbx-materials 的「模型名_材质名_通道」和贴图目录规则一致。
function fbxMaps(path, index) {
  const dir = folder(path);
  const prefix = path.slice(dir.length, -4) + '_';
  const slots = {
    basemap: 'base', basecolor: 'base', albedo: 'base',
    normal: 'normal', normalgl: 'normal', normaldx: 'normal',
    ao: 'ao', ambientocclusion: 'ao', metallicsmoothness: 'metal',
  };
  const matches = new Map();
  for (const [name, item] of index) {
    const parent = folder(name);
    if (parent !== dir && parent !== dir + 'textures/') continue;
    const base = name.slice(parent.length);
    if (!base.startsWith(prefix)) continue;
    const match = /^(.+)_([a-z]+)\.(png|jpe?g|webp|avif|bmp)$/.exec(base.slice(prefix.length));
    if (!match || !Object.hasOwn(slots, match[2])) continue;
    const [, material, channel, format] = match;
    if (channel === 'metallicsmoothness' && !['png', 'webp', 'avif'].includes(format)) continue;
    addUnique(matches, material + '_' + slots[channel], item);
  }
  return [...matches.values()].filter(Boolean);
}

// 每次 read 需要顺序扫描一次包。先合并同一层的引用，再按 GUID 提取唯一匹配的文件。
export async function modelDependencies(entry, file, entries, read, signal) {
  signal?.throwIfAborted();
  const ext = extension(entry.path);
  let remaining = packageLimits.extracted - file.size;
  if (remaining < 0) throw tooLarge();
  if (!['gltf', 'glb', 'obj', 'fbx'].includes(ext)) return [];
  const index = new Map();
  for (const item of entries) {
    if (item.directory || !Number.isSafeInteger(item.size) || item.size < 0) continue;
    if (!allowed.gltf.test(item.path) && !allowed.obj.test(item.path)) continue;
    addUnique(index, key(item.path), item);
  }

  async function batch(items) {
    signal?.throwIfAborted();
    if (!items.length) return [];
    for (const item of items) {
      remaining -= item.size;
      if (remaining < 0) throw tooLarge();
    }
    const files = await read(items, signal);
    signal?.throwIfAborted();
    return files;
  }

  async function collect(parent, source, type, matches) {
    signal?.throwIfAborted();
    for (let ref of await references(source, type, false)) {
      ref = ref.trim().replace(/^"(.*)"$/, '$1');
      if (type === 'gltf') {
        try { ref = decodeURIComponent(ref); } catch { continue; }
      }
      ref = ref.replaceAll('\\', '/');
      if (ref.startsWith('/') || /[:\x00-\x1f\x7f]/.test(ref)) continue;
      if (!allowed[type].test(ref)) continue;
      const path = resolvePath(parent, ref);
      if (!path) continue;
      let item = index.get(path);
      // 部分导出器的贴图路径以 OBJ 目录或 Unity 项目根目录为基准。
      if (item === undefined && type === 'mtl') item = index.get(resolvePath(entry.path, ref));
      if (item === undefined && /^(?:assets|packages)\//i.test(ref)) item = index.get(resolvePath('', ref));
      if (item) matches.add(item);
    }
  }

  if (ext === 'fbx') return batch(fbxMaps(key(entry.path), index));
  const dependencies = new Set();
  if (ext !== 'obj') {
    await collect(entry.path, ext === 'glb' ? await glbJson(file) : file, 'gltf', dependencies);
    return batch([...dependencies]);
  }
  await collect(entry.path, file, 'obj', dependencies);
  // Assimp 仅按文件名查材质库，同名库会被转换器跳过。
  const names = new Map();
  for (const item of dependencies) addUnique(names, key(item.path.split('/').pop()), item);
  const materials = [...names.values()].filter(Boolean);
  const libraries = await batch(materials);
  const textures = new Set();
  for (const [i, library] of libraries.entries()) await collect(materials[i].path, library, 'mtl', textures);
  return [...libraries, ...await batch([...textures])];
}
