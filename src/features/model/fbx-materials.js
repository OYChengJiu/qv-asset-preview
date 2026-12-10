import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase.js';
import { loadImageTexture } from '../../shared/image-texture.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';

// Unity 的透明度通道存的是光滑度。直接在着色器里读原图，透明像素的红色通道仍保留金属度。
class UnitySmoothness extends MaterialPluginBase {
  // 登记读取 FBX 金属度和光滑度的材质插件。
  constructor(material) { super(material, 'UnitySmoothness', 180, {}, true, true); }
  // 提供贴图通道解码所需的着色器代码。
  getCustomCode(stage) {
    return stage === 'fragment' ? {
      CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS:
        '#if defined(REFLECTIVITY) && defined(METALLICWORKFLOW)\nmetallicRoughness.g = 1.0 - surfaceMetallicOrReflectivityColorMap.a;\n#endif'
    } : null;
  }
}

const normalize = value => value.normalize('NFC').toLowerCase().replaceAll('\\', '/');
const parentOf = file => normalize(file.webkitRelativePath || '').split('/').slice(0, -1).join('/');
const stem = name => normalize(name).replace(/\.[^.]*$/, '');
const channels = new Map([
  ['basemap', 'albedoTexture'], ['basecolor', 'albedoTexture'], ['albedo', 'albedoTexture'],
  ['normal', 'bumpTexture'], ['normalgl', 'bumpTexture'], ['normaldx', 'bumpTexture'],
  ['ao', 'ambientTexture'], ['ambientocclusion', 'ambientTexture'],
  ['metallicsmoothness', 'metallicTexture']
]);
const channelLabel = { albedoTexture: '基础色', bumpTexture: '法线', ambientTexture: 'AO', metallicTexture: '金属度与光滑度' };

// 按材质和通道筛选候选贴图。
function candidates(primary, materialName, entries) {
  const prefix = stem(primary.name) + '_' + normalize(materialName) + '_';
  const dir = parentOf(primary), textures = dir ? dir + '/textures' : 'textures';
  const result = new Map();
  for (const file of entries) {
    if (!/\.(?:png|jpe?g|webp|avif|bmp)$/i.test(file.name)) continue;
    if (file.webkitRelativePath && parentOf(file) !== dir && parentOf(file) !== textures) continue;
    const name = stem(file.name);
    if (!name.startsWith(prefix)) continue;
    const slot = channels.get(name.slice(prefix.length));
    if (!slot || (slot === 'metallicTexture' && !/\.(?:png|webp|avif)$/i.test(file.name))) continue;
    // 同一通道找到多张候选图时，留给用户手动选，避免贴错。
    result.set(slot, result.has(slot) ? null : file);
  }
  return result;
}

// 把匹配到的配套贴图绑定到导入材质。
export async function bindFbxMaps(asset, primary, entries, warnings, signal) {
  if (!/\.fbx$/i.test(primary.name)) return;
  const scene = asset.scene;
  for (const mat of asset.materials) {
    if (!mat.name || mat.getClassName() !== 'PBRMaterial') continue;
    const matched = candidates(primary, mat.name, entries);
    const applied = [];
    for (const [slot, file] of matched) {
      if (!file || mat[slot]) continue;
      if (slot === 'ambientTexture' && mat.metallicTexture && mat.useAmbientOcclusionFromMetallicTextureRed) continue;
      signal.throwIfAborted();
      try {
        const tex = await loadImageTexture(file, scene, false, slot === 'albedoTexture');
        scene.removeTexture(tex);
        asset.textures.push(tex);
        signal.throwIfAborted();
        mat[slot] = tex;
        if (slot === 'albedoTexture') mat.albedoColor = Color3.White();
        if (slot === 'bumpTexture') {
          mat.invertNormalMapX = !scene.useRightHandedSystem;
          mat.invertNormalMapY = scene.useRightHandedSystem !== /normaldx\./i.test(file.name);
        }
        if (slot === 'metallicTexture') {
          new UnitySmoothness(mat);
          mat.useMetallnessFromMetallicTextureBlue = false;
          mat.useRoughnessFromMetallicTextureAlpha = true;
          mat.useRoughnessFromMetallicTextureGreen = false;
          mat.useAmbientOcclusionFromMetallicTextureRed = false;
          mat.metallic = mat.roughness = 1;
        }
        applied.push(channelLabel[slot]);
      } catch (error) {
        signal.throwIfAborted();
        warnings.push('无法加载贴图 ' + file.name + '，保留其余材质通道。');
      }
    }
    if (applied.length) warnings.push(mat.name + ' 已关联 ' + applied.join('、') + '。');
  }
}
