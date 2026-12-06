import { findTextureSets, isSubstanceFile, isTextureFile } from '../features/material/materials.js';

const ext = name => name.split('.').pop().toLowerCase();
const modelFormats = new Set(['fbx', 'gltf', 'glb', 'obj']);

export function catalogFiles(collection, preferred) {
  const files = Array.from(collection);
  const incoming = [];
  for (const file of files) {
    const format = ext(file.name);
    let kind;
    if (format === 'unitypackage') kind = 'package';
    else if (modelFormats.has(format)) kind = 'model';
    else if (isSubstanceFile(file)) kind = 'material';
    else if (isTextureFile(file)) kind = 'texture';
    if (kind) incoming.push({ kind, file, filename: file.name, companions: files });
  }
  // 一组散贴图也能直接预览成材质球，原来的单张图还是可以打开。
  for (const set of findTextureSets(files)) {
    const file = Object.values(set.maps).find(value => value instanceof Blob);
    if (file) incoming.push({ kind: 'material', file, filename: set.name, title: set.name, companions: files, set });
  }
  const primary = preferred && incoming.find(asset => asset.file === preferred && !asset.set);
  const selected = primary ||
    (files.length === 1 && incoming.find(asset => asset.kind === 'texture')) ||
    incoming.find(asset => asset.kind === 'model' || isSubstanceFile(asset.file)) ||
    incoming.find(asset => asset.set) ||
    incoming[0];
  return { assets: primary ? [primary] : incoming, selected };
}
