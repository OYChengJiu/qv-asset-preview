import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { PositionGizmo } from '@babylonjs/core/Gizmos/positionGizmo.js';
import { RotationGizmo } from '@babylonjs/core/Gizmos/rotationGizmo.js';
import { ScaleGizmo } from '@babylonjs/core/Gizmos/scaleGizmo.js';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { UtilityLayerRenderer } from '@babylonjs/core/Rendering/utilityLayerRenderer.js';
import { Scene } from '@babylonjs/core/scene.js';
import { fbxNormals } from '../public/engine/import-normals.mjs';
import { createTransformSnap } from '../src/features/model/transform-snap.js';

const axes = { x: Vector3.Right(), y: Vector3.Up(), z: Vector3.Forward() };
const radians = Math.PI / 180;
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-5, actual + ' != ' + expected);

// 仅模拟浏览器事件，手柄、矩阵和各轴的拖动观察器均使用当前安装的 Babylon。
function fixture(t, mode = 'move') {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const layer = new UtilityLayerRenderer(scene);
  const Gizmo = { move: PositionGizmo, rotate: RotationGizmo, scale: ScaleGizmo }[mode];
  const handle = new Gizmo(layer);
  const node = new TransformNode('模型', mode === 'rotate' ? layer.utilityLayerScene : scene);
  node.rotationQuaternion = Quaternion.Identity();
  node.computeWorldMatrix(true);
  const host = new EventTarget();
  host.document = new EventTarget();
  const snap = createTransformSnap(host);
  snap.bind(mode, handle);
  handle.attachedNode = node;
  const key = down => host.dispatchEvent(Object.assign(new Event(down ? 'keydown' : 'keyup'), { key: 'Control' }));
  function start(axis, ctrlKey, dragPlanePoint = Vector3.Right()) {
    const drag = handle[axis + 'Gizmo'].dragBehavior;
    drag.dragging = true;
    drag.onDragStartObservable.notifyObservers({ dragPlanePoint, pointerInfo: { event: { ctrlKey } } });
    return (distance, direction = axes[axis]) => {
      drag.onDragObservable.notifyObservers(mode === 'rotate' ? { dragPlanePoint: distance }
        : { dragDistance: distance, delta: direction.scale(distance) });
      node.computeWorldMatrix(true);
    };
  }
  t.after(() => {
    handle.releaseDrag();
    snap.dispose();
    handle.dispose();
    layer.dispose();
    scene.dispose();
    engine.dispose();
  });
  return { host, key, snap, handle, node, start, scene };
}

test('拖动中按下、重复按下、松开 Ctrl，可回拖，未满一步的距离不带入下一段', t => {
  const { handle, key, node, start } = fixture(t);
  let drag = start('x', false);
  drag(.003);
  key(true);
  drag(.006);
  close(node.position.x, .003);
  key(true);
  drag(.004);
  close(node.position.x, .013);
  drag(-.01);
  close(node.position.x, .003);
  drag(-.029);
  close(node.position.x, -.017);
  key(false);
  drag(.003);
  key(true);
  drag(-.009);
  close(node.position.x, -.014);
  handle.releaseDrag();
  drag = start('x', true);
  drag(-.002);
  close(node.position.x, -.014);
});

test('父级旋转并非等比缩放时，沿各轴前进一厘米的世界距离', t => {
  const { node, start, handle, scene } = fixture(t);
  const parent = new TransformNode('父节点', scene);
  parent.scaling.set(2, 3, 4);
  parent.rotation.y = Math.PI / 3;
  node.parent = parent;
  node.computeWorldMatrix(true);
  for (const [name, axis] of Object.entries(axes)) {
    const point = node.getAbsolutePosition().clone();
    start(name, true)(.014, node.getDirection(axis).normalize());
    close(Vector3.Distance(point, node.getAbsolutePosition()), .01);
    close(node.position[name], .01 / parent.scaling[name]);
    handle.releaseDrag();
  }
});

test('模型优先采用声明单位，未统一换算的格式按约定设置步长', t => {
  const { snap, handle, node, start } = fixture(t);
  for (const [format, step, unit] of [
    ['glb', .01], ['gltf', .01], ['stp', .01], ['step', .01], ['3mf', .01], ['amf', .01],
    ['FBX', 1], ['fbx', 1, -3], ['fbx', .01, 100], ['fbx', 10, .1], ['obj', .01], ['3ds', .01],
    ['stl', 10], ['3dm', 10], ['3dm', 1 / 2.54, 2.54],
  ]) {
    snap.setModel('sample.' + format, unit);
    node.position.setAll(0);
    node.computeWorldMatrix(true);
    start('y', true)(step * 2.7);
    close(node.position.y, step * 2);
    handle.releaseDrag();
  }
});

test('FBX 无形态键也能读取实际 UnitScaleFactor，不误用原始导出单位', async () => {
  const source = new TextEncoder().encode('GlobalSettings: {\n Properties70: {\n' +
    '  P: "OriginalUnitScaleFactor", "double", "Number", "",1\n' +
    '  P: "UnitScaleFactor", "double", "Number", "",100\n }\n}\nObjects: {\n}\n');
  let unit;
  await fbxNormals(source, new Set(), assert.fail, value => { unit = value; });
  assert.equal(unit, 100);
});

test('各旋转环按 5° 步进，Ctrl 切换从当前姿态继续，反转及多步不受旧角度影响', t => {
  const { node, handle, start, key } = fixture(t, 'rotate');
  for (const [name, axis] of Object.entries(axes)) {
    const point = degrees => {
      const c = Math.cos(degrees * radians), s = Math.sin(degrees * radians);
      return { x: new Vector3(0, c, s), y: new Vector3(s, 0, c), z: new Vector3(c, s, 0) }[name];
    };
    node.rotationQuaternion.copyFrom(Quaternion.Identity());
    node.computeWorldMatrix(true);
    const drag = start(name, false, point(0));
    function check(input, expected) {
      drag(point(input));
      const desired = Quaternion.RotationAxis(axis, expected * radians);
      close(Math.abs(Quaternion.Dot(node.rotationQuaternion, desired)), 1);
    }
    check(3, 3);
    key(true);
    check(7, 3);
    check(8, 8);
    check(17, 13);
    check(-9, -7);
    key(false);
    check(-6, -4);
    key(true);
    check(-2, -4);
    handle.releaseDrag();
  }
});

test('失焦和切换标签页会结束拖动，释放监听后 Ctrl 不再影响手柄', t => {
  const { host, snap, key, node, start, handle } = fixture(t);
  start('z', true)(.007);
  host.dispatchEvent(new Event('blur'));
  assert.equal(handle.isDragging, false);
  start('z')(.004);
  close(node.position.z, .004);
  key(true);
  host.document.hidden = true;
  host.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(handle.isDragging, false);
  snap.dispose();
  key(true);
  start('z', true)(.002);
  close(node.position.z, .006);
});

test('缩放保留 Babylon 的连续拖动', t => {
  const { node, handle, start } = fixture(t, 'scale');
  start('x', false)(.003);
  const expected = node.scaling.x;
  assert.notEqual(expected, 1);
  handle.releaseDrag();
  node.scaling.setAll(1);
  node.computeWorldMatrix(true);
  start('x', true)(.003);
  close(node.scaling.x, expected);
});
