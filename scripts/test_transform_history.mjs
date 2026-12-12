import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Quaternion } from '@babylonjs/core/Maths/math.vector.js';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Scene } from '@babylonjs/core/scene.js';
import { createTransformGizmo } from '../src/features/model/transform-gizmo.js';
import { createTransformHistory } from '../src/features/model/transform-history.js';

function fixture(t) {
  const engine = new NullEngine(), scene = new Scene(engine);
  const bounds = t.mock.fn(), changes = t.mock.fn();
  const tools = createTransformGizmo(scene, bounds);
  tools.onTransformChange(changes);
  t.after(() => { tools.dispose(); scene.dispose(); engine.dispose(); });
  const group = new TransformNode('组', scene);
  const left = CreateBox('方块', {}, scene), right = CreateBox('方块', {}, scene);
  left.position.x = -2;
  right.position.x = 2;
  left.parent = right.parent = group;
  tools.attach({ meshes: [left, right], transformNodes: [group] }, '组合.glb');
  const history = (canUndo, canRedo) =>
    assert.deepEqual(tools.getTransformHistory(), { canUndo, canRedo });
  return { scene, tools, group, left, right, bounds, changes, history };
}

test('整模的位置、欧拉角和缩放按提交顺序逐步撤销、重做并刷新检查器和边界', t => {
  const { tools, bounds, changes, history } = fixture(t);
  tools.selectTransformRoot();
  history(false, false);
  assert.equal(tools.undoTransform(), false);
  assert.equal(tools.redoTransform(), false);
  const states = [tools.getTransformState()];
  for (const [field, axis, value] of [['position', 'z', 1.25], ['rotation', 'x', -45], ['scale', 'y', -2]]) {
    tools.setTransformValue(field, axis, value);
    states.push(tools.getTransformState());
    history(true, false);
  }
  assert.deepEqual(states[3].position, [0, 0, 1.25]);
  assert.equal(tools.root.rotation.x, -Math.PI / 4);
  assert.deepEqual(states[3].scale, [1, -2, 1]);
  function step(action, index) {
    bounds.mock.resetCalls();
    changes.mock.resetCalls();
    assert.equal(tools[action](), true);
    assert.equal(tools.root.rotationQuaternion, null);
    assert.deepEqual(tools.getTransformState(), states[index]);
    assert.equal(bounds.mock.callCount(), 1);
    assert.deepEqual(changes.mock.calls.map(call => call.arguments[0]), [states[index]]);
    history(index > 0, index < 3);
  }
  for (const index of [2, 1, 0]) step('undoTransform', index);
  for (const index of [1, 2, 3]) step('redoTransform', index);
  assert.equal(tools.redoTransform(), false);
});

test('四元数旋转回退到导入时的朝向，保留镜像和不等比缩放', t => {
  const { tools, left } = fixture(t);
  const initial = Quaternion.FromEulerAngles(.25, -.5, .125);
  left.rotationQuaternion = initial.clone();
  left.scaling.set(-1, 2, .5);
  tools.selectTransformNode(left.uniqueId);
  tools.setTransformValue('rotation', 'y', 60);
  const rotated = Quaternion.FromEulerAngles(.25, Math.PI / 3, .125);
  assert.ok(left.rotationQuaternion.equalsWithEpsilon(rotated, 1e-8));
  assert.equal(tools.undoTransform(), true);
  assert.ok(left.rotationQuaternion.equalsWithEpsilon(initial, 1e-8));
  assert.deepEqual(left.scaling.asArray(), [-1, 2, .5]);
  assert.equal(tools.redoTransform(), true);
  assert.ok(left.rotationQuaternion.equalsWithEpsilon(rotated, 1e-8));
  assert.deepEqual(left.scaling.asArray(), [-1, 2, .5]);
});

test('父级与同名子物体共用时间顺序，撤销和重做不切换选择，空选时也可操作', t => {
  const { tools, group, left, right, changes, bounds } = fixture(t);
  for (const [node, value] of [[group, 5], [left, -4], [right, 3]]) {
    tools.selectTransformNode(node.uniqueId);
    tools.setTransformValue('position', 'x', value);
  }
  tools.selectTransformNode(left.uniqueId);
  assert.equal(tools.undoTransform(), true);
  assert.deepEqual([group.position.x, left.position.x, right.position.x], [5, -4, 2]);
  assert.equal(tools.selected, left);
  assert.equal(changes.mock.calls.at(-1).arguments[0].id, left.uniqueId);
  tools.selectMesh(null);
  bounds.mock.resetCalls();
  changes.mock.resetCalls();
  assert.equal(tools.undoTransform(), true);
  assert.deepEqual([group.position.x, left.position.x, right.position.x], [5, -2, 2]);
  assert.equal(tools.undoTransform(), true);
  assert.equal(group.position.x, 0);
  assert.equal(tools.undoTransform(), false);
  assert.equal(tools.redoTransform(), true);
  assert.equal(tools.redoTransform(), true);
  assert.equal(tools.redoTransform(), true);
  assert.deepEqual([group.position.x, left.position.x, right.position.x], [5, -4, 3]);
  assert.equal(tools.getTransformState(), null);
  assert.equal(bounds.mock.callCount(), 5);
  assert.deepEqual(changes.mock.calls.map(call => call.arguments[0]), Array(5).fill(null));
});

test('无效输入、相同数值和切换选择保留重做，只有实际新变换才截断重做', t => {
  const { tools, left, right, history } = fixture(t);
  left.rotationQuaternion = Quaternion.FromEulerAngles(.2, .3, .4);
  tools.selectTransformNode(left.uniqueId);
  tools.setTransformValue('position', 'y', 8);
  assert.equal(tools.undoTransform(), true);
  tools.setTransformValue('position', 'y', 0);
  tools.setTransformValue('rotation', 'x', tools.getTransformState().rotation[0]);
  tools.setTransformValue('scale', 'x', NaN);
  tools.setTransformValue('scale', 'w', 5);
  tools.selectMesh(null);
  tools.setTransformValue('position', 'y', 4);
  tools.selectTransformNode(right.uniqueId);
  history(false, true);
  assert.equal(tools.redoTransform(), true);
  assert.equal(left.position.y, 8);
  assert.equal(tools.undoTransform(), true);
  tools.setTransformValue('scale', 'z', 3);
  history(true, false);
  assert.equal(tools.redoTransform(), false);
  assert.equal(left.position.y, 0);
  assert.equal(right.scaling.z, 3);
  assert.equal(tools.undoTransform(), true);
  assert.equal(right.scaling.z, 1);
  history(false, true);
});

test('重新载入同名模型和卸载时清空撤销、重做，不再修改原模型', t => {
  const { tools, scene, left, history } = fixture(t);
  tools.selectTransformNode(left.uniqueId);
  tools.setTransformValue('position', 'x', 9);
  tools.setTransformValue('scale', 'x', 2);
  assert.equal(tools.undoTransform(), true);
  history(true, true);
  const next = CreateBox('方块', {}, scene);
  tools.attach({ meshes: [next], transformNodes: [] }, '组合.glb');
  tools.selectTransformNode(next.uniqueId);
  history(false, false);
  assert.equal(tools.undoTransform(), false);
  assert.equal(tools.redoTransform(), false);
  assert.deepEqual([left.position.x, left.scaling.x, next.position.x, next.scaling.x], [9, 1, 0, 1]);
  tools.setTransformValue('position', 'x', 1);
  tools.clear();
  history(false, false);
  assert.equal(tools.undoTransform(), false);
});

test('未拖动时动画不产生历史记录，撤销位置变化也不回退独立的动画朝向', t => {
  const { left } = fixture(t);
  const history = createTransformHistory();
  history.begin(left);
  left.position.y = 5;
  history.commit();
  history.step(false);
  history.begin(left);
  left.rotation.y = .5;
  assert.equal(history.commit(false), false);
  assert.deepEqual(history.state(), { canUndo: false, canRedo: true });
  history.step(true);
  assert.equal(left.position.y, 5);
  assert.equal(left.rotation.y, .5);
});

test('精确记录零和极小缩放值，超过 100 步时只淘汰最旧的操作', t => {
  const { tools, left, history } = fixture(t);
  tools.selectTransformNode(left.uniqueId);
  tools.setTransformValue('scale', 'x', 0);
  tools.setTransformValue('scale', 'x', 1e-10);
  assert.equal(tools.undoTransform(), true);
  assert.equal(left.scaling.x, 0);
  assert.equal(tools.redoTransform(), true);
  assert.equal(left.scaling.x, 1e-10);
  for (let i = 1; i <= 101; i++) tools.setTransformValue('position', 'x', i);
  for (let i = 0; i < 100; i++) assert.equal(tools.undoTransform(), true);
  assert.equal(left.position.x, 1);
  history(false, true);
  for (let i = 0; i < 100; i++) assert.equal(tools.redoTransform(), true);
  assert.equal(left.position.x, 101);
  history(true, false);
});
