import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { Matrix } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { createTransparentOrder } from '../src/features/model/transparent-order.js';

const original = [0, 1, 2, 3, 4, 5];
const reversed = [3, 4, 5, 0, 1, 2];

// 创建透明排序测试所用的场景与相机。
function setup(t, { indexed = true } = {}) {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const mesh = new Mesh('layers', scene);
  mesh.setVerticesData('position', [-1, -1, 1, 1, -1, 1, 0, 1, 1, -1, -1, -1, 1, -1, -1, 0, 1, -1]);
  if (indexed) mesh.setIndices(original.slice());
  else mesh.isUnIndexed = true;
  const mat = mesh.material = new StandardMaterial('glass', scene);
  mat.alpha = .5;
  mat.backFaceCulling = false;
  mesh.computeWorldMatrix(true);
  let camera = Matrix.Identity();
  scene.getViewMatrix = () => camera;
  const writes = [];
  engine.updateDynamicIndexBuffer = (_buffer, indices) => writes.push([...indices]);
  const order = createTransparentOrder(scene);
  t.after(() => { order.dispose(); scene.dispose(); engine.dispose(); });
  return {
    scene, mesh, mat, writes,
    refresh: () => order.refresh(new Map([[mesh, mat]])),
    draw: (view = camera) => {
      camera = view;
      scene.onBeforeDrawPhaseObservable.notifyObservers(scene);
    },
  };
}

test('两层透明面随视轴换序，保留 CPU 索引、双面绕序和原始子网格', t => {
  const { mesh, mat, writes, refresh, draw } = setup(t);
  const submesh = mesh.subMeshes[0];
  const source = mesh.getIndices();
  const position = t.mock.method(mesh, 'getPositionData');
  refresh();
  draw();
  assert.deepEqual(writes, [reversed]);
  for (let i = 0; i < 15; i++) draw(Matrix.Translation(i, 0, i));
  assert.equal(position.mock.callCount(), 1);
  assert.equal(writes.length, 1);
  draw(Matrix.RotationY(Math.PI));
  assert.deepEqual(writes.at(-1), original);
  draw(Matrix.Identity());
  assert.deepEqual(writes.at(-1), reversed);
  assert.equal(mesh.getIndices(), source);
  assert.deepEqual(source, original);
  assert.equal(mesh.subMeshes[0], submesh);
  assert.equal(mat.backFaceCulling, false);
  mat.alpha = 1;
  refresh();
  assert.deepEqual(writes.at(-1), original);
  draw();
  assert.equal(writes.length, 4);
});

test('临时给无索引三角列表加索引，退出透明后恢复原始绘制方式', t => {
  const { mesh, mat, writes, refresh, draw } = setup(t, { indexed: false });
  refresh();
  draw();
  assert.deepEqual(writes, [reversed]);
  assert.equal(mesh.isUnIndexed, false);
  mat.alpha = 1;
  refresh();
  assert.equal(mesh.isUnIndexed, true);
  assert.equal(mesh.getTotalIndices(), 0);
  assert.equal(mesh.subMeshes[0].indexCount, 0);
});

test('线框比较的第二次渲染不重排，形变改变后静止视轴也会更新', t => {
  const { scene, mesh, writes, refresh, draw } = setup(t);
  const weight = { influence: 0 };
  Object.defineProperty(mesh, 'morphTargetManager', { value: { numTargets: 1, getTarget: () => weight }, configurable: true });
  const positions = mesh.getVerticesData('position');
  t.mock.method(mesh, 'getPositionData', () => positions.map((v, i) => i % 3 === 2 && weight.influence ? -v : v));
  refresh();
  draw();
  scene.forceWireframe = true;
  weight.influence = 1;
  draw();
  assert.deepEqual(writes, [reversed]);
  scene.forceWireframe = false;
  draw();
  assert.deepEqual(writes, [reversed, original]);
  delete mesh.morphTargetManager;
});

test('共享几何和超过预算的大网格不改索引', t => {
  const { mesh, writes, refresh, draw } = setup(t);
  const other = mesh.clone('shared');
  refresh();
  draw();
  assert.equal(writes.length, 0);
  other.dispose();
  t.mock.method(mesh, 'getTotalIndices', () => 300003);
  refresh();
  draw();
  assert.equal(writes.length, 0);
});
