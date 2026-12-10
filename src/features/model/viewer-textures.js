import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';

// 收集资产中使用的贴图。
export function assetTextures(materials, scene) {
  const textures = new Set();
  for (const mat of materials) {
    for (const t of mat.getActiveTextures()) {
      if (t.isCube || t.is3D || t.is2DArray || t.isRenderTarget || t === scene.environmentTexture || t === mat.environmentBRDFTexture) continue;
      textures.add(t);
    }
  }
  return [...textures];
}

// 普通画质只切换采样层级。显存里留着原图，检查 UV 和切回高清时就不用重新上传。
export function createTextureQuality(engine, canvas) {
  const gl = engine.webGLVersion >= 2 ? canvas.getContext('webgl2') : null;
  let hd = true, entries = [];
  // 对当前贴图应用采样画质。
  function apply() {
    for (const {tex, sampling, aniso} of entries) {
      const storage = tex.getInternalTexture();
      if (!storage) continue;
      tex.anisotropicFilteringLevel = hd ? aniso : 1;
      const filter = gl && storage.generateMipMaps ? Texture.TRILINEAR_SAMPLINGMODE : Texture.NEAREST_SAMPLINGMODE;
      if (tex.samplingMode !== (hd ? sampling : filter)) tex.updateSamplingMode(hd ? sampling : filter);
    }
    if (!gl) return;
    // 直接改 WebGL 参数后要把纹理绑定还原，否则和 Babylon 缓存的状态会对不上。
    const previous = gl.getParameter(gl.TEXTURE_BINDING_2D);
    try {
      for (const {tex, minLod, previewLod} of entries) {
        const storage = tex.getInternalTexture();
        const resource = storage?._hardwareTexture?.underlyingResource;
        if (!resource || !storage.generateMipMaps) continue;
        gl.bindTexture(gl.TEXTURE_2D, resource);
        gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_MIN_LOD, hd ? minLod : previewLod);
      }
    } finally { gl.bindTexture(gl.TEXTURE_2D, previous); }
  }
  const restored = engine.onContextRestoredObservable.add(() => { if (!hd) apply(); });
  return {
    // 改变贴图质量设置。
    set(value) {
      if (hd === Boolean(value)) return;
      hd = Boolean(value);
      apply();
    },
    // 切换受画质控制的资产贴图集合。
    replace(textures) {
      if (entries.length === textures.length && entries.every(({tex}, i) => tex === textures[i])) return;
      if (entries.length && !hd) {
        hd = true;
        try { apply(); } finally { hd = false; }
      }
      entries = textures.map(tex => {
        const {width, height} = tex.getSize(), side = Math.max(width, height);
        return { tex, sampling: tex.samplingMode, aniso: tex.anisotropicFilteringLevel, minLod: -1000,
          previewLod: side >= 64 ? Math.max(1, Math.ceil(Math.log2(side / 1024))) : 0 };
      });
      if (!hd) apply();
    },
    // 清理贴图画质控制状态。
    dispose() { engine.onContextRestoredObservable.remove(restored); entries = []; }
  };
}
