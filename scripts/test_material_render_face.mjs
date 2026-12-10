import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { createMaterialEditor } from '../src/features/material/material-editor.js';

// 提取材质的面剔除和背面光照状态。
function faceState(mat) {
  return [mat.backFaceCulling, mat.cullBackFaces, mat.twoSidedLighting];
}

test('render face follows imported culling and survives other edits on the same material', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const editor = createMaterialEditor(() => {});
  const front = new PBRMaterial('opaque', scene);
  const back = new PBRMaterial('inside', scene);
  const both = new PBRMaterial('glass', scene);
  back.cullBackFaces = false;
  both.backFaceCulling = false;
  both.twoSidedLighting = true;
  both.alpha = .45;
  both.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
  both.separateCullingPass = true;
  const materials = [front, back, both];
  const authored = materials.map(faceState);
  try {
    for (const mat of materials) editor.register(mat, false);
    assert.deepEqual(editor.list().map(({ id }) => editor.renderFace(id)), ['front', 'back', 'both']);
    assert.deepEqual(materials.map(faceState), authored);

    const id = String(front.uniqueId);
    editor.setRenderFace(id, 'back');
    editor.setBaseColor(id, '#4080ff');
    editor.setStrength(id, 'roughness', .4);
    await editor.setRouting(id, { metallic: 'r', roughness: 'a', ao: 'g', smoothness: true });
    await editor.setMap(id, 'normal', null);
    assert.equal(editor.renderFace(id), 'back');
    assert.deepEqual(faceState(front), [true, false, false]);
    assert.deepEqual(faceState(both), authored[2]);

    editor.setRenderFace(id, 'both');
    assert.deepEqual(faceState(front), [false, true, true]);
    assert.throws(() => editor.setRenderFace(id, 'sideways'), /正面/);
    assert.equal(editor.renderFace(id), 'both');
    editor.setRenderFace(back.uniqueId, 'front');
    editor.setRenderFace(both.uniqueId, 'front');
    assert.deepEqual(faceState(both), [true, true, false]);
    assert.equal(both.alpha, .45);
    assert.equal(both.transparencyMode, PBRMaterial.PBRMATERIAL_ALPHABLEND);
    assert.equal(both.separateCullingPass, true);

    editor.clear();
    assert.deepEqual(materials.map(faceState), authored);
    assert.throws(() => editor.setRenderFace(id, 'front'), /材质已切换/);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});
