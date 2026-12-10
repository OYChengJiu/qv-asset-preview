import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { createMaterialEditor } from '../src/features/material/material-editor.js';
import { describe } from '../src/shared/texture-inspection.js';

// 建立自发光测试使用的场景与材质。
function setup(t) {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const editor = createMaterialEditor(() => {});
  t.after(() => { editor.clear(); engine.dispose(); });
  const mat = new PBRMaterial('Face', scene);
  return { scene, editor, mat, id: mat.uniqueId };
}

test('a new emissive slot stays dark until tinted, independently of base color and other materials', async t => {
  const { scene, editor, mat, id } = setup(t);
  const other = new PBRMaterial('Hair', scene);
  editor.register(mat, false);
  editor.register(other, false);
  assert.equal(editor.emissiveColor(id), '#000000');
  assert.deepEqual(editor.list()[0].slots.emissive, { name: '', originalName: '', overridden: false });
  assert.throws(() => editor.setStrength(id, 'emissive', .5));
  assert.throws(() => editor.setEmissiveColor(id, '#fa0'));
  assert.throws(() => editor.setEmissiveColor(id, '#ffffffff'));
  editor.setEmissiveColor(id, '#804020');
  assert.ok(Math.abs(mat.emissiveColor.r - .21586) < 1e-5);
  editor.setBaseColor(id, '#112233');
  await editor.setMap(id, 'emissive', null);
  await editor.setRouting(id, { metallic: '', roughness: '', ao: '', smoothness: false });
  assert.equal(editor.baseColor(id), '#112233');
  assert.equal(editor.emissiveColor(id), '#804020');
  assert.equal(editor.emissiveColor(other.uniqueId), '#000000');
  assert.deepEqual(describe(mat, 'emissive').rgb, mat.emissiveColor.asArray());
  editor.clear();
  assert.deepEqual(mat.emissiveColor.asArray(), [0, 0, 0]);
  assert.throws(() => editor.setEmissiveColor(id, '#aabbcc'));
});

test('original emissive texture, factor, intensity and UVs survive editing and cleanup', async t => {
  const { scene, editor, mat, id } = setup(t);
  const source = mat.emissiveTexture = new Texture(null, scene);
  source.name = 'Light.png';
  source.level = .5;
  source.uScale = .65;
  mat.emissiveIntensity = 3;
  const original = mat.emissiveColor = new Color3(.2, .4, .6);
  const base = mat.albedoColor = new Color3(.7, .1, .2);
  editor.register(mat, false);
  assert.equal(mat.emissiveColor, original);
  assert.deepEqual(editor.list()[0].slots.emissive,
    { name: 'Light.png', originalName: 'Light.png', overridden: false });
  const descriptor = describe(mat, 'emissive');
  assert.equal(descriptor.texture, source);
  assert.deepEqual(descriptor.rgb, original.asArray().map(v => v * 1.5));
  editor.setEmissiveColor(id, '#123456');
  await editor.setMap(id, 'emissive', null);
  assert.equal(editor.emissiveColor(id), '#123456');
  assert.equal(mat.emissiveIntensity, 3);
  assert.equal(mat.albedoColor, base);
  editor.clear();
  assert.equal(mat.emissiveColor, original);
  assert.equal(mat.emissiveTexture, source);
  assert.equal(mat.emissiveIntensity, 3);
  assert.equal(source.level, .5);
  assert.equal(source.uScale, .65);
});
