import { createEdgePreview } from './edge-preview.js';
import { createMorphControls } from './morph-controls.js';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { Layer } from '@babylonjs/core/Layers/layer.js';
import { SelectionOutlineLayer } from '@babylonjs/core/Layers/selectionOutlineLayer.js';
import { Scene } from '@babylonjs/core/scene.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { createNavigation } from './viewer-navigation.js';
import { createTransformGizmo } from './transform-gizmo.js';
import { createViewportGuides } from './viewport-guides.js';
import { createTextureQuality, assetTextures } from './viewer-textures.js';
import { createSceneLighting } from './scene-lighting.js';
import { createGroundShadow } from './ground-shadow.js';
import '@babylonjs/core/Engines/thinEngine.scissor.js';
import { CubeTexture } from '@babylonjs/core/Materials/Textures/cubeTexture.js';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder.js';
import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader.js';
import '@babylonjs/core/Animations/animatable.js';
import { AnimationGroup } from '@babylonjs/core/Animations/animationGroup.js';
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
import { InspectionChannels, modeNumber } from './inspection-channels.js';
import { createWireComparison } from './inspection-wire.js';
import { createTransparentOrder } from './transparent-order.js';
import { createMaterialEditor, loadOriginalMasks } from '../material/material-editor.js';
import { bindFbxMaps } from './fbx-materials.js';
import { animationSource, modelSource, studioEnvironment } from './model-source.js';
import { makeMaterialAsset } from '../material/material-asset.js';
import { loadFnOSModelTextures } from '../../platform/fnos/fnos.js';

const materialPath = mat => mat?._internalMetadata?.gltf?.pointers
  ?.find(path => /^\/materials\/\d+$/.test(path));

// 用完整的节点层级区分同名骨骼，避免把动作误绑到另一个关节。
function jointPath(node, stop = null) {
  const names = [];
  for (let item = node; item?.parent && item.parent !== stop; item = item.parent) names.unshift(item.name);
  return JSON.stringify(names);
}

// 某些 FBX 的根轨道已烘入枢轴变换，去掉重复部分后才能在同一骨架上播放。
function cloneJointTrack(animation, source) {
  const track = animation.clone(true);
  const prefix = source.name + '_$AssimpFbx$_';
  if (!source.parent?.name.startsWith(prefix)) return track;
  let base = source.parent;
  while (base.parent?.name.startsWith(prefix)) base = base.parent;
  const helpers = source.parent.computeWorldMatrix(true).multiply(base.parent.computeWorldMatrix(true).clone().invert());
  const scale = new Vector3(), offset = new Vector3(), rotation = new Quaternion();
  if (!helpers.decompose(scale, rotation, offset) || !scale.equalsWithEpsilon(Vector3.One(), .001)) return track;
  const inverse = helpers.clone().invert();
  const keys = track.getKeys(), first = keys[0]?.value;
  if (track.targetProperty === 'position' && first?.equalsWithEpsilon(offset, .001)) {
    for (const key of keys) key.value = Vector3.TransformCoordinates(key.value, inverse);
  } else if (track.targetProperty === 'rotationQuaternion' && first && Math.abs(Quaternion.Dot(first, rotation)) > .99999) {
    const correction = rotation.conjugate();
    for (const key of keys) key.value = correction.multiply(key.value);
  }
  return track;
}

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
  gradient.addColorStop(0, '#51555b');
  gradient.addColorStop(.66, '#393c42');
  gradient.addColorStop(1, '#303238');
  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);
  texture.update();
  layer.texture = texture;
  return layer;
}

// 初始化三维场景并提供查看器操作。
export function createViewer(canvas) {
  const engine = new Engine(canvas, true, { alpha: true, stencil: true, preserveDrawingBuffer: true });
  engine.enableOfflineSupport = false;
  engine.setHardwareScalingLevel(1 / Math.min(devicePixelRatio || 1, 2));
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  scene.clearColor = new Color4(0, 0, 0, 0);
  const environment = CubeTexture.CreateFromPrefilteredData(studioEnvironment(), scene);
  const { direct, ambient, ...lighting } = createSceneLighting(scene, environment, detail => {
    canvas.dispatchEvent(new CustomEvent('prism:environment', { bubbles: true, detail }));
  });
  const guides = createViewportGuides(scene, canvas);
  const inspection = { chosen: 0, hover: null, meshIds: new Map(), highlighted: -1, flash: null };
  const shadow = createGroundShadow(scene, direct, ambient, inspection);
  let active = null;
  let animationIndex = 0;
  let textured = null;
  let currentRequest = null;
  let meshMaterials = new Map();
  let geometryMaterials = meshMaterials;
  let bounds = null;
  let animatedBounds = null;
  let rotating = false;
  let disposed = false;
  let stats = null;
  let edgePreview = null;
  let wireComparison = null;
  let skeletonLines, skeletonFrame;
  let standaloneJoints = new Set();
  // 切换骨架辅助对象的可见性。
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
    // 独立骨架沿用导入节点的位置，根关节加十字标记以便查看单骨骼文件。
    const looseLines = [];
    for (const node of standaloneJoints) {
      let parent = node.parent;
      while (parent && !standaloneJoints.has(parent)) parent = parent.parent;
      if (parent) looseLines.push({ nodes: [parent, node], points: [new Vector3(), new Vector3()] });
      else for (const axis of ['x', 'y', 'z'])
        looseLines.push({ nodes: [node, node], axis, points: [new Vector3(), new Vector3()] });
    }
    if (!segments.length && !looseLines.length) return;
    const marker = (bounds?.size.length() || 1) * .018;
    // 在渲染时同步查看器需要的状态。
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
      for (const { nodes, points, axis } of looseLines) {
        nodes.forEach((node, i) => points[i].copyFrom(node.getAbsolutePosition()));
        if (axis) {
          points[0][axis] -= marker;
          points[1][axis] += marker;
        }
      }
    }
    update();
    const lines = [...segments, ...looseLines].map(segment => segment.points);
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
  const transforms = createTransformGizmo(scene, refreshTransformBounds);
  let selecting = false, directOutline, childOutline;
  function makeOutline(name, color) {
    const layer = new SelectionOutlineLayer(name, scene, {
      outlineMethod: Constants.OUTLINELAYER_SAMPLING_OCTADIRECTIONAL,
      mainTextureType: Constants.TEXTURETYPE_UNSIGNED_BYTE,
      mainTextureFormat: Constants.TEXTUREFORMAT_RGBA,
      useDepthOcclusion: false,
    });
    layer.outlineColor.set(...color);
    layer.outlineThickness = 1 / engine.getHardwareScalingLevel();
    // 线框视图也用实体生成遮罩，避免每条三角形边都被描亮。
    layer.onBeforeRenderMainTextureObservable.add(() => {
      if (!scene.forceWireframe) return;
      scene.forceWireframe = false;
      layer.mainTexture.onAfterUnbindObservable.addOnce(() => { scene.forceWireframe = true; });
    });
    return layer;
  }
  function clearOutlines() {
    directOutline?.clearSelection();
    childOutline?.clearSelection();
  }
  function updateOutline() {
    clearOutlines();
    const { own, descendants } = transforms.selectionParts;
    inspection.highlighted = inspection.meshIds.get(own[0]) ?? -1;
    if (descendants.length) {
      childOutline ??= makeOutline('子物体轮廓', [.24, .65, 1]);
      childOutline.addSelection(descendants);
    }
    if (own.length) {
      directOutline ??= makeOutline('选中物体轮廓', [1, .58, .19]);
      directOutline.addSelection(own);
    }
  }
  const navigation = createNavigation(scene, canvas, mesh => meshMaterials.has(mesh), mesh => {
    if (!transforms.root) {
      inspection.highlighted = inspection.meshIds.get(mesh) ?? -1;
      return;
    }
    if (!selecting) return;
    transforms.selectMesh(mesh);
    updateOutline();
  }, transforms.hitsHandle, () => selecting);
  // 切换选中的材质检查通道。
  function setRenderMode(mode) {
    inspection.chosen = modeNumber[mode] ?? 0;
    inspection.hover = null;
  }
  // 更新悬停时的临时检查通道。
  function setHoverMode(mode) {
    inspection.hover = mode == null ? null : modeNumber[mode] ?? null;
  }
  // 将当前画质应用到模型贴图。
  function refreshTextures() {
    if (!stats) return;
    shadow.invalidate();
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
  // 更新透明网格的绘制排序。
  function updateTransparency() {
    transparentOrder.refresh(meshMaterials);
    const enabled = [...meshMaterials.values()].some(mat =>
      (mat?.alphaMode === Constants.ALPHA_ADD || mat?.alphaMode === Constants.ALPHA_MULTIPLY) && mat.needAlphaBlending());
    if (enabled) blendBackground ??= createBlendBackground(scene);
    if (blendBackground) blendBackground.isEnabled = enabled;
    guides.setBlendBackground(enabled);
  }
  function modelBounds(meshes, joints, force = true) {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const mesh of meshes) {
      mesh.computeWorldMatrix(force);
      const box = mesh.getBoundingInfo().boundingBox;
      min.minimizeInPlace(box.minimumWorld);
      max.maximizeInPlace(box.maximumWorld);
    }
    // 只有骨架时用关节的世界坐标取景，保留当前骨骼层级和动画。
    for (const joint of joints) {
      joint.computeWorldMatrix(true);
      const point = joint.getAbsolutePosition();
      min.minimizeInPlace(point);
      max.maximizeInPlace(point);
    }
    return { mid: min.add(max).scale(.5), size: max.subtract(min) };
  }
  function refreshTransformBounds() {
    if (!stats) return;
    const box = modelBounds(meshMaterials.keys(), standaloneJoints);
    bounds.mid.copyFrom(box.mid);
    bounds.size.copyFrom(box.size);
    if (standaloneJoints.size && !bounds.size.lengthSquared()) bounds.size.set(1, 1, 1);
    Object.assign(stats.dimensions, { width: box.size.x, height: box.size.y, length: box.size.z });
    animatedBounds = null;
    shadow.invalidate();
    navigation.updateClipping();
  }
  // 将已准备的资产设为当前场景内容。
  function commit(asset, warnings, signal, unit, sourceMaps = null, jointIndices = null) {
    if (signal.aborted || disposed) { asset.dispose(); throw new DOMException('加载已取消', 'AbortError'); }
    const meshes = asset.meshes.filter(mesh => mesh.getTotalVertices() > 0);
    const joints = new Set();
    if (!meshes.length && jointIndices?.size) {
      for (const node of asset.transformNodes) {
        const pointer = node._internalMetadata?.gltf?.pointers?.find(path => /^\/nodes\/\d+$/.test(path));
        if (pointer && jointIndices.has(Number(pointer.slice(7)))) joints.add(node);
      }
    }
    if (!meshes.length && !joints.size) { asset.dispose(); throw new Error('模型中没有可显示的网格或骨架。'); }
    const skeletons = new Set(meshes.map(mesh => mesh.skeleton).filter(Boolean));
    for (const skeleton of skeletons) skeleton.prepare(true);
    for (const mesh of meshes) if (mesh.skeleton) {
      mesh.computeWorldMatrix(true);
      mesh.refreshBoundingInfo(true);
    }
    const box = modelBounds(meshes, joints);
    if (![...box.mid.asArray(), ...box.size.asArray()].every(Number.isFinite)) {
      asset.dispose(); throw new Error(meshes.length ? '网格坐标无效。' : '骨骼坐标无效。');
    }
    quality.replace([]);
    transparentOrder.reset();
    editor.clear();
    setSkeletonVisible(false);
    selecting = false;
    clearOutlines();
    transforms.clear();
    active?.dispose();
    textured?.dispose();
    textured = null;
    active = asset;
    animationIndex = 0;
    standaloneJoints = joints;
    edgePreview = null;
    active.addAllToScene();
    morphs.attach(meshes);
    meshMaterials = new Map(meshes.map(mesh => [mesh, mesh.material]));
    geometryMaterials = new Map(meshMaterials);
    const used = new Set([...meshMaterials.values()].filter(Boolean));
    const { mid, size } = box;
    bounds = { size: joints.size && !size.lengthSquared() ? new Vector3(1, 1, 1) : size, mid };
    animatedBounds = null;
    shadow.attach(meshes, bounds);
    navigation.setBounds(bounds);
    guides.reset(bounds);
    inspection.hover = null;
    inspection.highlighted = -1;
    inspection.flash = null;
    inspection.meshIds = new Map(meshes.map((mesh, i) => [mesh, i]));
    for (const mat of used) {
      const edit = editor.register(mat, Boolean(sourceMaps), sourceMaps, sourceSurfaces.get(mat));
      edit.plugin = new InspectionChannels(mat, inspection, edit);
    }
    updateTransparency();
    const geometries = new Set(meshes.map(mesh => mesh.geometry || mesh.sourceMesh?.geometry || mesh));
    stats = {
      geometries: geometries.size, vertices: [...geometries].reduce((sum, geometry) => sum + geometry.getTotalVertices(), 0),
      dimensions: { width: size.x, height: size.y, length: size.z, unit },
      meshes: meshes.length, materials: used.size, animations: asset.animationGroups.length,
      hasSkeleton: skeletons.size > 0 || joints.size > 0,
      skeletonOnly: joints.size > 0,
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
  // 取消旧加载请求并建立新请求状态。
  function startRequest() {
    currentRequest?.abort();
    currentRequest = new AbortController();
    return currentRequest.signal;
  }
  // 按原材质索引给已显示的模型补齐贴图。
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
  // 等本帧动画写完节点坐标再调整投影范围，暂停后沿用最后一帧，不改动取景边界。
  scene.onBeforeRenderObservable.add(() => {
    if (inspection.passMode === modeNumber.wireframe) return;
    const visible = inspection.chosen <= modeNumber.raw || (inspection.hover ?? Infinity) <= modeNumber.raw;
    const playing = active?.animationGroups[animationIndex]?.isPlaying;
    if (visible && playing && meshMaterials.size) animatedBounds = modelBounds(meshMaterials.keys(), [], false);
    shadow.update(animatedBounds ?? bounds, visible, playing);
  });
  engine.runRenderLoop(() => {
    if (document.hidden || !canvas.clientWidth || !canvas.clientHeight) return;
    const flash = inspection.flash;
    if (flash) {
      flash.opacity = .84 * Math.max(0, (flash.end - performance.now()) / 760) ** 2;
      if (flash.opacity === 0) inspection.flash = null;
    }
    if (!transforms.isDragging()) navigation.update(Math.min(60, engine.getDeltaTime()), rotating);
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
    guides.update();
  });
  function resize() {
    engine.resize();
    navigation.resize();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  return {
    // 加载模型并可先显示白模。
    async showModel(primary, files = []) {
      const signal = startRequest();
      const source = await modelSource(primary, files, signal);
      try {
        signal.throwIfAborted();
        rememberSurface(source.options.pluginOptions.gltf, sourceSurfaces);
        const skinnedNodes = new WeakMap();
        source.options.pluginOptions.gltf.onSkinLoaded = (node, mesh) => skinnedNodes.set(mesh, node);
        const asset = await LoadAssetContainerAsync(source.first, scene, source.options);
        const result = commit(asset, source.warnings, signal, /\.(gltf|glb)$/i.test(primary.name) ? 'm' : '模型单位', null, source.joints);
        transforms.attach(asset, primary.name, source.centimetersPerUnit, skinnedNodes);
        if (!result.skeletonOnly && /\.fbx$/i.test(primary.name)) edgePreview = createEdgePreview([...meshMaterials.keys()], signal);
        if (!source.staged || result.skeletonOnly) { source.release(); return result; }
        // 先把几何交给界面显示。等白模出现在画面上，再由界面调用 finishMaterials 补贴图。
        return { ...result, async finishMaterials(progress, onPreview) {
          // 暂存模型材质以供后续绑定。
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
    // 显示材质球及其材质。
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
    fit: navigation.reset, resetCamera: navigation.reset,
    focusSelection() {
      if (!transforms.root) return navigation.focusSelection();
      const node = transforms.selected;
      if (!node || node === transforms.root) return navigation.focusSelection(bounds);
      const parts = transforms.selectedMeshes;
      navigation.focusSelection(parts.length ? modelBounds(parts, []) : bounds);
    },
    setNavigationMode(mode) {
      transforms.releaseDrag();
      navigation.setMode(mode);
    },
    setHDTextures: quality.set, getStats: () => stats,
    setRenderMode, setHoverMode, ...lighting, setSkeletonVisible,
    getTransformState: transforms.getTransformState, onTransformChange: transforms.onTransformChange,
    getTransformHistory: transforms.getTransformHistory,
    undoTransform: transforms.undoTransform, redoTransform: transforms.redoTransform,
    getTransformHierarchy: transforms.getTransformHierarchy,
    setSelectionEnabled(enabled) {
      if (selecting === enabled) return;
      selecting = enabled;
      if (!enabled) {
        transforms.setTransformMode(null);
        transforms.selectMesh(null);
        clearOutlines();
        inspection.highlighted = -1;
      }
    },
    selectTransformNode(id) {
      if (!selecting) return;
      transforms.selectTransformNode(id);
      updateOutline();
    },
    setTransformMode: transforms.setTransformMode, setTransformValue: transforms.setTransformValue,
    selectTransformRoot() {
      if (!selecting) return;
      transforms.selectTransformRoot();
      updateOutline();
    },
    getEditableMaterials: editor.list, setMaterialMap: editor.setMap, setMaskChannel: editor.setChannel,
    getEditableMaterial: editor.material,
    getMaterialBaseAlpha: editor.baseAlpha,
    setMaterialBaseAlpha(id, value) { editor.setBaseAlpha(id, value); shadow.invalidate(); },
    getMaterialSurface: editor.surface,
    // 更新当前材质的表面渲染属性。
    setMaterialSurface(id, patch) {
      editor.setSurface(id, patch);
      shadow.invalidate();
      if (patch.surfaceType || patch.blendingMode) updateTransparency();
    },
    getMaterialRenderFace: editor.renderFace,
    setMaterialRenderFace(id, value) { editor.setRenderFace(id, value); shadow.invalidate(); },
    getMaterialBaseColor: editor.baseColor, setMaterialBaseColor: editor.setBaseColor,
    getMaterialEmissiveColor: editor.emissiveColor, setMaterialEmissiveColor: editor.setEmissiveColor,
    // 在预览中短暂标出指定材质。
    flashMaterial(id) {
      const material = editor.material(id);
      if (material) inspection.flash = { material, end: performance.now() + 760, opacity: .84 };
    },
    getMaterialMask: editor.mask, getMaterialOverride: editor.override, getEffectiveMap: editor.effective,
    getMaterialStrength: editor.strength, setMaterialStrength: editor.setStrength, setMaskRouting: editor.setRouting,
    getEdgePreview: () => edgePreview,
    // 获取可在检查器中操作的网格。
    getInspectableMeshes() { return [...meshMaterials.keys()]; },
    // 列出网格和对应材质供检查器使用。
    getInspectableEntries() { return [...meshMaterials].map(([mesh, material]) => ({ mesh, material })); },
    // 判断当前模型是否包含形态键。
    hasMorphTargets() { return [...meshMaterials.keys()].some(mesh => mesh.morphTargetManager?.numTargets > 0); },
    listMorphGroups: morphs.list,
    setMorphWeight(group, target, value) { morphs.setWeight(group, target, value); shadow.invalidate(); },
    // 更新被高亮显示的网格。
    setHighlightedMesh(mesh) {
      inspection.highlighted = inspection.meshIds.get(mesh) ?? -1;
    },
    // 取消尚未完成的加载。
    cancel() {
      currentRequest?.abort();
      clearOutlines();
    },
    // 打开或关闭线框视图。
    setWireframe(on) { setRenderMode(on ? 'wireframe' : 'pbr'); },
    // 切换模型自动旋转。
    setAutoRotate(on) { rotating = Boolean(on); },
    // 依照模型中的原始顺序列出动画，未命名的动画使用序号。
    listAnimations() {
      return (active?.animationGroups ?? []).map((clip, index) => ({ index, name: clip.name?.trim() || `动画 ${index + 1}` }));
    },
    // 将导入的动画重新绑定到当前模型，临时动作文件不进入可见场景。
    async addAnimations(file) {
      const owner = active, signal = currentRequest?.signal;
      if (!owner || !signal || !stats?.hasSkeleton) throw new Error('请先打开一个带骨架的模型。');
      const source = await animationSource(file, signal);
      signal.throwIfAborted();
      const motion = await LoadAssetContainerAsync(source, scene, {
        pluginExtension: source.name.endsWith('.glb') ? '.glb' : '.gltf',
        pluginOptions: { gltf: { animationStartMode: 0 } },
      });
      try {
        signal.throwIfAborted();
        if (owner !== active) throw new DOMException('预览已切换', 'AbortError');
        const joints = new Set([...standaloneJoints, ...owner.skeletons.flatMap(rig =>
          rig.bones.map(bone => bone.getTransformNode()).filter(Boolean))]);
        const candidates = new Set();
        for (const joint of joints) {
          // FBX 的预旋转和位移可能存放在骨骼的上级节点中。
          for (let node = joint; node?.parent && node.parent !== transforms.root; node = node.parent) candidates.add(node);
        }
        const paths = new Map();
        for (const node of candidates) {
          const path = jointPath(node, transforms.root);
          paths.set(path, paths.has(path) ? null : node);
        }
        const added = [];
        for (const clip of motion.animationGroups) {
          const tracks = clip.targetedAnimations.map(({ animation, target: source }) =>
            ({ animation, source, target: paths.get(jointPath(source)) })).filter(track => track.target);
          if (!tracks.some(track => joints.has(track.target))) continue;
          const label = file.name.replace(/\.fbx$/i, '');
          const group = new AnimationGroup(clip.name ? `${label} · ${clip.name}` : label, scene);
          for (const { animation, source, target } of tracks) group.addTargetedAnimation(cloneJointTrack(animation, source), target);
          added.push(group);
        }
        if (!added.length) throw new Error('没有匹配到当前模型的骨骼。请选择使用同一骨架层级的 FBX 动作。');
        owner.animationGroups.push(...added);
        return added.length;
      } finally {
        motion.dispose();
      }
    },
    // 读取当前选中的动画及其播放状态。
    getAnimationState() {
      return { index: animationIndex, playing: Boolean(active?.animationGroups[animationIndex]?.isPlaying) };
    },
    // 暂停或播放指定动画，切换时恢复上一条动画直接修改过的姿势。
    setAnimation(on, index = animationIndex) {
      const clip = active?.animationGroups[index];
      if (!clip) return;
      if (index !== animationIndex) {
        const previous = active.animationGroups[animationIndex];
        if (previous?.isStarted) {
          previous.reset();
          previous.stop(true);
        }
        animationIndex = index;
        animatedBounds = null;
      }
      if (on) clip.play(true);
      else if (clip.isPlaying) clip.pause();
      morphs.pauseEdited(clip);
      shadow.invalidate();
    },
    // 按显示区域调整渲染尺寸。
    resize,
    // 停止渲染并释放场景资源。
    dispose() {
      disposed = true;
      currentRequest?.abort();
      observer.disconnect();
      directOutline?.dispose();
      childOutline?.dispose();
      transforms.dispose();
      shadow.dispose();
      guides.dispose();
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
