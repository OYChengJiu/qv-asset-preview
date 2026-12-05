import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restoreSkinBindings } from '../public/engine/skin-bindings_v19.mjs';

test('meshes sharing joints retain separate FBX bind spaces', () => {
  const doc = {
    nodes: [{ name: 'joint' }, { name: 'shirt', mesh: 0, skin: 0 }, { name: 'head', mesh: 1, skin: 0 }],
    meshes: [{ primitives: [{}] }, { primitives: [{}] }],
    skins: [{ joints: [0], inverseBindMatrices: 0 }],
    buffers: [{ byteLength: 64 }],
    bufferViews: [{ buffer: 0, byteLength: 64 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 1, type: 'MAT4' }],
  };
  const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const json = Buffer.from(JSON.stringify(doc));
  const padded = Math.ceil(json.length / 4) * 4;
  const input = Buffer.alloc(28 + padded + 64);
  input.writeUInt32LE(0x46546c67, 0);
  input.writeUInt32LE(2, 4);
  input.writeUInt32LE(input.length, 8);
  input.writeUInt32LE(padded, 12);
  input.writeUInt32LE(0x4e4f534a, 16);
  input.fill(0x20, 20, 20 + padded);
  json.copy(input, 20);
  input.writeUInt32LE(64, 20 + padded);
  input.writeUInt32LE(0x004e4942, 24 + padded);
  for (const [i, v] of matrix.entries()) input.writeFloatLE(v, 28 + padded + i * 4);
  const headOffset = [...matrix];
  headOffset[3] = 4;
  const source = {
    rootnode: { children: [{ name: 'shirt', meshes: [0] }, { name: 'head', meshes: [1] }] },
    meshes: [{ bones: [{ name: 'joint', offsetmatrix: matrix }] },
      { bones: [{ name: 'joint', offsetmatrix: headOffset }] }],
  };
  const warnings = new Set();
  const output = Buffer.from(restoreSkinBindings(input, source, warnings));
  const newPadded = output.readUInt32LE(12);
  const actual = JSON.parse(output.subarray(20, 20 + newPadded));
  assert.equal(warnings.size, 0);
  assert.deepEqual(actual.nodes.map(node => node.skin), [undefined, 0, 1]);
  const binary = 28 + newPadded;
  const bind = actual.accessors[actual.skins[1].inverseBindMatrices];
  assert.equal(output.readFloatLE(binary + actual.bufferViews[bind.bufferView].byteOffset + 12 * 4), 4);
  assert.equal(output.readFloatLE(binary + 12 * 4), 0);
});
