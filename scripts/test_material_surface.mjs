import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';
import { createMaterialEditor } from '../src/features/material/material-editor.js';

// 准备材质表面属性测试所用的场景。
function setup(t) {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const editor = createMaterialEditor(() => {});
  t.after(() => {
    editor.clear();
    scene.dispose();
    engine.dispose();
  });
  return { scene, editor };
}

test('imported alpha modes, cutoff zero and shared textures survive independent edits', async t => {
  const { scene, editor } = setup(t);
  const shared = new Texture(null, scene);
  shared.hasAlpha = true;
  const opaque = new PBRMaterial('opaque', scene);
  const mask = new PBRMaterial('mask', scene);
  const blend = new PBRMaterial('blend', scene);
  opaque.transparencyMode = PBRMaterial.PBRMATERIAL_OPAQUE;
  mask.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
  mask.alphaCutOff = 0;
  blend.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
  mask.alpha = blend.alpha = .6;
  opaque.albedoTexture = mask.albedoTexture = blend.albedoTexture = shared;
  const id = opaque.uniqueId;
  editor.register(opaque, false, null, { alpha: .32, cutoff: .25 });
  editor.register(mask, false);
  editor.register(blend, false);
  assert.equal(editor.baseAlpha(id), .32);
  assert.equal(opaque.alpha, 1);
  assert.deepEqual(editor.surface(mask.uniqueId), {
    surfaceType: 'opaque', blendingMode: 'alpha', alphaClipping: true, alphaCutoff: 0,
  });
  assert.equal(editor.surface(blend.uniqueId).surfaceType, 'transparent');
  assert.equal(editor.baseAlpha(blend.uniqueId), .6);
  const snapshot = editor.surface(id);
  snapshot.alphaClipping = true;
  assert.equal(editor.surface(id).alphaClipping, false);
  editor.setBaseColor(id, '#a87636');
  editor.setRenderFace(id, 'back');
  editor.setBaseAlpha(id, .44);
  assert.equal(opaque.alpha, 1);
  editor.setSurface(id, { alphaClipping: true });
  assert.equal(opaque.alpha, .44);
  assert.equal(opaque.alphaCutOff, .25);
  assert.equal(opaque.transparencyMode, PBRMaterial.PBRMATERIAL_ALPHATEST);
  editor.setSurface(id, { surfaceType: 'transparent' });
  assert.equal(opaque.transparencyMode, PBRMaterial.PBRMATERIAL_ALPHATESTANDBLEND);
  await editor.setMap(id, 'baseColor', null);
  assert.equal(editor.renderFace(id), 'back');
  assert.equal(editor.baseColor(id).toLowerCase(), '#a87636');
  assert.equal(opaque.alpha, .44);
  assert.equal(shared.hasAlpha, true);
  assert.equal(mask.alphaCutOff, 0);
  assert.equal(mask.alpha, .6);
  assert.equal(blend.alpha, .6);
  editor.clear();
  assert.equal(opaque.alpha, 1);
  assert.equal(opaque.transparencyMode, PBRMaterial.PBRMATERIAL_OPAQUE);
  assert.equal(opaque.alphaMode, Constants.ALPHA_COMBINE);
  assert.equal(opaque.albedoTexture, shared);
  assert.equal(shared.hasAlpha, true);
});

test('all blend modes preserve alpha and invalid patches leave the material intact', t => {
  const { scene, editor } = setup(t);
  const mat = new PBRMaterial('surface', scene);
  const id = mat.uniqueId;
  const cutoff = mat.alphaCutOff;
  editor.register(mat, false);
  editor.setBaseAlpha(id, 0);
  editor.setSurface(id, { surfaceType: 'transparent', alphaCutoff: 1 });
  for (const [blendingMode, mode] of Object.entries({
    alpha: Constants.ALPHA_LAYER_ACCUMULATE,
    premultiply: Constants.ALPHA_PREMULTIPLIED_PORTERDUFF,
    additive: Constants.ALPHA_ADD,
    multiply: Constants.ALPHA_MULTIPLY,
  })) {
    editor.setSurface(id, { blendingMode });
    assert.equal(mat.alphaMode, mode);
    assert.equal(mat.alpha, 0);
    assert.equal(mat.alphaCutOff, 1);
    assert.equal(mat.needAlphaBlending(), true);
  }
  const before = editor.surface(id);
  for (const patch of [null, { type: 'opaque' }, { surfaceType: 'other' }, { blendingMode: 'darken' },
    { alphaClipping: 1 }, { alphaCutoff: NaN }, { alphaCutoff: -1, alphaClipping: true }]) {
    assert.throws(() => editor.setSurface(id, patch));
  }
  for (const value of [-.1, Infinity, NaN, 1.01, '0']) assert.throws(() => editor.setBaseAlpha(id, value));
  assert.deepEqual(editor.surface(id), before);
  assert.equal(mat.alpha, 0);
  editor.clear();
  assert.equal(mat.transparencyMode, null);
  assert.equal(mat.alphaCutOff, cutoff);
  assert.equal(mat.alpha, 1);
});
