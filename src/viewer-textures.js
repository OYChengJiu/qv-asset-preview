import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';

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

// Standard quality samples the existing mip pyramid. Keeping mip zero attached
// preserves the original pixels for UV inspection and restores HD instantly.
export function createTextureQuality(engine, canvas) {
  const gl = engine.webGLVersion >= 2 ? canvas.getContext('webgl2') : null;
  let hd = true, entries = [];
  function apply() {
    for (const {tex, sampling, aniso} of entries) {
      const storage = tex.getInternalTexture();
      if (!storage) continue;
      tex.anisotropicFilteringLevel = hd ? aniso : 1;
      const filter = gl && storage.generateMipMaps ? Texture.TRILINEAR_SAMPLINGMODE : Texture.NEAREST_SAMPLINGMODE;
      if (tex.samplingMode !== (hd ? sampling : filter)) tex.updateSamplingMode(hd ? sampling : filter);
    }
    if (!gl) return;
    // Direct WebGL state changes are bracketed independently of Babylon sampler
    // updates so its active-unit and bound-texture caches remain synchronized.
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
    set(value) {
      if (hd === Boolean(value)) return;
      hd = Boolean(value);
      apply();
    },
    replace(textures) {
      if (entries.length === textures.length && entries.every(({tex}, i) => tex === textures[i])) return;
      if (entries.length && !hd) {
        hd = true;
        try { apply(); } finally { hd = false; }
      }
      entries = textures.map(tex => {
        const {width, height} = tex.getSize(), side = Math.max(width, height);
        // Source mip-zero remains available to the 2D sampler and readPixels.
        return { tex, sampling: tex.samplingMode, aniso: tex.anisotropicFilteringLevel, minLod: -1000,
          previewLod: side >= 64 ? Math.max(1, Math.ceil(Math.log2(side / 1024))) : 0 };
      });
      if (!hd) apply();
    },
    dispose() { engine.onContextRestoredObservable.remove(restored); entries = []; }
  };
}
