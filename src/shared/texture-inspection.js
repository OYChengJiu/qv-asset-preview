// 小缩略图和 UV 检查都从已经上传的贴图读像素，别再找 NAS 要一遍原图。
const wireModes = new Set(['pbr', 'raw', 'wireframe', 'uv', 'matcap', 'shapes']);
export const clamped = (value) => Math.max(0, Math.min(1, value));
export const gamma = (linear) => (linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055);
const linear = (srgb) => (srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4);
export const byte = (value) => Math.round(clamped(value) * 255);

export function describe(material, mode, viewer) {
  if (!material || wireModes.has(mode)) return { wireOnly: true };
  const packed = material.metallicTexture;
  const unity = Boolean(material.pluginManager?.getPlugin('UnitySmoothness'));
  const strength = viewer?.getMaterialStrength(material, mode);
  if (mode === 'comeMask') {
    const mask = viewer?.getMaterialMask(material);
    if (!mask?.texture) return { wireOnly: true, message: '此材质尚未指定 ComeMask 遮罩' };
    if (mask.channel === 'RGB') return { texture: mask.texture, rawRGB: true };
    return { texture: mask.texture, channel: 'RGBA'.indexOf(mask.channel), factor: 1 };
  }
  if (mode === 'metallic' || mode === 'roughness' || mode === 'ao') {
    const map = viewer?.getEffectiveMap(material, mode);
    if (map) return { texture: map.texture, channel: 'rgba'.indexOf(map.component), inverted: map.invert,
      factor: strength ?? 1, ao: mode === 'ao' };
  }
  switch (mode) {
    case 'baseColor': {
      const color = material.albedoColor || material.diffuseColor || { r: 1, g: 1, b: 1 };
      return { texture: material.albedoTexture || material.diffuseTexture, rgb: [color.r, color.g, color.b] };
    }
    case 'emissive': {
      const color = material.emissiveColor || { r: 0, g: 0, b: 0 };
      const texture = material.emissiveTexture;
      const scale = (material.emissiveIntensity ?? 1) * (texture?.level ?? 1);
      return { texture, rgb: [color.r * scale, color.g * scale, color.b * scale] };
    }
    case 'normal':
      return { texture: material.bumpTexture, normal: true, factor: strength ?? material.bumpTexture?.level ?? 1 };
    case 'metallic':
      return {
        texture: packed,
        channel: material.useMetallnessFromMetallicTextureBlue ? 2 : 0,
        factor: material.metallic ?? (packed ? 1 : 0),
      };
    case 'roughness':
      return {
        texture:
          unity ||
          material.useRoughnessFromMetallicTextureAlpha ||
          material.useRoughnessFromMetallicTextureGreen
            ? packed
            : null,
        channel: unity || material.useRoughnessFromMetallicTextureAlpha ? 3 : 1,
        inverted: unity,
        factor: strength ?? (unity ? 1 : (material.roughness ?? 1)),
      };
    case 'ao':
      return {
        texture: material.ambientTexture || (material.useAmbientOcclusionFromMetallicTextureRed && packed),
        channel: 0,
        factor: material.ambientTextureStrength ?? 1,
        ao: true,
      };
    default:
      return { wireOnly: true };
  }
}

export async function readTexture(tex, limit) {
  const [{GetTextureDataAsync}] = await Promise.all([
    import('@babylonjs/core/Misc/textureTools.js'),
    import('@babylonjs/core/Engines/Extensions/engine.readTexture.js'),
  ]);
  const size = tex.getSize();
  // Keep UV inspection memory independent of a 4K/8K asset's full dimensions.
  const lod = tex.getInternalTexture()?.generateMipMaps
    ? Math.max(0, Math.ceil(Math.log2(Math.max(size.width, size.height) / limit)))
    : 0;
  const scale = Math.min(1 / 2 ** lod, limit / Math.max(size.width, size.height));
  const width = Math.max(1, Math.floor(size.width * scale)),
    height = Math.max(1, Math.floor(size.height * scale));
  const data = await GetTextureDataAsync(tex, width, height, 0, lod, false, 0, false);
  return { width, height, data };
}

// GPU row 0 is V=0. The drawing transform below handles each loader's upload
// orientation, so the same transform applies to both the wire and the texels.
export function channelSurface(source, desc) {
  const { width, height, data } = source;
  const surface = document.createElement('canvas');
  surface.width = width;
  surface.height = height;
  const ctx = surface.getContext('2d');
  const img = ctx.createImageData(width, height);
  const dst = img.data;
  if (desc.rgb) {
    const tables = desc.rgb.map((f) =>
      Uint8Array.from({ length: 256 }, (_, i) =>
        byte(gamma((desc.texture.gammaSpace ? linear(i / 255) : i / 255) * f)),
      ),
    );
    for (let i = 0; i < dst.length; i += 4) {
      dst[i] = tables[0][data[i]];
      dst[i + 1] = tables[1][data[i + 1]];
      dst[i + 2] = tables[2][data[i + 2]];
      dst[i + 3] = 255;
    }
  } else if (desc.normal && desc.factor !== 1) {
    for (let i = 0; i < dst.length; i += 4) {
      const x = (data[i] - 127.5) * desc.factor;
      const y = (data[i + 1] - 127.5) * desc.factor;
      const z = data[i + 2] - 127.5;
      const length = Math.sqrt(x*x + y*y + z*z);
      dst[i] = length ? byte(.5 + .5 * x/length) : 128;
      dst[i + 1] = length ? byte(.5 + .5 * y/length) : 128;
      dst[i + 2] = length && desc.factor ? byte(.5 + .5 * z/length) : 255;
      dst[i + 3] = 255;
    }
  } else if (desc.normal || desc.rawRGB) {
    dst.set(data);
    for (let i = 3; i < dst.length; i += 4) dst[i] = 255;
  } else {
    const levels = Uint8Array.from({ length: 256 }, (_, i) => {
      const value = (desc.inverted ? 255 - i : i) / 255;
      return byte(desc.ao ? 1 + (value - 1) * desc.factor : value * desc.factor);
    });
    for (let i = 0; i < dst.length; i += 4) {
      dst[i] = dst[i + 1] = dst[i + 2] = levels[data[i + desc.channel]];
      dst[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return surface;
}
