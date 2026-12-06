import { createEdgePreview } from './edge-preview.js';
import { createMorphControls } from './morph-controls.js';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { Layer } from '@babylonjs/core/Layers/layer.js';
import { Scene } from '@babylonjs/core/scene.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { createNavigation } from './viewer-navigation.js';
import { createTextureQuality, assetTextures } from './viewer-textures.js';
import { createSceneLighting } from './scene-lighting.js';
import '@babylonjs/core/Engines/thinEngine.scissor.js';
import { CubeTexture } from '@babylonjs/core/Materials/Textures/cubeTexture.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js';
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder.js';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder.js';
import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader.js';
import '@babylonjs/core/Animations/animatable.js';
import '@babylonjs/loaders/glTF/2.0/glTFLoader.js';
import '@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_clearcoat.js';
import '@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_unlit.js';
import '@babylonjs/loaders/glTF/2.0/Extensions/KHR_texture_transform.js';
import '@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_emissive_strength.js';
import '@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_pbrSpecularGlossiness.js';
import '@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_specular.js';
import '@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_ior.js';
import '@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_sheen.js';
import '@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_anisotropy.js';
import '@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_iridescence.js';
import '@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_transmission.js';
import '@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_volume.js';
import '@babylonjs/loaders/glTF/2.0/Extensions/EXT_texture_webp.js';
import { InspectionChannels, InspectionFloor, modeNumber } from './inspection-channels.js';
import { createWireComparison } from './inspection-wire.js';
import { createTransparentOrder } from './transparent-order.js';
import { createMaterialEditor, loadOriginalMasks } from '../material/material-editor.js';
import { bindFbxMaps } from './fbx-materials.js';
import { modelSource, studioEnvironment } from './model-source.js';
import { makeMaterialAsset } from '../material/material-asset.js';
import { loadFnOSModelTextures } from '../../platform/fnos/fnos.js';

const materialPath = mat => mat?._internalMetadata?.gltf?.pointers
  ?.find(path => /^\/materials\/\d+$/.test(path));

// glTF 导入器会把不透明材质的 A 改成 1。解析时留一份原值，用户切到透明后就能接着用。
function rememberSurface(options, sources) {
  let values;
  options.onParsed = ({ json }) => {
    values = json.materials?.map(mat => ({
      alpha: mat.extensions?.KHR_materials_pbrSpecularGlossiness?.diffuseFactor?.[3] ??
        mat.pbrMetallicRoughness?.baseColorFactor?.[3],
      cutoff: mat.alphaCutoff,
    }));
  };
  options.onMaterialLoaded = mat => {
    const path = materialPath(mat);
    if (path && values) sources.set(mat, values[Number(path.split('/').pop())]);
  };
}

// 相加和相乘需要画布里已有的颜色。把舞台渐变也画进 WebGL，避免透明底的黑色参与相乘。
function createBlendBackground(scene) {
  const size = 256;
  const layer = new Layer('混合背景', null, scene, true);
  const texture = new DynamicTexture('舞台渐变', size, scene, false);
  const context = texture.getContext();
  const x = size * .5, y = size * .49;
  const gradient = context.createRadialGradient(x, y, 0, x, y, Math.hypot(x, size - y));
  gradient.addColorStop(0, '#252526');
  gradient.addColorStop(.53, '#1f1f20');
  gradient.addColorStop(1, '#151516');
  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);
  texture.update();
  layer.texture = texture;
  return layer;
}

function contactShadow(scene) {
  const texture = new DynamicTexture('接触阴影', 128, scene, false);
  const ctx = texture.getContext();
  const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(0,0,0,.48)');
  grad.addColorStop(.5, 'rgba(0,0,0,.24)');
  grad.addColorStop(1, 'transparent');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  texture.hasAlpha = true;
  texture.update();
  const mat = new StandardMaterial('阴影', scene);
  mat.disableLighting = true;
  mat.diffuseTexture = texture;
  mat.opacityTexture = texture;
  mat.disableDepthWrite = true;
  const ground = CreateGround('地面阴影', { width: 1, height: 1 }, scene);
  ground.material = mat;
  ground.alphaIndex = -1;
  ground.isPickable = false;
  ground.setEnabled(false);
  return ground;
}

export function createViewer(canvas) {
  const engine = new Engine(canvas, true, { alpha: true, stencil: true, preserveDrawingBuffer: true });
  engine.enableOfflineSupport = false;
  engine.setHardwareScalingLevel(1 / Math.min(devicePixelRatio || 1, 2));
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  scene.clearColor = new Color4(0, 0, 0, 0);
  const environment = CubeTexture.CreateFromPrefilteredData(studioEnvironment(), scene);
  const lighting = createSceneLighting(scene, environment, detail => {
    canvas.dispatchEvent(new CustomEvent('prism:environment', { bubbles: true, detail }));
  });
  const shadow = contactShadow(scene);
  const inspection = { chosen: 0, hover: null, meshIds: new Map(), highlighted: -1, flash: null };
  new InspectionFloor(shadow.material, inspection);
  let active = null;
  let textured = null;
  let currentRequest = null;
  let meshMaterials = new Map();
  let geometryMaterials = meshMaterials;
  let bounds = null;
  let rotating = false;
  let disposed = false;
  let stats = null;
  let edgePreview = null;
  let wireComparison = null;
  let skeletonLines, skeletonFrame;
  function setSkeletonVisible(on) {
    if (skeletonFrame) scene.onBeforeRenderObservable.remove(skeletonFrame);
    skeletonFrame = null;
    skeletonLines?.dispose();
    skeletonLines = null;
    if (!on) return;
    const segments = [], links = new Map();
    const rigs = new Map();
    for (const mesh of meshMaterials.keys()) if (mesh.skeleton) rigs.set(mesh.skeleton, mesh);
    for (const [rig, mesh] of rigs) for (const bone of rig.bones) {
      if (bone.getIndex() < 0) continue;
      let parent = bone.getParent();
      while (parent && parent.getIndex() < 0) parent = parent.getParent();
      if (!parent) continue;
      const from = parent.getTransformNode() || parent, to = bone.getTransformNode() || bone;
      if (links.get(to) === from) continue;
      links.set(to, from);
      segments.push({ mesh, parent, bone, points: [new Vector3(), new Vector3()] });
    }
    if (!segments.length) return;
    function update() {
      for (const { mesh, parent, bone, points } of segments) {
        for (const [i, joint] of [parent, bone].entries()) {
          const node = joint.getTransformNode();
          if (node) {
            node.computeWorldMatrix();
            points[i].copyFrom(node.absolutePosition);
          } else joint.getAbsolutePositionToRef(mesh, points[i]);
        }
      }
    }
    update();
    const lines = segments.map(segment => segment.points);
    skeletonLines = CreateLineSystem('骨骼叠加', { lines, updatable: true }, scene);
    skeletonLines.color.set(.3, .85, 1);
    skeletonLines.isPickable = false;
    skeletonLines.alwaysSelectAsActiveMesh = true;
    skeletonLines.renderingGroupId = 3;
    skeletonFrame = scene.onBeforeRenderObservable.add(() => {
      update();
      CreateLineSystem('骨骼叠加', { lines, instance: skeletonLines });
    });
  }
  const quality = createTextureQuality(engine, canvas);
  const navigation = createNavigation(scene, canvas, mesh => meshMaterials.has(mesh), mesh => {
    inspection.highlighted = inspection.meshIds.get(mesh) ?? -1;
  });
  function setRenderMode(mode) {
    inspection.chosen = modeNumber[mode] ?? 0;
    inspection.hover = null;
  }
  function setHoverMode(mode) {
    inspection.hover = mode == null ? null : modeNumber[mode] ?? null;
  }
  function refreshTextures() {
    if (!stats) return;
    const textures = assetTextures(new Set([...meshMaterials.values()].filter(Boolean)), scene);
    quality.replace(textures);
    const unique = new Map(textures.map(tex => [tex.getInternalTexture() || tex, tex]));
    stats.textures = unique.size;
    stats.textureDetails = [...unique.values()].map(tex => {
      const { width, height } = tex.getSize();
      return { name: tex.name, width, height };
    });
  }
  const editor = createMaterialEditor(refreshTextures);
  const morphs = createMorphControls();
  const transparentOrder = createTransparentOrder(scene);
  const sourceSurfaces = new WeakMap();
  let blendBackground;
  function updateTransparency() {
    transparentOrder.refresh(meshMaterials);
    const enabled = [...meshMaterials.values()].some(mat =>
      (mat?.alphaMode === Constants.ALPHA_ADD || mat?.alphaMode === Constants.ALPHA_MULTIPLY) && mat.needAlphaBlending());
    if (enabled) blendBackground ??= createBlendBackground(scene);
    if (blendBackground) blendBackground.isEnabled = enabled;
  }
  function commit(asset, warnings, signal, unit, sourceMaps = null) {
    if (signal.aborted || disposed) { asset.dispose(); throw new DOMException('加载已取消', 'AbortError'); }
    const meshes = asset.meshes.filter(mesh => mesh.getTotalVertices() > 0);
    if (!meshes.length) { asset.dispose(); throw new Error('模型中没有可显示的网格。'); }
    let min = new Vector3(Infinity, Infinity, Infinity);
    let max = new Vector3(-Infinity, -Infinity, -Infinity);
    const skeletons = new Set(meshes.map(mesh => mesh.skeleton).filter(Boolean));
    for (const skeleton of skeletons) skeleton.prepare(true);
    for (const mesh of meshes) {
      mesh.computeWorldMatrix(true);
      if (mesh.skeleton) mesh.refreshBoundingInfo(true);
      const box = mesh.getBoundingInfo().boundingBox;
      min = Vector3.Minimize(min, box.minimumWorld);
      max = Vector3.Maximize(max, box.maximumWorld);
    }
    if (![...min.asArray(), ...max.asArray()].every(Number.isFinite)) {
      asset.dispose(); throw new Error('网格坐标无效。');
    }
    quality.replace([]);
    transparentOrder.reset();
    editor.clear();
    setSkeletonVisible(false);
    active?.dispose();
    textured?.dispose();
    textured = null;
    active = asset;
    edgePreview = null;
    active.addAllToScene();
    morphs.attach(meshes, asset.animationGroups[0]);
    meshMaterials = new Map(meshes.map(mesh => [mesh, mesh.material]));
    geometryMaterials = new Map(meshMaterials);
    const used = new Set([...meshMaterials.values()].filter(Boolean));
    const size = max.subtract(min);
    const mid = min.add(max).scale(.5);
    bounds = { size, mid };
    shadow.position.set(mid.x, min.y - size.length() * .002, mid.z);
    shadow.scaling.set(Math.max(size.x * 1.65, size.y * .5), 1, Math.max(size.z * 1.65, size.y * .62));
    navigation.setBounds(bounds);
    inspection.hover = null;
    inspection.highlighted = -1;
    inspection.flash = null;
    inspection.meshIds = new Map(meshes.map((mesh, i) => [mesh, i]));
    for (const mat of used) {
      const edit = editor.register(mat, Boolean(sourceMaps), sourceMaps, sourceSurfaces.get(mat));
      edit.plugin = new InspectionChannels(mat, inspection, edit);
    }
    shadow.setEnabled(true);
    updateTransparency();
    const geometries = new Set(meshes.map(mesh => mesh.geometry || mesh.sourceMesh?.geometry || mesh));
    stats = {
      geometries: geometries.size, vertices: [...geometries].reduce((sum, geometry) => sum + geometry.getTotalVertices(), 0),
      dimensions: { width: size.x, height: size.y, length: size.z, unit },
      meshes: meshes.length, materials: used.size, animations: asset.animationGroups.length,
      hasSkeleton: skeletons.size > 0,
      triangles: meshes.reduce((sum, mesh) => {
        const mode = mesh.material?.fillMode ?? 0;
        const count = mesh.getTotalIndices() || mesh.getTotalVertices();
        if (mode === 7 || mode === 8) return sum + Math.max(0, count - 2);
        return mode === 0 ? sum + Math.floor(count / 3) : sum;
      }, 0), warnings
    };
    refreshTextures();
    return stats;
  }
  function startRequest() {
    currentRequest?.abort();
    currentRequest = new AbortController();
    return currentRequest.signal;
  }
  function installModelMaterials(container) {
    // 材质名可能重复。用 glTF 里的材质索引，把贴图挂回已经显示的白模上。
    const materials = new Map(container.materials.map(mat => [materialPath(mat), mat]));
    const variants = new Map();
    const previous = textured;
    editor.clear();
    container.addAllToScene();
    textured = container;
    for (const [mesh, white] of geometryMaterials) {
      const path = materialPath(white);
      const original = materials.get(path);
      if (!original || !path) {
        mesh.material = white;
        meshMaterials.set(mesh, white);
        continue;
      }
      let mat = original;
      if (mat.fillMode !== white.fillMode) {
        const key = original.uniqueId + ':' + white.fillMode;
        if (!variants.has(key)) {
          mat = original.clone(original.name);
          sourceSurfaces.set(mat, sourceSurfaces.get(original));
          mat.fillMode = white.fillMode;
          variants.set(key, mat);
          container.materials.push(mat);
        }
        mat = variants.get(key);
      }
      mesh.material = mat;
      meshMaterials.set(mesh, mat);
    }
    for (const mat of new Set([...meshMaterials.values()].filter(Boolean))) {
      const edit = editor.register(mat, false, null, sourceSurfaces.get(mat));
      edit.plugin = mat.pluginManager?.getPlugin('PrismInspection') || new InspectionChannels(mat, inspection, edit);
      edit.plugin.edit = edit;
    }
    refreshTextures();
    updateTransparency();
    previous?.dispose();
  }
  engine.runRenderLoop(() => {
    if (document.hidden || !canvas.clientWidth || !canvas.clientHeight) return;
    const flash = inspection.flash;
    if (flash) {
      flash.opacity = .84 * Math.max(0, (flash.end - performance.now()) / 760) ** 2;
      if (flash.opacity === 0) inspection.flash = null;
    }
    navigation.update(Math.min(60, engine.getDeltaTime()), rotating);
    const wire = modeNumber.wireframe;
    const right = inspection.chosen, left = inspection.hover ?? right;
    const mixedWire = (left === wire) !== (right === wire);
    scene.forceWireframe = left === wire && right === wire;
    if (mixedWire) {
      // 线框只画边，普通通道画整张面。用同一台相机分别画，再合成对比画面。
      const leftWire = left === wire;
      wireComparison ??= createWireComparison(scene, canvas);
      const targets = scene.renderTargetsEnabled;
      try {
        inspection.passMode = leftWire ? right : left;
        scene.render();
        wireComparison.render(leftWire, () => {
          inspection.passMode = wire;
          scene.forceWireframe = true;
          scene.renderTargetsEnabled = false;
          scene.render(false, true);
        });
      } finally {
        inspection.passMode = null;
        scene.renderTargetsEnabled = targets;
        scene.forceWireframe = false;
      }
    } else scene.render();
  });
  const observer = new ResizeObserver(() => engine.resize());
  observer.observe(canvas);
  return {
    async showModel(primary, files = []) {
      const signal = startRequest();
      const source = await modelSource(primary, files, signal);
      try {
        signal.throwIfAborted();
        rememberSurface(source.options.pluginOptions.gltf, sourceSurfaces);
        const asset = await LoadAssetContainerAsync(source.first, scene, source.options);
        const result = commit(asset, source.warnings, signal, /\.(gltf|glb)$/i.test(primary.name) ? 'm' : '模型单位');
        if (/\.fbx$/i.test(primary.name)) edgePreview = createEdgePreview([...meshMaterials.keys()], signal);
        if (!source.staged) { source.release(); return result; }
        // 先把几何交给界面显示。等白模出现在画面上，再由界面调用 finishMaterials 补贴图。
        return { ...result, async finishMaterials(progress, onPreview) {
          async function stageMaterials(entries, isPreview) {
            let container;
            const warnings = isPreview ? [] : source.warnings;
            source.usePreviewFiles(isPreview ? entries : null);
            try {
              const gltf = { ...source.options.pluginOptions.gltf, loadOnlyMaterials: true, loadAllMaterials: true };
              container = await LoadAssetContainerAsync(source.file, scene, {
                ...source.options, pluginOptions: { gltf },
              });
              signal.throwIfAborted();
              if (active !== asset) return;
              await bindFbxMaps(container, primary, entries, warnings, signal);
              await loadOriginalMasks(container, primary, entries, null, signal, warnings);
              // 图片解码期间可能已经切换模型，旧请求不能再替当前场景换材质。
              signal.throwIfAborted();
              installModelMaterials(container);
            } finally {
              source.usePreviewFiles(null);
              if (container && textured !== container) container.dispose();
            }
          }
          try {
            signal.throwIfAborted();
            await scene.whenReadyAsync();
            signal.throwIfAborted();
            progress('正在查找贴图…');
            const fetched = await loadFnOSModelTextures(primary, signal, progress, async previews => {
              progress('正在应用低分辨率贴图…');
              try {
                await stageMaterials(previews, true);
                signal.throwIfAborted();
                onPreview?.();
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
              } catch {
                signal.throwIfAborted();
              }
            });
            source.addFiles(fetched);
            const paths = new Set(files.map(file => file.webkitRelativePath || file.name));
            for (const file of fetched) if (!paths.has(file.webkitRelativePath || file.name)) files.push(file);
            signal.throwIfAborted();
            progress('正在应用材质与贴图…');
            await stageMaterials(files, false);
          } catch (error) {
            if (!signal.aborted) source.warnings.push('部分高清贴图未能加载，已保留当前预览。' + error.message);
          } finally {
            source.release();
          }
        } };
      } catch (error) {
        source.release();
        throw error;
      }
    },
    async showMaterial(maps = {}, shape = 'sphere') {
      const signal = startRequest();
      const asset = await makeMaterialAsset(scene, maps, shape, signal);
      const mat = asset.materials[0];
      const names = {
        albedoTexture: maps.baseColor?.name, bumpTexture: maps.normal?.name,
        ambientTexture: maps.ao?.name, emissiveTexture: maps.emissive?.name,
        metallicTexture: maps.orm?.name || [maps.roughness?.name, maps.metallic?.name].filter(Boolean).join(' + ')
      };
      for (const [slot, name] of Object.entries(names)) if (mat[slot] && name) mat[slot].name = name;
      const warnings = maps.height ? ['高度贴图可在贴图视图检查，当前材质预览使用法线着色。'] : [];
      try {
        await loadOriginalMasks(asset, null, [], maps.comeMask, signal, warnings);
      } catch (error) { asset.dispose(); throw error; }
      return commit(asset, warnings, signal, '模型单位', maps);
    },
    fit: navigation.reset, resetCamera: navigation.reset, focusSelection: navigation.focusSelection,
    setNavigationMode: navigation.setMode, setHDTextures: quality.set, getStats: () => stats,
    setRenderMode, setHoverMode, ...lighting, setSkeletonVisible,
    getEditableMaterials: editor.list, setMaterialMap: editor.setMap, setMaskChannel: editor.setChannel,
    getEditableMaterial: editor.material,
    getMaterialBaseAlpha: editor.baseAlpha, setMaterialBaseAlpha: editor.setBaseAlpha,
    getMaterialSurface: editor.surface,
    setMaterialSurface(id, patch) {
      editor.setSurface(id, patch);
      if (patch.surfaceType || patch.blendingMode) updateTransparency();
    },
    getMaterialRenderFace: editor.renderFace, setMaterialRenderFace: editor.setRenderFace,
    getMaterialBaseColor: editor.baseColor, setMaterialBaseColor: editor.setBaseColor,
    getMaterialEmissiveColor: editor.emissiveColor, setMaterialEmissiveColor: editor.setEmissiveColor,
    flashMaterial(id) {
      const material = editor.material(id);
      if (material) inspection.flash = { material, end: performance.now() + 760, opacity: .84 };
    },
    getMaterialMask: editor.mask, getMaterialOverride: editor.override, getEffectiveMap: editor.effective,
    getMaterialStrength: editor.strength, setMaterialStrength: editor.setStrength, setMaskRouting: editor.setRouting,
    getEdgePreview: () => edgePreview,
    getInspectableMeshes() { return [...meshMaterials.keys()]; },
    getInspectableEntries() { return [...meshMaterials].map(([mesh, material]) => ({ mesh, material })); },
    hasMorphTargets() { return [...meshMaterials.keys()].some(mesh => mesh.morphTargetManager?.numTargets > 0); },
    listMorphGroups: morphs.list, setMorphWeight: morphs.setWeight,
    setHighlightedMesh(mesh) {
      inspection.highlighted = inspection.meshIds.get(mesh) ?? -1;
    },
    cancel() { currentRequest?.abort(); },
    setWireframe(on) { setRenderMode(on ? 'wireframe' : 'pbr'); },
    setAutoRotate(on) { rotating = Boolean(on); },
    setAnimation(on) {
      const clip = active?.animationGroups[0];
      if (!clip) return;
      if (on) {
        clip.play(true);
        morphs.pauseEdited();
      } else clip.pause();
    },
    resize() { engine.resize(); },
    dispose() {
      disposed = true;
      currentRequest?.abort();
      observer.disconnect();
      navigation.dispose();
      wireComparison?.dispose();
      transparentOrder.dispose();
      morphs.attach([]);
      quality.dispose();
      editor.clear();
      setSkeletonVisible(false);
      active?.dispose();
      textured?.dispose();
      scene.dispose();
      engine.dispose();
    }
  };
}
