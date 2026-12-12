import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder.js';
import { createTransformGizmo } from '../src/features/model/transform-gizmo.js';

function fixture(t) {
  const engine = new NullEngine(), scene = new Scene(engine);
  const tools = createTransformGizmo(scene);
  const asset = { meshes: [], transformNodes: [] };
  const skinOwners = new WeakMap();
  function make(name, parent, mesh = false, id) {
    const node = mesh ? CreateBox(name, {}, scene) : new TransformNode(name, scene);
    if (parent) node.parent = parent;
    if (id != null) node._internalMetadata = { gltf: { pointers: ['/nodes/' + id] } };
    (mesh ? asset.meshes : asset.transformNodes).push(node);
    return node;
  }
  const wrapper = make('__root__');
  t.after(() => { tools.dispose(); scene.dispose(); engine.dispose(); });
  return { tools, wrapper, make, skinOwners, attach: () => tools.attach(asset, '示例.fbx', 1, skinOwners) };
}

test('空父级仅显示蓝色后代，换点击目标需重新确认，同名对象用 ID 区分', t => {
  const { tools, wrapper, make, attach } = fixture(t);
  const group = make('空物体', wrapper);
  const first = make('方块', group, true), second = make('方块', group, true);
  attach();
  assert.equal(tools.selected, null);
  const tree = tools.getTransformHierarchy();
  assert.equal(tree.length, 4);
  assert.deepEqual(tree.map(item => item.parentId), [null, tools.root.uniqueId, group.uniqueId, group.uniqueId]);
  assert.deepEqual(tree.map(item => item.hasMesh), [false, false, true, true]);
  tools.selectMesh(first);
  assert.equal(tools.selected, group);
  assert.deepEqual(tools.selectionParts, { own: [], descendants: [first, second] });
  tools.selectMesh(second);
  assert.equal(tools.selected, group);
  tools.selectMesh(second);
  assert.equal(tools.getTransformState().id, second.uniqueId);
  assert.deepEqual(tools.selectionParts, { own: [second], descendants: [] });
  tools.selectMesh(second);
  assert.equal(tools.selected, second);
  tools.selectMesh(null);
  assert.equal(tools.getTransformState(), null);
  tools.selectMesh(second);
  assert.equal(tools.selected, group);
  tools.selectTransformNode(first.uniqueId);
  assert.equal(tools.selected, first);
  tools.selectMesh(second);
  assert.equal(tools.selected, group);
  tools.clear();
  assert.deepEqual(tools.getTransformHierarchy(), []);
  assert.deepEqual(tools.selectionParts, { own: [], descendants: [] });
});

test('带网格的父级橙色、其余后代蓝色，孙节点先选直接父级，变换沿用原有父子关系', t => {
  const { tools, wrapper, make, attach } = fixture(t);
  const top = make('父级', wrapper, true, 0);
  const middle = make('子级', top, true, 1);
  const bottom = make('孙级', middle, true, 2);
  attach();
  tools.selectMesh(middle);
  assert.deepEqual(tools.selectionParts, { own: [top], descendants: [middle, bottom] });
  tools.selectMesh(bottom);
  assert.equal(tools.selected, middle);
  assert.deepEqual(tools.selectionParts, { own: [middle], descendants: [bottom] });
  tools.setTransformValue('position', 'x', .05);
  bottom.computeWorldMatrix(true);
  assert.ok(Math.abs(bottom.getAbsolutePosition().x - .05) < 1e-6);
  assert.equal(bottom.position.x, 0);
  tools.selectMesh(bottom);
  assert.equal(tools.selected, bottom);
  tools.selectMesh(top);
  assert.equal(tools.selected, top);
  tools.selectTransformRoot();
  assert.deepEqual(tools.selectionParts, { own: [], descendants: [top, middle, bottom] });
});

test('忽略 FBX 辅助根节点，多材质绘制块视作同一子物体', t => {
  const { tools, wrapper, make, attach } = fixture(t);
  const importer = make('RootNode', wrapper, false, 0);
  const group = make('工具箱', importer, false, 1);
  const pivot = make('盖子_$AssimpFbx$_RotationPivot', group, false, 2);
  const owner = make('盖子', pivot, false, 3);
  const a = make('盖子_primitive0', owner, true), b = make('盖子_primitive1', owner, true);
  attach();
  assert.deepEqual(tools.getTransformHierarchy().map(row => row.name), ['示例.fbx', '工具箱', '盖子']);
  tools.selectMesh(a);
  assert.equal(tools.selected, group);
  tools.selectMesh(b);
  assert.equal(tools.selected, owner);
  assert.deepEqual(tools.selectionParts, { own: [a, b], descendants: [] });
  assert.equal(owner.parent, pivot);
});

test('将分离的蒙皮网格映射回源节点，树中没有重复选项', t => {
  const { tools, wrapper, make, attach, skinOwners } = fixture(t);
  const group = make('角色', wrapper, false, 0);
  const skin = make('外套', group, false, 1);
  const mesh = make('渲染网格', wrapper, true);
  skinOwners.set(mesh, skin);
  attach();
  const tree = tools.getTransformHierarchy();
  assert.equal(tree.length, 3);
  assert.equal(tree[2].hasMesh, true);
  tools.selectMesh(mesh);
  assert.equal(tools.selected, group);
  assert.deepEqual(tools.selectionParts.descendants, [mesh]);
  tools.selectMesh(mesh);
  assert.equal(tools.getTransformState().name, '外套');
  assert.equal(tools.getTransformState().id, skin.uniqueId);
  assert.deepEqual(tools.selectionParts.own, [mesh]);
});
