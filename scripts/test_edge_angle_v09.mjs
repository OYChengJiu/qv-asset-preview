import assert from 'node:assert/strict';
import { supplementNormals } from '../src/features/model/angle-normals.js';

// The +Z and +Y faces share the same control points and a continuous exported normal.
const xyz = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
const indices = new Uint32Array([0, 1, 2, 1, 0, 3]);
const tilted = [0, Math.SQRT1_2, Math.SQRT1_2];
const normals = new Float32Array([...tilted, ...tilted, 0, 0, 1, 0, 1, 0]);
const before = normals.slice();
const hard = supplementNormals(xyz, normals, indices, 45);
assert.equal(hard.sharpened, 1);
assert.equal(hard.split, true);
assert.deepEqual([...hard.values], [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0]);
assert.deepEqual(normals, before);
assert.equal(supplementNormals(xyz, normals, indices, 105).sharpened, 0);

const reversed = supplementNormals(
  xyz,
  Float32Array.from(normals, (n) => -n),
  indices,
  45
);
for (let i = 0; i < hard.values.length; i++)
  assert.ok(Math.abs(hard.values[i] + reversed.values[i]) < 1e-7);

const triangleSoup = Float32Array.from(
  Array.from(indices).flatMap((i) => [...xyz.subarray(i * 3, i * 3 + 3)])
);
assert.equal(supplementNormals(triangleSoup, hard.values, null, 15).sharpened, 0);
const smooth = Float32Array.from(
  Array.from(indices).flatMap((i) => [...normals.subarray(i * 3, i * 3 + 3)])
);
assert.deepEqual(supplementNormals(triangleSoup, smooth, null, 45).values, hard.values);

// A third face sharing the same edge must never weld two overlapping shells together.
assert.equal(supplementNormals(xyz, normals, new Uint32Array([...indices, 0, 1, 2]), 30).sharpened, 0);
console.log(
  'Angle cuts, explicit sharp corners, indexed and per-corner meshes, and nonmanifold edges passed.'
);
