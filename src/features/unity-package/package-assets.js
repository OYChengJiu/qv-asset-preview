import { decodedImageFormats, extension, modelFormats } from '../../app/preview-formats.js';
import { decodeImageFile } from '../image/image-preview.js';
import { isTextureFile } from '../material/materials.js';
import { modelDependencies } from './model-dependencies.js';
import { packageLimits } from './unity-package-reader.js';

const mime = new Map(Object.entries({
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', gif: 'image/gif',
}));

export function packageKind(entry) {
  if (!entry?.guid || entry.directory || !(entry.size > 0)) return '';
  const ext = extension(entry.path);
  if (modelFormats.has(ext)) return 'model';
  if (isTextureFile({ name: entry.path }) || decodedImageFormats.has(ext)) return 'texture';
  return '';
}

// 索引里只保存清单。按 GUID 读取正文，避免同名文件或重复路径互相覆盖。
export function createPackageAssets(entries, extract) {
  const textures = entries.filter(entry => packageKind(entry) === 'texture');
  let lastModel;

  async function read(items, signal) {
    signal.throwIfAborted();
    if (!items.length) return [];
    if (items.reduce((total, entry) => total + entry.size, 0) > packageLimits.extracted)
      throw new Error('所选资源超过 256 MiB 预览上限。');
    const result = await extract(items.map(entry => entry.guid), signal);
    signal.throwIfAborted();
    const paths = new Map(result.entries.map(entry => [entry.guid, entry.path]));
    return items.map(({ guid, path, size }) => {
      const blob = result.files.get(guid);
      if (paths.get(guid) !== path || blob?.size !== size)
        throw new Error('资源包内容已变化，请重新打开资源包。');
      const name = path.slice(path.lastIndexOf('/') + 1);
      const file = new File([blob], name, { type: mime.get(extension(name)) || 'application/octet-stream' });
      Object.defineProperty(file, 'webkitRelativePath', { value: path });
      return file;
    });
  }

  async function readPackageTexture(entry, signal) {
    const [file] = await read([entry], signal);
    return decodeImageFile(file, signal);
  }

  async function open(entry, signal) {
    const kind = packageKind(entry);
    if (!kind) throw new Error('此资源不支持直接预览。');
    const [file] = await read([entry], signal);
    const asset = { kind, file, filename: file.name, packagePath: entry.path };
    if (kind === 'texture') return asset;
    const related = await modelDependencies(entry, file, entries, read, signal);
    signal.throwIfAborted();
    // 复用最近一个模型的对象标识，让材质面板在返回目录后仍能恢复手动选择。
    if (lastModel?.guid !== entry.guid) lastModel = { guid: entry.guid };
    return Object.assign(lastModel, asset, {
      companions: [file, ...related], packageTextures: textures, readPackageTexture,
    });
  }
  return { open };
}
