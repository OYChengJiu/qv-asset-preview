import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AssetContainer } from '@babylonjs/core/assetContainer.js';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Quaternion } from '@babylonjs/core/Maths/math.vector.js';
import { Scene } from '@babylonjs/core/scene.js';
import { createTransformGizmo } from '../src/features/model/transform-gizmo.js';

test('整模绕原点变换时，各部件沿用自己的局部坐标', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const asset = new AssetContainer(scene);
  const near = CreateBox('近处部件', {}, scene);
  const far = CreateBox('远处部件', {}, scene);
  near.position.x = 2;
  far.position.x = 5;
  asset.meshes.push(near, far);
  asset.populateRootNodes();
  const tools = createTransformGizmo(scene, () => {});
  try {
    tools.attach(asset, '组合模型');
    tools.selectTransformRoot();
    assert.equal(tools.getTransformState().isRoot, true);
    assert.deepEqual(tools.selectedMeshes, [near, far]);
    tools.setTransformValue('position', 'x', 6);
    tools.setTransformValue('rotation', 'y', 90);
    tools.setTransformValue('scale', 'x', 2);
    for (const [mesh, offset] of [[near, 2], [far, 5]]) {
      mesh.computeWorldMatrix(true);
      const point = mesh.getAbsolutePosition();
      assert.ok(Math.abs(point.x - 6) < 1e-5);
      assert.ok(Math.abs(Math.abs(point.z) - offset * 2) < 1e-5);
      assert.equal(mesh.position.x, offset);
    }
    tools.selectMesh(near);
    assert.equal(tools.getTransformState().isRoot, false);
    assert.deepEqual(tools.selectedMeshes, [near]);
    tools.setTransformValue('position', 'x', 3);
    assert.equal(near.position.x, 3);
    assert.equal(far.position.x, 5);
    tools.selectTransformRoot();
    assert.equal(tools.getTransformState().position[0], 6);
    tools.clear();
    assert.equal(tools.getTransformState(), null);
    assert.deepEqual(tools.selectedMeshes, []);
  } finally {
    tools.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('点选拆开绘制的网格时，旋转原来的 glTF 节点', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const asset = new AssetContainer(scene);
  const part = new TransformNode('表盘', scene);
  part._internalMetadata = { gltf: { pointers: ['/nodes/1'] } };
  part.rotationQuaternion = Quaternion.Identity();
  asset.transformNodes.push(part);
  for (const name of ['刻度', '底板']) {
    const mesh = CreateBox(name, {}, scene);
    mesh.parent = part;
    asset.meshes.push(mesh);
  }
  asset.populateRootNodes();
  const tools = createTransformGizmo(scene, () => {});
  try {
    tools.attach(asset, '钟');
    tools.selectMesh(asset.meshes[0]);
    assert.equal(tools.getTransformState().name, '表盘');
    assert.deepEqual(tools.selectedMeshes, asset.meshes);
    tools.setTransformValue('rotation', 'z', 30);
    tools.selectMesh(asset.meshes[1]);
    assert.ok(Math.abs(tools.getTransformState().rotation[2] - 30) < 1e-5);
    assert.ok(Math.abs(part.rotationQuaternion.z - Math.sin(Math.PI / 12)) < 1e-5);
    tools.selectMesh(null);
    assert.equal(tools.getTransformState(), null);
    assert.deepEqual(tools.selectedMeshes, []);
    tools.selectTransformRoot();
    assert.equal(tools.getTransformState().name, '钟');
  } finally {
    tools.dispose();
    scene.dispose();
    engine.dispose();
  }
});
