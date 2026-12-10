import { inspectSubstance } from './materials.js';

// 准备材质包的贴图与预览所需资源。
export async function prepareMaterial(asset) {
  if (asset.set) return { maps: asset.set.maps, preview: null, details: '' };

  // 切换通道或预览形状时，沿用这个材质包已读出的贴图和预览图。
  asset.inspection ??= await inspectSubstance(asset.file, asset.companions);
  const { textureSet, preview, message } = asset.inspection;
  const maps = textureSet?.maps || {};
  const details = Object.keys(maps).length ? '使用同名 PBR 贴图渲染材质。' : message;
  return { maps, preview, details };
}
