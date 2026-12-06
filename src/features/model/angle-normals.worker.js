import { supplementNormals } from './angle-normals.js';
self.onmessage = ({ data: { meshes, angle } }) => {
  try {
    const results = meshes.map((m) => supplementNormals(m.positions, m.normals, m.indices, angle));
    // 只把新算出的法线缓冲区交回主线程，原始模型留给“恢复原始法线”使用。
    self.postMessage(
      { results },
      results.filter((r) => r.values).map((r) => r.values.buffer)
    );
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
