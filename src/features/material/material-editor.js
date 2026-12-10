import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { Material } from '@babylonjs/core/Materials/material.js';
import { loadImageTexture } from '../../shared/image-texture.js';
import { materialStrengthLimits } from './materials.js';

const slots = ['baseColor', 'metallic', 'roughness', 'normal', 'ao', 'emissive', 'comeMask'];
const channels = ['rgb', 'r', 'g', 'b', 'a'];
const components = ['', 'r', 'g', 'b', 'a'];
const scalarSlots = ['metallic', 'roughness', 'ao'];
const unityRouting = { metallic: 'r', ao: 'g', roughness: 'a', smoothness: true };
const blendModes = {
  alpha: Constants.ALPHA_LAYER_ACCUMULATE,
  premultiply: Constants.ALPHA_PREMULTIPLIED_PORTERDUFF,
  additive: Constants.ALPHA_ADD,
  multiply: Constants.ALPHA_MULTIPLY,
};
const originalMask = new WeakMap();
const normalize = value => value.normalize('NFC').toLowerCase().replaceAll('\\', '/');
const dirOf = file => normalize(file.webkitRelativePath || '').split('/').slice(0, -1).join('/');
const stemOf = file => normalize(file.name).replace(/\.[^.]+$/, '');

// 保存原有的通道遮罩配置。
export async function loadOriginalMasks(asset, primary, entries, materialMask, signal, warnings) {
  if (!materialMask && !/\.fbx$/i.test(primary?.name || '')) return;
  for (const mat of asset.materials) {
    let file = materialMask;
    if (!file && mat.name) {
      const dir = dirOf(primary);
      const subdir = dir ? dir + '/textures' : 'textures';
      const prefix = stemOf(primary) + '_' + normalize(mat.name) + '_';
      const found = entries.filter(f => /\.(?:png|jpe?g|webp|avif|bmp)$/i.test(f.name)
        && (!f.webkitRelativePath || [dir, subdir].includes(dirOf(f)))
        && [prefix + 'comemask', prefix + 'compmask'].includes(stemOf(f)));
      if (found.length === 1) file = found[0];
    }
    if (!file) continue;
    signal.throwIfAborted();
    try {
      const tex = await loadImageTexture(file, mat.getScene(), Boolean(materialMask));
      originalMask.set(mat,tex);
      mat.onDisposeObservable.addOnce(() => tex.dispose());
    } catch (error) { warnings.push(error.message); }
    signal.throwIfAborted();
  }
}

// 整理材质使用的贴图来源名称。
function sourceNames(mat, maps) {
  const packed = mat.metallicTexture?.name;
  const unity = mat.pluginManager?.getPlugin('UnitySmoothness');
  const named = (name, channel) => name && channel ? name + ' · ' + channel : '';
  return {
    baseColor: mat.albedoTexture?.name || '',
    emissive: mat.emissiveTexture?.name || '',
    metallic: maps && !maps.orm ? maps.metallic?.name || '' : named(packed, mat.useMetallnessFromMetallicTextureBlue ? 'B' : 'R'),
    roughness: maps && !maps.orm ? maps.roughness?.name || '' : named(packed, unity ? '1−A' : mat.useRoughnessFromMetallicTextureAlpha ? 'A' : mat.useRoughnessFromMetallicTextureGreen ? 'G' : ''),
    normal: mat.bumpTexture?.name || '',
    ao: mat.ambientTexture?.name || (mat.useAmbientOcclusionFromMetallicTextureRed ? named(packed,'R') : ''),
    comeMask: originalMask.get(mat)?.name || ''
  };
}

// 记录用于编辑和恢复的材质初始状态。
function capture(mat) {
  const saved = {
    emissiveTexture: mat.emissiveTexture,
    emissiveColor: mat.emissiveColor,
    backFaceCulling: mat.backFaceCulling,
    cullBackFaces: mat.cullBackFaces,
    twoSidedLighting: mat.twoSidedLighting,
    alpha: mat.alpha,
    transparencyMode: mat.transparencyMode,
    alphaMode: mat.alphaMode,
    alphaCutOff: mat.alphaCutOff,
  };
  for (const key of ['albedoTexture','albedoColor','metallic','roughness','bumpTexture','invertNormalMapX','invertNormalMapY','ambientTexture','ambientTextureStrength','useAmbientInGrayScale','useAmbientOcclusionFromMetallicTextureRed','unlit']) saved[key] = mat[key];
  return saved;
}

// 读取当前材质的透明和混合设置。
function readSurface(mat, source) {
  const transparent = mat.needAlphaBlending();
  const blendingMode = Object.keys(blendModes).find(key => blendModes[key] === mat.alphaMode);
  return {
    surfaceType: transparent ? 'transparent' : 'opaque',
    blendingMode: blendingMode || (mat.alphaMode === Constants.ALPHA_PREMULTIPLIED ? 'premultiply' : 'alpha'),
    alphaClipping: mat.transparencyMode == null && transparent ? false : mat.needAlphaTesting(),
    alphaCutoff: source?.cutoff ?? mat.alphaCutOff,
  };
}

// 判断材质是否具备可用的透明信息。
function checkAlpha(value) {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('Alpha 和裁切阈值需在 0 到 1 之间。');
}

// 更新材质渲染使用的表面属性。
function applySurface(record) {
  const { mat, surface, baseAlpha } = record;
  const transparent = surface.surfaceType === 'transparent';
  // 不透明时只记住用户填的 A。打开透明或裁切后再交给着色器。
  mat.alpha = transparent || surface.alphaClipping ? baseAlpha : 1;
  if (transparent) {
    mat.transparencyMode = surface.alphaClipping ? Material.MATERIAL_ALPHATESTANDBLEND : Material.MATERIAL_ALPHABLEND;
    mat.alphaMode = blendModes[surface.blendingMode];
  } else {
    mat.transparencyMode = surface.alphaClipping ? Material.MATERIAL_ALPHATEST : Material.MATERIAL_OPAQUE;
    mat.alphaMode = Constants.ALPHA_COMBINE;
  }
  mat.alphaCutOff = surface.alphaCutoff;
  if (!record.surfaceEdited) record.plugin?.markAllDefinesAsDirty();
  record.surfaceEdited = true;
}

// 解析通道当前生效的配置。
function effective(record, slot) {
  if (!record || !scalarSlots.includes(slot)) return null;
  if (record.overrides[slot]) return { texture: record.overrides[slot], component: 'r', invert: false };
  const component = record.maskRouting[slot];
  if (!record.mask || !component) return null;
  return { texture: record.mask, component, invert: slot === 'roughness' && record.maskRouting.smoothness };
}

// 读取材质的通道强度设置。
function strengthState(record, slot) {
  const { mat, strengths } = record;
  let value = 1, canAdjustStrength = true;
  if (slot === 'normal') {
    canAdjustStrength = Boolean(mat.bumpTexture);
    value = mat.bumpTexture?.level ?? 1;
  } else if (slot === 'ao') {
    canAdjustStrength = Boolean(mat.ambientTexture || mat.useAmbientOcclusionFromMetallicTextureRed && mat.metallicTexture);
    value = mat.ambientTextureStrength ?? 1;
  } else if (!effective(record, slot)) {
    if (slot === 'metallic') value = mat.metallic ?? (mat.metallicTexture ? 1 : 0);
    else if (!mat.pluginManager?.getPlugin('UnitySmoothness')) value = mat.roughness ?? (1 - (mat.microSurface ?? 1));
  }
  return { strength: Math.min(materialStrengthLimits[slot], Math.max(0, strengths[slot] ?? value)), canAdjustStrength };
}

// 将通道强度同步到渲染状态。
function applyStrengths(record, metallic = effective(record, 'metallic'), roughness = effective(record, 'roughness'), ao = effective(record, 'ao')) {
  const { mat, original, overrides, strengths } = record;
  // 调整高光与光泽度材质的金属度时，沿用手动指定金属度贴图的流程。
  const convertSpecGloss = !record.wasMetallic && (metallic || strengths.metallic > 0);
  const metalValue = record.wasMetallic || convertSpecGloss ? strengths.metallic : undefined;
  mat.metallic = metalValue ?? (convertSpecGloss ? (metallic ? 1 : 0) : original.metallic);
  mat.roughness = record.wasMetallic || convertSpecGloss
    ? strengths.roughness ?? (convertSpecGloss ? 1 - (mat.microSurface ?? 1) : original.roughness)
    : original.roughness;
  mat.ambientTextureStrength = strengths.ao ?? (ao ? 1 : original.ambientTextureStrength);
  mat.unlit = original.unlit && !metallic && !roughness && !overrides.normal && !ao &&
    strengths.metallic === undefined && strengths.roughness === undefined && !(mat.bumpTexture && strengths.normal !== undefined);
}

// 把编辑状态应用到材质。
function apply(record) {
  const { mat, original, overrides } = record;
  record.mask = overrides.comeMask || originalMask.get(mat) || null;
  const ao = effective(record, 'ao'), metallic = effective(record, 'metallic'), roughness = effective(record, 'roughness');
  mat.albedoTexture = overrides.baseColor || original.albedoTexture;
  mat.albedoColor = record.tint ?? (overrides.baseColor ? record.white : original.albedoColor);
  // 自发光贴图只调制颜色。换图时保留当前颜色和模型自带的发光强度，黑色仍然不发光。
  mat.emissiveTexture = overrides.emissive || original.emissiveTexture;
  mat.bumpTexture = overrides.normal || original.bumpTexture;
  const rh = mat.getScene().useRightHandedSystem;
  mat.invertNormalMapX = overrides.normal ? !rh : original.invertNormalMapX;
  mat.invertNormalMapY = overrides.normal ? rh !== /(?:normal|nrm)[ _.-]*(?:dx|directx)|directx/i.test(overrides.normal.name) : original.invertNormalMapY;
  mat.ambientTexture = ao?.texture || original.ambientTexture;
  mat.useAmbientInGrayScale = ao ? true : original.useAmbientInGrayScale;
  mat.useAmbientOcclusionFromMetallicTextureRed = ao ? false : original.useAmbientOcclusionFromMetallicTextureRed;
  applyStrengths(record, metallic, roughness, ao);
  // 用统一变量传递通道分量的映射关系。
  // 检查着色器的编译宏仅取决于这三个采样器是否存在。
  const defines = +Boolean(overrides.metallic) + 2 * Boolean(overrides.roughness) + 4 * Boolean(record.mask);
  if (record.defines !== defines) record.plugin?.markAllDefinesAsDirty();
  record.defines = defines;
}

// 管理逐材质的编辑状态与贴图覆盖。
export function createMaterialEditor(onChange) {
  const records = new Map();
  const key = mat => String(mat.uniqueId);
  // 查找指定材质的编辑记录。
  function get(id) {
    const record = records.get(String(id));
    if (!record) throw new Error('所选材质已切换，请重新选择。');
    return record;
  }
  // 清理已有材质的编辑记录。
  function clear() {
    for (const record of records.values()) {
      const owned = Object.values(record.overrides);
      record.overrides = {};
      record.maskRouting = {};
      record.strengths = {};
      record.tint = null;
      apply(record);
      const { mat, original } = record;
      mat.emissiveColor = original.emissiveColor;
      mat.backFaceCulling = original.backFaceCulling;
      mat.cullBackFaces = original.cullBackFaces;
      mat.twoSidedLighting = original.twoSidedLighting;
      mat.alpha = original.alpha;
      mat.transparencyMode = original.transparencyMode;
      mat.alphaMode = original.alphaMode;
      mat.alphaCutOff = original.alphaCutOff;
      if (record.surfaceEdited) {
        record.surfaceEdited = false;
        record.plugin?.markAllDefinesAsDirty();
      }
      owned.forEach(tex => tex.dispose());
    }
    records.clear();
  }
  return {
    clear,
    // 取得指定材质对象。
    material(id) { return records.get(String(id))?.mat; },
    // 读取底色的透明度。
    baseAlpha(id) { return get(id).baseAlpha; },
    // 设置底色的透明度。
    setBaseAlpha(id, value) {
      const record = get(id);
      checkAlpha(value);
      if (record.baseAlpha === value) return;
      record.baseAlpha = value;
      applySurface(record);
    },
    // 读取表面渲染属性。
    surface(id) { return { ...get(id).surface }; },
    // 设置混合模式和透明裁切等属性。
    setSurface(id, patch) {
      const record = get(id);
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
          Object.keys(patch).some(key => !Object.hasOwn(record.surface, key))) {
        throw new Error('无效的表面设置。');
      }
      const next = { ...record.surface, ...patch };
      if (!['opaque', 'transparent'].includes(next.surfaceType) || typeof next.blendingMode !== 'string' || !Object.hasOwn(blendModes, next.blendingMode) ||
          typeof next.alphaClipping !== 'boolean') throw new Error('请选择有效的表面和混合模式。');
      if (Object.hasOwn(patch, 'alphaCutoff')) checkAlpha(next.alphaCutoff);
      if (Object.keys(patch).every(key => next[key] === record.surface[key])) return;
      record.surface = next;
      applySurface(record);
    },
    // 读取当前显示的面向。
    renderFace(id) {
      const { mat } = get(id);
      if (!mat.backFaceCulling) return 'both';
      return mat.cullBackFaces ? 'front' : 'back';
    },
    // 更新正面、背面或双面的显示方式。
    setRenderFace(id, value) {
      const { mat } = get(id);
      if (!['front', 'back', 'both'].includes(value)) throw new Error('请选择正面、背面或双面。');
      // 正反面沿用模型原有的三角形绕序。选正面就剔除背面，选背面则反过来。
      mat.backFaceCulling = value !== 'both';
      mat.cullBackFaces = value !== 'back';
      // 双面沿用 glTF 的做法，让背面用翻转后的法线参与光照。
      mat.twoSidedLighting = value === 'both';
    },
    // 读取材质底色。
    baseColor(id) {
      const record = get(id);
      return (record.mat.albedoColor || record.white).toGammaSpace(true).toHexString();
    },
    // 更新材质底色。
    setBaseColor(id, hex) {
      const record = get(id);
      if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) throw new Error('请选择有效的底色。');
      record.tint = Color3.FromHexString(hex).toLinearSpace(true);
      record.mat.albedoColor = record.tint;
    },
    // 读取材质自发光颜色。
    emissiveColor(id) {
      return get(id).mat.emissiveColor.toGammaSpace(true).toHexString();
    },
    // 更新材质自发光颜色。
    setEmissiveColor(id, hex) {
      const { mat } = get(id);
      if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) throw new Error('请选择有效的自发光颜色。');
      mat.emissiveColor = Color3.FromHexString(hex).toLinearSpace(true);
    },
    // 登记可编辑的材质。
    register(mat, invertY, maps, source) {
      const record = { mat, invertY, original: capture(mat), sourceNames: sourceNames(mat, maps), wasMetallic: mat.isMetallicWorkflow(),
        surface: readSurface(mat, source), surfaceEdited: false, baseAlpha: source?.alpha ?? mat.alpha,
        overrides: {}, changes: {}, strengths: {}, tint: null, maskRouting: { ...unityRouting }, channel: 'rgb', plugin: null, white: Color3.White() };
      records.set(key(mat), record);
      apply(record);
      return record;
    },
    // 列出当前登记的材质。
    list() {
      return [...records].map(([id, r]) => ({id, name: r.mat.name || '未命名材质', maskChannel: r.channel, maskRouting: { ...r.maskRouting },
        slots: Object.fromEntries(slots.map(slot => {
          const route = effective(r, slot);
          const routedName = route && route.texture === r.mask ? route.texture.name + ' · ' + (route.invert ? '1−' : '') + route.component.toUpperCase() : '';
          return [slot, { name: r.overrides[slot]?.name || routedName || r.sourceNames[slot],
            originalName: r.sourceNames[slot], overridden: Boolean(r.overrides[slot]),
            ...(Object.hasOwn(materialStrengthLimits, slot) && strengthState(r, slot)) }];
        })) }));
    },
    // 查询通道的遮罩配置。
    mask(mat) {
      const r = mat && records.get(key(mat));
      return { texture: r?.mask || null, channel: r?.channel.toUpperCase() || 'RGB' };
    },
    // 查询用户指定的贴图覆盖。
    override(mat, slot) { return mat && records.get(key(mat))?.overrides[slot] || null; },
    // 查询通道实际使用的配置。
    effective(mat, slot) { return effective(mat && records.get(key(mat)), slot); },
    // 读取指定通道的强度。
    strength(mat, slot) { return mat && records.get(key(mat))?.strengths[slot]; },
    // 设置指定通道的强度。
    setStrength(id, slot, value) {
      const r = get(id);
      if (!Object.hasOwn(materialStrengthLimits, slot)) throw new Error('该通道不支持调节强度。');
      const max = materialStrengthLimits[slot];
      if (!Number.isFinite(value) || value < 0 || value > max) throw new Error('强度需在 0 到 ' + max + ' 之间。');
      if (r.strengths[slot] === value) return;
      r.strengths[slot] = value;
      applyStrengths(r);
    },
    // 指定贴图分量如何映射到材质通道。
    async setRouting(id, value) {
      const r = get(id);
      if (!value || !scalarSlots.every(slot => components.includes(value[slot])) || typeof value.smoothness !== 'boolean')
        throw new Error('请选择有效的遮罩分量和粗糙度方向。');
      r.maskRouting = { metallic: value.metallic, roughness: value.roughness, ao: value.ao, smoothness: value.smoothness };
      apply(r);
      onChange();
    },
    // 改变材质通道绑定。
    setChannel(id, value) {
      const r = get(id), ch = String(value).toLowerCase();
      if (!channels.includes(ch)) throw new Error('未知的遮罩通道。');
      r.channel = ch;
    },
    // 设置或清除通道使用的贴图。
    async setMap(id, slot, file) {
      const r = get(id);
      if (!slots.includes(slot)) throw new Error('未知的贴图通道。');
      const request = Symbol(slot);
      r.changes[slot] = request;
      const ref = ({
        baseColor: r.original.albedoTexture, emissive: r.original.emissiveTexture,
        normal: r.original.bumpTexture, ao: r.original.ambientTexture,
        metallic: r.mat.metallicTexture, roughness: r.mat.metallicTexture,
      })[slot];
      const color = slot === 'baseColor' || slot === 'emissive';
      const next = file == null ? null : await loadImageTexture(file, r.mat.getScene(), ref?.invertY ?? r.invertY, color, ref);
      if (slot === 'emissive' && ref && next) next.level = ref.level;
      if (records.get(String(id)) !== r || r.changes[slot] !== request) {
        next?.dispose();
        throw new DOMException('材质操作已被新的选择取代', 'AbortError');
      }
      const previous = r.overrides[slot];
      if (previous && next && previous.name === next.name && previous.getInternalTexture() === next.getInternalTexture()) {
        next.dispose();
        return false;
      }
      if (next) r.overrides[slot] = next;
      else delete r.overrides[slot];
      apply(r);
      onChange();
      previous?.dispose();
      return true;
    }
  };
}
