import { findTextureSets, isSubstanceFile, isTextureFile } from '../features/material/materials.js';

import { decodedImageFormats, extension, isAudio, modelFormats } from './preview-formats.js';

// 按文件类型归类预览项并识别配套贴图。
export function catalogFiles(collection, preferred) {
  const files = Array.from(collection);
  const incoming = [];
  for (const file of files) {
    const format = extension(file.name);
    let kind;
    if (format === 'unitypackage') kind = 'package';
    else if (modelFormats.has(format)) kind = 'model';
    else if (isSubstanceFile(file)) kind = 'material';
    else if (isTextureFile(file) || decodedImageFormats.has(format)) kind = 'texture';
    else if (isAudio(file.name)) kind = 'audio';
    if (kind) incoming.push({ kind, file, filename: file.name, companions: files });
  }
  // 一组散贴图也能直接预览成材质球，原来的单张图还是可以打开。
  for (const set of findTextureSets(files)) {
    const file = Object.values(set.maps).find(value => value instanceof Blob);
    if (file) incoming.push({ kind: 'material', file, filename: set.name, title: set.name, companions: files, set });
  }
  // 从飞牛点开的文件单独列出来，同批读到的贴图还留在 companions 里。
  const primary = preferred && incoming.find(asset => asset.file === preferred && !asset.set);
  const selected = primary ||
    (files.length === 1 && incoming.find(asset => asset.kind === 'texture')) ||
    incoming.find(asset => asset.kind === 'model' || isSubstanceFile(asset.file)) ||
    incoming.find(asset => asset.set) ||
    incoming[0];
  return { assets: primary ? [primary] : incoming, selected };
}
