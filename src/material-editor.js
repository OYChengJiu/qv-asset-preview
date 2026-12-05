import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { loadImageTexture } from './image-texture.js';
import { materialStrengthLimits } from './materials.js';

const slots = ['baseColor', 'metallic', 'roughness', 'normal', 'ao', 'comeMask'];
const channels = ['rgb', 'r', 'g', 'b', 'a'];
const components = ['', 'r', 'g', 'b', 'a'];
const scalarSlots = ['metallic', 'roughness', 'ao'];
const unityRouting = { metallic: 'r', ao: 'g', roughness: 'a', smoothness: true };
const originalMask = new WeakMap();
const normalize = value => value.normalize('NFC').toLowerCase().replaceAll('\\', '/');
const dirOf = file => normalize(file.webkitRelativePath || '').split('/').slice(0, -1).join('/');
const stemOf = file => normalize(file.name).replace(/\.[^.]+$/, '');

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

function sourceNames(mat, maps) {
  const packed = mat.metallicTexture?.name;
  const unity = mat.pluginManager?.getPlugin('UnitySmoothness');
  const named = (name, channel) => name && channel ? name + ' · ' + channel : '';
  return {
    baseColor: mat.albedoTexture?.name || '',
    metallic: maps && !maps.orm ? maps.metallic?.name || '' : named(packed, mat.useMetallnessFromMetallicTextureBlue ? 'B' : 'R'),
    roughness: maps && !maps.orm ? maps.roughness?.name || '' : named(packed, unity ? '1−A' : mat.useRoughnessFromMetallicTextureAlpha ? 'A' : mat.useRoughnessFromMetallicTextureGreen ? 'G' : ''),
    normal: mat.bumpTexture?.name || '',
    ao: mat.ambientTexture?.name || (mat.useAmbientOcclusionFromMetallicTextureRed ? named(packed,'R') : ''),
    comeMask: originalMask.get(mat)?.name || ''
  };
}

function capture(mat) {
  const saved = {};
  for (const key of ['albedoTexture','albedoColor','metallic','roughness','bumpTexture','invertNormalMapX','invertNormalMapY','ambientTexture','ambientTextureStrength','useAmbientInGrayScale','useAmbientOcclusionFromMetallicTextureRed','unlit']) saved[key] = mat[key];
  return saved;
}

function effective(record, slot) {
  if (!record || !scalarSlots.includes(slot)) return null;
  if (record.overrides[slot]) return { texture: record.overrides[slot], component: 'r', invert: false };
  const component = record.maskRouting[slot];
  if (!record.mask || !component) return null;
  return { texture: record.mask, component, invert: slot === 'roughness' && record.maskRouting.smoothness };
}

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

function applyStrengths(record, metallic = effective(record, 'metallic'), roughness = effective(record, 'roughness'), ao = effective(record, 'ao')) {
  const { mat, original, overrides, strengths } = record;
  // Adjusted metalness on a spec/gloss material uses the same workflow as an assigned metal map.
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

function apply(record) {
  const { mat, original, overrides } = record;
  record.mask = overrides.comeMask || originalMask.get(mat) || null;
  const ao = effective(record, 'ao'), metallic = effective(record, 'metallic'), roughness = effective(record, 'roughness');
  mat.albedoTexture = overrides.baseColor || original.albedoTexture;
  mat.albedoColor = overrides.baseColor ? record.white : original.albedoColor;
  mat.bumpTexture = overrides.normal || original.bumpTexture;
  const rh = mat.getScene().useRightHandedSystem;
  mat.invertNormalMapX = overrides.normal ? !rh : original.invertNormalMapX;
  mat.invertNormalMapY = overrides.normal ? rh !== /(?:normal|nrm)[ _.-]*(?:dx|directx)|directx/i.test(overrides.normal.name) : original.invertNormalMapY;
  mat.ambientTexture = ao?.texture || original.ambientTexture;
  mat.useAmbientInGrayScale = ao ? true : original.useAmbientInGrayScale;
  mat.useAmbientOcclusionFromMetallicTextureRed = ao ? false : original.useAmbientOcclusionFromMetallicTextureRed;
  applyStrengths(record, metallic, roughness, ao);
  // Component routing is a uniform. Only the presence of these three samplers
  // participates in the inspection shader's compile-time defines.
  const defines = +Boolean(overrides.metallic) + 2 * Boolean(overrides.roughness) + 4 * Boolean(record.mask);
  if (record.defines !== defines) record.plugin?.markAllDefinesAsDirty();
  record.defines = defines;
}

export function createMaterialEditor(onChange) {
  const records = new Map();
  const key = mat => String(mat.uniqueId);
  function get(id) {
    const record = records.get(String(id));
    if (!record) throw new Error('所选材质已切换，请重新选择。');
    return record;
  }
  function clear() {
    for (const record of records.values()) {
      const owned = Object.values(record.overrides);
      record.overrides = {};
      record.maskRouting = {};
      record.strengths = {};
      apply(record);
      owned.forEach(tex => tex.dispose());
    }
    records.clear();
  }
  return {
    clear,
    register(mat, invertY, maps) {
      const record = { mat, invertY, original: capture(mat), sourceNames: sourceNames(mat, maps), wasMetallic: mat.isMetallicWorkflow(),
        overrides: {}, changes: {}, strengths: {}, maskRouting: { ...unityRouting }, channel: 'rgb', plugin: null, white: Color3.White() };
      records.set(key(mat), record);
      apply(record);
      return record;
    },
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
    mask(mat) {
      const r = mat && records.get(key(mat));
      return { texture: r?.mask || null, channel: r?.channel.toUpperCase() || 'RGB' };
    },
    override(mat, slot) { return mat && records.get(key(mat))?.overrides[slot] || null; },
    effective(mat, slot) { return effective(mat && records.get(key(mat)), slot); },
    strength(mat, slot) { return mat && records.get(key(mat))?.strengths[slot]; },
    setStrength(id, slot, value) {
      const r = get(id);
      if (!Object.hasOwn(materialStrengthLimits, slot)) throw new Error('该通道不支持调节强度。');
      const max = materialStrengthLimits[slot];
      if (!Number.isFinite(value) || value < 0 || value > max) throw new Error('强度需在 0 到 ' + max + ' 之间。');
      if (r.strengths[slot] === value) return;
      r.strengths[slot] = value;
      applyStrengths(r);
    },
    async setRouting(id, value) {
      const r = get(id);
      if (!value || !scalarSlots.every(slot => components.includes(value[slot])) || typeof value.smoothness !== 'boolean')
        throw new Error('请选择有效的遮罩分量和粗糙度方向。');
      r.maskRouting = { metallic: value.metallic, roughness: value.roughness, ao: value.ao, smoothness: value.smoothness };
      apply(r);
      onChange();
    },
    setChannel(id, value) {
      const r = get(id), ch = String(value).toLowerCase();
      if (!channels.includes(ch)) throw new Error('未知的遮罩通道。');
      r.channel = ch;
    },
    async setMap(id, slot, file) {
      const r = get(id);
      if (!slots.includes(slot)) throw new Error('未知的贴图通道。');
      const request = Symbol(slot);
      r.changes[slot] = request;
      const ref = ({ baseColor: r.original.albedoTexture, normal: r.original.bumpTexture, ao: r.original.ambientTexture, metallic: r.mat.metallicTexture, roughness: r.mat.metallicTexture })[slot];
      const next = file == null ? null : await loadImageTexture(file, r.mat.getScene(), ref?.invertY ?? r.invertY, slot === 'baseColor', ref);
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
