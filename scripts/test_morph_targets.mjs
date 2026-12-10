import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asciiFbx } from '../public/engine/fbx-layout.mjs';
import { restoreFbxShapes } from '../public/engine/fbx-shapes.mjs';
import { appendGlbData } from '../public/engine/glb-data.mjs';
import { createMorphControls } from '../src/features/model/morph-controls.js';

// 构造包含形态键的 FBX 样例。
function shapeSource(duplicate = false) {
  const vertices = [0, 0, 0, 1, 0, 0, 0, 1, 0];
  if (duplicate) vertices.push(0, 0, 0);
  // 这两个 ID 超出 Number 的精确整数范围，转换成 Number 会丢失通道关系。
  const fbx = `
Objects: {
  Geometry: 1, "Geometry::Face", "Mesh" {
    Vertices: *${vertices.length} { a: ${vertices} }
    PolygonVertexIndex: *3 { a: 0,1,-3 }
  }
  Model: 2, "Model::Face", "Mesh" {}
  Deformer: 3, "Deformer::BST", "BlendShape" {}
  Deformer: 9007199254740992, "SubDeformer::BST.Smile", "BlendShapeChannel" {
    DeformPercent: 25
    FullWeights: *1 { a: 100 }
  }
  Geometry: 9007199254740993, "Geometry::Smile", "Shape" {
    Indexes: *1 { a: 0 }
    Vertices: *3 { a: 0,0,.25 }
    Normals: *3 { a: 0,1,-1 }
  }
}
Connections: {
  C: "OO", 1, 2
  C: "OO", 3, 1
  C: "OO", 9007199254740992, 3
  C: "OO", 9007199254740993, 9007199254740992
}`;
  return asciiFbx(new TextEncoder().encode(fbx));
}

// 生成用于回填形态键的目标模型。
function model(targetCount = 3) {
  // 第四个渲染顶点与第一个共用控制点，UV 和硬边角法线不同。
  const data = new Float32Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0,
    0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 0,
    0, 0, 1, 0, 0, 1, 1, 1,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  ]);
  const primitive = { attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 } };
  if (targetCount) primitive.targets = [{ POSITION: 3 }];
  const doc = {
    asset: { version: '2.0' },
    buffers: [{}],
    nodes: [{ name: 'Face', mesh: 0 }],
    meshes: [{ name: 'Face', primitives: [primitive] }],
    bufferViews: [[0, 48], [48, 48], [96, 32], [128, 48]].map(([byteOffset, byteLength]) =>
      ({ buffer: 0, byteOffset, byteLength })),
    accessors: [4, 4, 4, targetCount || 4].map((count, bufferView) =>
      ({ bufferView, componentType: 5126, type: bufferView === 2 ? 'VEC2' : 'VEC3', count })),
  };
  return appendGlbData(doc, new Uint8Array(data.buffer), []);
}

// 读取转换结果供断言比对。
function read(glb) {
  const size = new DataView(glb.buffer).getUint32(12, true);
  const doc = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + size)));
  const binary = glb.subarray(28 + size);
  const vectors = index => {
    const accessor = doc.accessors[index];
    assert.equal(accessor.count, 4);
    const start = binary.byteOffset + doc.bufferViews[accessor.bufferView].byteOffset;
    return [...new Float32Array(glb.buffer, start, 12)];
  };
  return { mesh: doc.meshes[0], binary, vectors };
}

test('FBX sparse offsets follow every split corner, keeping independent base UV and hard normals', async () => {
  const input = model();
  const warnings = new Set();
  const { mesh, binary, vectors } = read(await restoreFbxShapes(input, shapeSource(), warnings));
  assert.equal(warnings.size, 0);
  const original = read(input);
  assert.deepEqual(binary.subarray(0, original.binary.length), original.binary);
  assert.deepEqual(mesh.primitives[0].attributes, original.mesh.primitives[0].attributes);
  assert.deepEqual(mesh.extras.targetNames, ['BST.Smile']);
  assert.deepEqual(mesh.weights, [.25]);
  const [target] = mesh.primitives[0].targets;
  assert.deepEqual(vectors(target.POSITION), [0, 0, .25, 0, 0, 0, 0, 0, 0, 0, 0, .25]);
  assert.deepEqual(vectors(target.NORMAL), [0, 1, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test('ambiguous coincident FBX points keep valid original targets and warn about absent or broken targets', async () => {
  for (const count of [0, 3, 4]) {
    const input = model(count);
    const warnings = new Set();
    const out = await restoreFbxShapes(input, shapeSource(true), warnings);
    if (count === 4) {
      assert.equal(warnings.size, 0);
      assert.equal(out, input);
    } else {
      assert.match([...warnings].join(' '), /控制点/);
      assert.equal(read(out).mesh.primitives[0].targets, undefined);
    }
  }
});

test('material primitives share a weight, independent meshes and untargeted animations remain independent', () => {
  const controls = createMorphControls();
  const siblings = [];
  const parent = { name: 'Head', getChildren: filter => siblings.filter(filter) };
  // 取出待验证的模型数据片段。
  function part(uniqueId, path) {
    const targets = [{ name: 'Smile', influence: .25 }, { name: 'Blink', influence: 0 }];
    const manager = { uniqueId, numTargets: targets.length, getTarget: index => targets[index] };
    const mesh = {
      name: 'Part' + uniqueId, parent, morphTargetManager: manager,
      _internalMetadata: { gltf: { pointers: [path] } },
    };
    siblings.push(mesh);
    return targets;
  }
  const left = part(1, '/meshes/0/primitives/0');
  const right = part(2, '/meshes/0/primitives/1');
  const other = part(3, '/meshes/1/primitives/0');
  const tracks = [left[0], right[0], left[1], other[0], { name: 'Bone' }].map(target =>
    ({ target, paused: false, pause() { this.paused = true; } }));
  controls.attach([...siblings, siblings[0]], { animatables: tracks });
  const groups = controls.list();
  assert.deepEqual(groups.map(group => group.name), ['Head', 'Part3']);
  assert.equal(groups[0].targets[0].value, .25);
  controls.setWeight(groups[0].id, '0', .8);
  assert.deepEqual([left[0].influence, right[0].influence, other[0].influence], [.8, .8, .25]);
  assert.deepEqual(tracks.map(track => track.paused), [true, true, false, false, false]);
  for (const track of tracks) track.paused = false;
  controls.pauseEdited();
  assert.deepEqual(tracks.map(track => track.paused), [true, true, false, false, false]);
  // 换片段时，恢复上一条轨道的初始值也不能覆盖手动设置的权重。
  const nextTracks = [right[0], right[1]].map(target => ({ target, paused: false, pause() { this.paused = true; } }));
  left[0].influence = right[0].influence = .25;
  controls.pauseEdited({ animatables: nextTracks });
  assert.deepEqual([left[0].influence, right[0].influence], [.8, .8]);
  assert.deepEqual(nextTracks.map(track => track.paused), [true, false]);
  left[1].influence = .42;
  assert.equal(controls.list()[0].targets[1].value, .42);
  for (const invalid of [NaN, Infinity, -1, 1.1]) assert.throws(() => controls.setWeight('1', '0', invalid));
  for (const track of tracks) track.paused = false;
  controls.attach([]);
  controls.pauseEdited();
  assert.ok(tracks.every(track => !track.paused));
  assert.deepEqual(controls.list(), []);
  assert.throws(() => controls.setWeight('1', '0', .5));
});
