import { loadImageTexture } from '../../shared/image-texture.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder.js';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder.js';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';

// 引擎要求在同一张线性贴图的 G、B 分量中分别存储粗糙度和金属度。
async function combineChannels(rough, metal, maxSize) {
  const images = [];
  try {
    for (const file of [rough, metal]) images.push(file ? await createImageBitmap(file, { colorSpaceConversion: 'none' }) : null);
    const w = Math.max(...images.map(i => i?.width || 0));
    const h = Math.max(...images.map(i => i?.height || 0));
    const scale = Math.min(1, maxSize / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const channels = images.map(img => {
      if (!img) return null;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    });
    const result = ctx.createImageData(canvas.width, canvas.height);
    for (let i = 0; i < result.data.length; i += 4) {
      result.data[i] = 255;
      result.data[i + 1] = channels[0]?.[i] ?? 155;
      result.data[i + 2] = channels[1]?.[i] ?? 0;
      result.data[i + 3] = 255;
    }
    ctx.putImageData(result, 0, 0);
    return await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('无法生成材质通道贴图。')), 'image/png'));
  } finally {
    images.forEach(img => img?.close());
  }
}

// 创建材质预览使用的资源容器。
export async function makeMaterialAsset(scene, maps, shape, signal) {
  const mesh = shape === 'cube' ? CreateBox('材质立方体', { size: 1.65 }, scene)
    : shape === 'plane' ? CreatePlane('材质平面', { size: 2, sideOrientation: Mesh.BACKSIDE }, scene)
    : CreateSphere('材质球', { diameter: 2, segments: 64 }, scene);
  mesh.setEnabled(false);
  const mat = new PBRMaterial('材质', scene);
  if (shape === 'plane') {
    // 平面朝默认镜头，只留一层网格。想看两面就关掉剔除，别把反面再复制一层。
    mat.backFaceCulling = false;
    mat.twoSidedLighting = true;
  }
  mesh.material = mat;
  const textures = [];
  // 按通道获取材质贴图。
  async function texture(file, color = false) {
    const tex = await loadImageTexture(file, scene, true, color);
    textures.push(tex);
    return tex;
  }
  // 释放材质及其相关资源。
  function dispose() {
    mesh.dispose();
    mat.dispose();
    textures.forEach(tex => tex.dispose());
  }
  try {
    mat.metallic = 0;
    mat.roughness = .6;
    if (maps.baseColor) mat.albedoTexture = await texture(maps.baseColor, true);
    if (maps.normal) {
      mat.bumpTexture = await texture(maps.normal);
      mat.invertNormalMapY = !/normal[\s_-]*(?:dx|directx)|directx/i.test(maps.normal.name || '');
    }
    if (maps.ao) mat.ambientTexture = await texture(maps.ao);
    if (maps.emissive) {
      mat.emissiveTexture = await texture(maps.emissive, true);
      mat.emissiveColor = Color3.White();
    }
    if (maps.orm || maps.roughness || maps.metallic) {
      const packed = maps.orm || await combineChannels(maps.roughness, maps.metallic, Math.min(4096, scene.getEngine().getCaps().maxTextureSize));
      mat.metallicTexture = await texture(packed);
      mat.useRoughnessFromMetallicTextureGreen = true;
      mat.useRoughnessFromMetallicTextureAlpha = false;
      mat.useMetallnessFromMetallicTextureBlue = true;
      mat.useAmbientOcclusionFromMetallicTextureRed = Boolean(maps.orm && !maps.ao);
      mat.roughness = mat.metallic = 1;
    }
    signal.throwIfAborted();
    return {
      meshes: [mesh], materials: [mat], animationGroups: [],
      // 把容器内的资源加入场景。
      addAllToScene() { mesh.setEnabled(true); },
      dispose
    };
  } catch (e) { dispose(); throw e; }
}
