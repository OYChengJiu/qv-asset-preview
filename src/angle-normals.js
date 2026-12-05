// Existing split normals are barriers. Only smooth fans touched by a newly sharp edge change.
export function supplementNormals(positions, normals, indices, angle) {
  const count = indices?.length || positions.length / 3;
  const vertex = indices?.length ? (i) => indices[i] : (i) => i;
  const pointIds = new Int32Array(positions.length / 3);
  const points = new Map();
  for (let v = 0; v < pointIds.length; v++) {
    const key = positions[v * 3] + '/' + positions[v * 3 + 1] + '/' + positions[v * 3 + 2];
    if (!points.has(key)) points.set(key, points.size);
    pointIds[v] = points.get(key);
  }
  const next = (c) => (c % 3 === 2 ? c - 2 : c + 1);
  const faces = new Float64Array(count);
  const lengths = new Float64Array(count / 3);
  const edges = new Map();
  for (let c = 0; c < count; c += 3) {
    const a = vertex(c) * 3,
      b = vertex(c + 1) * 3,
      d = vertex(c + 2) * 3;
    const x = positions[b] - positions[a],
      y = positions[b + 1] - positions[a + 1],
      z = positions[b + 2] - positions[a + 2];
    const u = positions[d] - positions[a],
      v = positions[d + 1] - positions[a + 1],
      w = positions[d + 2] - positions[a + 2];
    faces[c] = y * w - z * v;
    faces[c + 1] = z * u - x * w;
    faces[c + 2] = x * v - y * u;
    lengths[c / 3] = Math.hypot(faces[c], faces[c + 1], faces[c + 2]);
    if (!lengths[c / 3]) continue;
    for (let k = c; k < c + 3; k++) {
      const start = pointIds[vertex(k)],
        end = pointIds[vertex(next(k))];
      const key = start < end ? start + '/' + end : end + '/' + start;
      const pair = edges.get(key);
      if (!pair) edges.set(key, [k]);
      else if (pair.length <= 2) pair.push(k); // Nonmanifold edges are independent.
    }
  }
  const parent = Int32Array.from({ length: count }, (_, i) => i);
  const root = (i) => {
    while (i !== parent[i]) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const cos = Math.cos((angle * Math.PI) / 180);
  const cut = new Set();
  let sharpened = 0;
  function connect(a, b, sharp) {
    const p = vertex(a) * 3,
      q = vertex(b) * 3;
    if (
      Math.abs(normals[p] - normals[q]) > 1e-5 ||
      Math.abs(normals[p + 1] - normals[q + 1]) > 1e-5 ||
      Math.abs(normals[p + 2] - normals[q + 2]) > 1e-5
    )
      return false;
    if (sharp) {
      cut.add(a);
      cut.add(b);
    } else parent[root(a)] = root(b);
    return true;
  }
  for (const pair of edges.values()) {
    if (pair.length !== 2) continue;
    const [a, b] = pair,
      an = next(a),
      bn = next(b);
    if (pointIds[vertex(a)] !== pointIds[vertex(bn)]) continue;
    const fa = a - (a % 3),
      fb = b - (b % 3);
    const dot = faces[fa] * faces[fb] + faces[fa + 1] * faces[fb + 1] + faces[fa + 2] * faces[fb + 2];
    const sharp = dot < cos * lengths[fa / 3] * lengths[fb / 3];
    const first = connect(a, bn, sharp);
    const second = connect(an, b, sharp);
    if (sharp && (first || second)) sharpened++;
  }
  if (!sharpened) return { sharpened };
  const sums = new Map(Array.from(cut, (c) => [root(c), [0, 0, 0]]));
  for (let c = 0; c < count; c++) {
    const sum = sums.get(root(c));
    if (!sum) continue;
    const f = c - (c % 3);
    const p = vertex(c) * 3;
    const sign =
      faces[f] * normals[p] + faces[f + 1] * normals[p + 1] + faces[f + 2] * normals[p + 2] < 0 ? -1 : 1;
    for (let k = 0; k < 3; k++) sum[k] += sign * faces[f + k];
  }
  for (const [id, sum] of sums) {
    const length = Math.hypot(...sum);
    if (length) for (let k = 0; k < 3; k++) sum[k] /= length;
    else sums.delete(id);
  }
  const byCorner = new Float32Array(count * 3),
    byVertex = Float32Array.from(normals);
  const written = new Uint8Array(pointIds.length);
  let split = false;
  for (let c = 0; c < count; c++) {
    const v = vertex(c),
      p = v * 3,
      sum = sums.get(root(c));
    for (let k = 0; k < 3; k++) {
      byCorner[c * 3 + k] = sum ? sum[k] : normals[p + k];
      if (written[v] && byVertex[p + k] !== byCorner[c * 3 + k]) split = true;
      byVertex[p + k] = byCorner[c * 3 + k];
    }
    written[v] = 1;
  }
  return { sharpened, split, values: split ? byCorner : byVertex };
}
