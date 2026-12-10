import { Matrix } from '@babylonjs/core/Maths/math.vector.js';
import '@babylonjs/core/Engines/Extensions/engine.dynamicBuffer.js';

// 骨骼和形变还要在 CPU 上算一遍位置，给它们留更严格的逐帧预算。
const triangleBudget = 100000;
const animatedVertexBudget = 40000;

// 准备一个透明网格的排序数据。
function makeBatch(mesh) {
  const geometry = mesh.geometry;
  const [sub] = mesh.subMeshes;
  if (!geometry || geometry.meshes.length !== 1 || mesh.sourceMesh || mesh.instances?.length ||
      mesh.hasThinInstances || mesh.bakedVertexAnimationManager || mesh.subMeshes.length !== 1 ||
      mesh.material?.fillMode !== 0 || sub.indexStart !== 0) return;
  let indices = geometry.getIndices();
  const unindexed = mesh.isUnIndexed;
  if (unindexed) {
    // 没有索引的 glTF 三角列表，用顺序索引临时绘制，退出透明时撤销。
    if (indices?.length || sub.verticesStart || sub.verticesCount !== mesh.getTotalVertices()) return;
    indices = Uint32Array.from({ length: sub.verticesCount }, (_, i) => i);
    geometry.setIndices(indices, null, true, true);
    sub.indexCount = indices.length;
    mesh.isUnIndexed = false;
  }
  const buffer = geometry.getIndexBuffer();
  if (!buffer || !indices || sub.indexCount !== indices.length) return;
  const count = indices.length / 3;
  return {
    geometry, buffer, indices, unindexed,
    output: buffer.is32Bits ? new Uint32Array(indices.length) : new Uint16Array(indices.length),
    order: new Uint32Array(count), depth: new Float32Array(count),
    bones: null, morph: null,
  };
}

// 检测骨骼或形态键是否改变了姿态。
function poseChanged(mesh, batch) {
  let changed = false;
  if (mesh.skeleton) {
    const matrices = mesh.skeleton.getTransformMatrices(mesh);
    if (batch.bones?.length !== matrices.length) {
      batch.bones = matrices.slice();
      changed = true;
    } else {
      for (let i = 0; i < matrices.length; i++) {
        if (matrices[i] === batch.bones[i]) continue;
        batch.bones.set(matrices);
        changed = true;
        break;
      }
    }
  }
  const morph = mesh.morphTargetManager;
  if (morph) {
    batch.morph ??= [];
    for (let i = 0; i < morph.numTargets; i++) {
      const weight = morph.getTarget(i).influence;
      if (batch.morph[i] === weight) continue;
      batch.morph[i] = weight;
      changed = true;
    }
  }
  return changed;
}

// 按视轴深度重排批次内的三角形。
function sortBatch(mesh, batch, view, engine) {
  // 平移对同一网格内所有三角形的深度影响相同，只比较视轴在模型空间的三个系数。
  const x = view[2], y = view[6], z = view[10];
  if (!poseChanged(mesh, batch) && batch.x === x && batch.y === y && batch.z === z) return;
  const positions = mesh.getPositionData(!!mesh.skeleton && mesh.computeBonesUsingShaders, !!mesh.morphTargetManager);
  if (!positions) return;
  batch.x = x;
  batch.y = y;
  batch.z = z;
  const { indices, output, order, depth } = batch;
  for (let i = 0, k = 0; i < order.length; i++, k += 3) {
    const a = indices[k] * 3, b = indices[k + 1] * 3, c = indices[k + 2] * 3;
    depth[i] = (positions[a] + positions[b] + positions[c]) * x +
      (positions[a + 1] + positions[b + 1] + positions[c + 1]) * y +
      (positions[a + 2] + positions[b + 2] + positions[c + 2]) * z;
    order[i] = i;
  }
  // 查看器使用右手坐标，较远的 Z 更小。同深度保持文件中的次序，三角形绕序也不动。
  order.sort((a, b) => depth[a] - depth[b]);
  let different = false;
  for (let i = 0, k = 0; i < order.length; i++, k += 3) {
    const j = order[i] * 3;
    if (output[k] !== indices[j] || output[k + 1] !== indices[j + 1] || output[k + 2] !== indices[j + 2]) different = true;
    output[k] = indices[j];
    output[k + 1] = indices[j + 1];
    output[k + 2] = indices[j + 2];
  }
  // 只更新 GPU 缓冲。UV、拾取、法线预览仍使用模型的原始索引。
  if (different) engine.updateDynamicIndexBuffer(batch.buffer, output);
}

// 管理场景中需要逐帧排序的透明网格。
export function createTransparentOrder(scene) {
  const engine = scene.getEngine();
  const worldView = Matrix.Identity();
  const candidates = new Map();

  // 同组的不同网格按视轴深度排列，避免宽发片因中心偏离屏幕而排到眼睛后面。
  scene.setRenderingOrder(0, null, null, (a, b) => {
    const priority = a.getMesh().alphaIndex - b.getMesh().alphaIndex;
    if (priority) return priority;
    const p = a.getBoundingInfo().boundingSphere.centerWorld;
    const q = b.getBoundingInfo().boundingSphere.centerWorld;
    const m = scene.getViewMatrix().m;
    return (p.x - q.x) * m[2] + (p.y - q.y) * m[6] + (p.z - q.z) * m[10];
  });

  // 还原网格原始索引和绘制顺序。
  function restore(mesh, batch) {
    if (!batch || batch.geometry.getIndexBuffer() !== batch.buffer || batch.geometry.isDisposed()) return;
    if (batch.unindexed && mesh.geometry === batch.geometry) {
      mesh.isUnIndexed = true;
      mesh.subMeshes[0].indexCount = 0;
      batch.geometry.setIndices([], null, false, true);
    } else {
      engine.updateDynamicIndexBuffer(batch.buffer, batch.indices);
    }
  }

  const observer = scene.onBeforeDrawPhaseObservable.add(() => {
    if (scene.forceWireframe) return;
    for (const [mesh, old] of candidates) {
      if (!mesh.isEnabled() || !mesh.isVisible) continue;
      try {
        let batch = old;
        if (!batch || mesh.geometry !== batch.geometry || batch.buffer !== mesh.geometry.getIndexBuffer()) {
          restore(mesh, batch);
          batch = makeBatch(mesh);
          if (!batch) { candidates.delete(mesh); continue; }
          candidates.set(mesh, batch);
        }
        mesh.getWorldMatrix().multiplyToRef(scene.getViewMatrix(), worldView);
        sortBatch(mesh, batch, worldView.m, engine);
      } catch (error) {
        // 某些导入器只保留 GPU 数据，不能为此中断场景的渲染循环。
        restore(mesh, candidates.get(mesh));
        candidates.delete(mesh);
        console.warn('透明面排序已回退到网格级别', error);
      }
    }
  });

  // 清空排序数据并还原网格状态。
  function reset() {
    for (const [mesh, batch] of candidates) restore(mesh, batch);
    candidates.clear();
  }
  return {
    // 根据当前视角刷新透明网格的顺序。
    refresh(meshMaterials) {
      reset();
      let faces = triangleBudget, animated = animatedVertexBudget;
      for (const [mesh, mat] of meshMaterials) {
        if (!mat?.needAlphaBlending()) continue;
        const count = mesh.isUnIndexed ? mesh.getTotalVertices() : mesh.getTotalIndices();
        const cost = mesh.skeleton || mesh.morphTargetManager ? mesh.getTotalVertices() : 0;
        if (count < 6 || count % 3 || count / 3 > faces || cost > animated) continue;
        faces -= count / 3;
        animated -= cost;
        candidates.set(mesh, null);
      }
    },
    reset,
    // 撤销排序并释放相关资源。
    dispose() {
      scene.onBeforeDrawPhaseObservable.remove(observer);
      reset();
    },
  };
}
