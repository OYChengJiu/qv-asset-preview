import { supplementNormals } from './angle-normals.js';
self.onmessage = ({ data: { meshes, angle } }) => {
  try {
    const results = meshes.map((m) => supplementNormals(m.positions, m.normals, m.indices, angle));
    self.postMessage(
      { results },
      results.filter((r) => r.values).map((r) => r.values.buffer)
    );
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
