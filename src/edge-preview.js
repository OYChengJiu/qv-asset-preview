import { Geometry } from '@babylonjs/core/Meshes/geometry.js';
import { SubMesh } from '@babylonjs/core/Meshes/subMesh.js';

function expand(values, indices, size) {
  const out = new Float32Array(indices.length * size);
  for (let c = 0; c < indices.length; c++) {
    for (let k = 0; k < size; k++) out[c * size + k] = values[indices[c] * size + k];
  }
  return out;
}

function retangent(t, oldNormals, newNormals) {
  const result = Float32Array.from(t);
  for (let p = 0, q = 0; p < newNormals.length; p += 3, q += 4) {
    const x = newNormals[p],
      y = newNormals[p + 1],
      z = newNormals[p + 2];
    if (x === oldNormals[p] && y === oldNormals[p + 1] && z === oldNormals[p + 2]) continue;
    const dot = t[q] * x + t[q + 1] * y + t[q + 2] * z;
    let u = t[q] - dot * x,
      v = t[q + 1] - dot * y,
      w = t[q + 2] - dot * z;
    let len = Math.hypot(u, v, w);
    if (len < 1e-8) {
      // The old tangent can point along the new normal. Use its old bitangent as a reference.
      const bx = oldNormals[p + 1] * t[q + 2] - oldNormals[p + 2] * t[q + 1];
      const by = oldNormals[p + 2] * t[q] - oldNormals[p] * t[q + 2];
      const bz = oldNormals[p] * t[q + 1] - oldNormals[p + 1] * t[q];
      u = by * z - bz * y;
      v = bz * x - bx * z;
      w = bx * y - by * x;
      len = Math.hypot(u, v, w);
      if (len < 1e-8) {
        if (Math.abs(x) < 0.8) {
          u = 0;
          v = z;
          w = -y;
        } else {
          u = -z;
          v = 0;
          w = x;
        }
        len = Math.hypot(u, v, w);
      }
    }
    if (len > 0) {
      result[q] = u / len;
      result[q + 1] = v / len;
      result[q + 2] = w / len;
    }
  }
  return result;
}

function alternate(record, result) {
  if (!result.values) return null;
  const { source, mesh } = record;
  const id = source.id + '-angle-' + mesh.uniqueId;
  const indices = source.getIndices();
  const next = result.split ? new Geometry(id, mesh.getScene()) : source.copy(id);
  try {
    if (result.split) {
      for (const kind of source.getVerticesDataKinds()) {
        if (kind === 'normal') continue;
        const size = source.getVertexBuffer(kind).getSize();
        next.setVerticesData(kind, expand(source.getVerticesData(kind), indices, size), false, size);
      }
      next.setIndices(Uint32Array.from(indices, (_, i) => i));
    }
    next.setVerticesData('normal', result.values);
    const t = next.getVerticesData('tangent');
    if (t) {
      const original = source.getVerticesData('normal');
      next.setVerticesData(
        'tangent',
        retangent(t, result.split ? expand(original, indices, 3) : original, result.values)
      );
    }
    return next;
  } catch (error) {
    next.dispose();
    throw error;
  }
}

function activate(record, geometry, split = false) {
  const { mesh, source, ranges } = record;
  if (!geometry && !record.override) return;
  const old = record.override;
  mesh.isUnIndexed = record.unindexed;
  (geometry || source).applyToMesh(mesh);
  // Index ranges and draw order remain identical. A split only changes the vertex ranges.
  mesh.releaseSubMeshes();
  for (const sub of ranges) {
    SubMesh.AddToMesh(
      sub.materialIndex,
      split ? sub.indexStart : sub.verticesStart,
      split ? sub.indexCount : sub.verticesCount,
      sub.indexStart,
      sub.indexCount,
      mesh
    );
  }
  mesh.synchronizeInstances();
  record.override = geometry;
  old?.dispose();
}

// Compare on a temporary geometry. Restoring the source also restores its original GPU buffers and indexing.
export function createEdgePreview(meshes, signal) {
  const entries = [...new Set(meshes.map((m) => m.sourceMesh || m))];
  const eligible = entries.filter(
    (m) =>
      m.geometry &&
      m.isVerticesDataPresent('normal') &&
      !m.morphTargetManager?.numTargets &&
      !m.skeleton &&
      (m.material?.fillMode ?? 0) === 0
  );
  if (!eligible.length) return null;
  const records = eligible.map((mesh) => ({
    mesh,
    source: mesh.geometry,
    unindexed: mesh.isUnIndexed,
    override: null,
    ranges: mesh.subMeshes.map(
      ({ materialIndex, verticesStart, verticesCount, indexStart, indexCount }) => ({
        materialIndex,
        verticesStart,
        verticesCount,
        indexStart,
        indexCount
      })
    )
  }));
  let job;
  signal.addEventListener(
    'abort',
    () => {
      job?.abort();
      records.forEach((r) => activate(r, null));
    },
    { once: true }
  );

  async function set(value) {
    job?.abort();
    signal.throwIfAborted();
    if (value === 'source') {
      records.forEach((r) => activate(r, null));
      return 0;
    }
    const angle = Number(value);
    if (!Number.isFinite(angle) || angle <= 0 || angle >= 180) throw new Error('请选择有效的锐边角度。');
    const worker = new Worker(new URL('./angle-normals.worker.js', import.meta.url), { type: 'module' });
    const controller = new AbortController();
    job = controller;
    try {
      const inputs = records.map(({ source }) => ({
        positions: source.getVerticesData('position'),
        indices: source.getIndices(),
        normals: source.getVerticesData('normal')
      }));
      const results = await new Promise((res, rej) => {
        controller.signal.addEventListener(
          'abort',
          () => rej(new DOMException('模型已切换', 'AbortError')),
          { once: true }
        );
        worker.onmessage = ({ data }) => (data.error ? rej(new Error(data.error)) : res(data.results));
        worker.onerror = () => rej(new Error('计算锐边失败，请重新选择。'));
        worker.postMessage({ meshes: inputs, angle });
      });
      controller.signal.throwIfAborted();
      const geometries = [];
      try {
        results.forEach((r, i) => geometries.push(alternate(records[i], r)));
      } catch (error) {
        geometries.forEach((g) => g?.dispose());
        throw error;
      }
      records.forEach((record, i) => activate(record, geometries[i], results[i].split));
      return results.reduce((n, result) => n + result.sharpened, 0);
    } finally {
      worker.terminate();
      if (job === controller) job = null;
    }
  }
  return { set, skipped: entries.length - eligible.length };
}
