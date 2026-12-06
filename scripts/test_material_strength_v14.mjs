import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { createMaterialEditor } from '../src/features/material/material-editor.js';

test('base color uses sRGB for the swatch and preserves independent material tints', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const editor = createMaterialEditor(() => {});
  const first = new PBRMaterial('first', scene);
  const second = new PBRMaterial('second', scene);
  const color = first.albedoColor = new Color3(.2, .3, .5);
  editor.register(first, false);
  editor.register(second, false);
  try {
    const initial = editor.baseColor(first.uniqueId);
    const other = editor.baseColor(second.uniqueId);
    editor.setBaseColor(first.uniqueId, '#804020');
    assert.equal(editor.baseColor(first.uniqueId).toLowerCase(), '#804020');
    assert.equal(editor.baseColor(second.uniqueId), other);
    assert.ok(Math.abs(first.albedoColor.r - .21586) < 1e-5);
    await editor.setRouting(first.uniqueId, { metallic: '', roughness: '', ao: '', smoothness: false });
    assert.equal(editor.baseColor(first.uniqueId).toLowerCase(), '#804020');
    assert.notEqual(editor.baseColor(first.uniqueId), initial);
    editor.clear();
    assert.equal(first.albedoColor, color);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('strength edits preserve shared normal textures and original material values', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  let mapUpdates = 0;
  const editor = createMaterialEditor(() => mapUpdates++);
  const first = new PBRMaterial('first', scene);
  const second = new PBRMaterial('second', scene);
  const normal = new Texture(null, scene);
  normal.level = .65;
  first.bumpTexture = second.bumpTexture = normal;
  first.metallic = .2;
  first.roughness = .55;
  first.ambientTextureStrength = .7;
  second.metallic = .4;
  second.roughness = .8;
  const packed = new Texture(null, scene);
  first.metallicTexture = packed;
  first.useAmbientOcclusionFromMetallicTextureRed = true;

  try {
    editor.register(first, false);
    editor.register(second, false);
    const initial = editor.list()[0].slots;
    assert.equal(initial.metallic.strength, .2);
    assert.equal(initial.roughness.strength, .55);
    assert.equal(initial.normal.strength, .65);
    assert.equal(initial.ao.strength, .7);
    assert.equal(initial.ao.canAdjustStrength, true);

    const id = first.uniqueId;
    for (const slot of ['metallic', 'roughness', 'normal', 'ao']) editor.setStrength(id, slot, 0);
    const adjusted = editor.list()[0].slots;
    for (const slot of ['metallic', 'roughness', 'normal', 'ao']) assert.equal(adjusted[slot].strength, 0);
    assert.equal(first.metallic, 0);
    assert.equal(first.roughness, 0);
    assert.equal(first.ambientTextureStrength, 0);
    assert.equal(normal.level, .65);
    assert.equal(second.metallic, .4);
    assert.equal(second.roughness, .8);
    assert.equal(editor.list()[1].slots.normal.strength, .65);
    editor.setStrength(id, 'normal', 2.375);
    assert.equal(editor.list()[0].slots.normal.strength, 2.375);
    editor.setStrength(id, 'normal', 10);
    assert.equal(editor.list()[0].slots.normal.strength, 10);
    assert.equal(normal.level, .65);
    assert.equal(mapUpdates, 0);
    assert.throws(() => editor.setStrength(id, 'metallic', -1));
    assert.throws(() => editor.setStrength(id, 'roughness', 2));
    assert.throws(() => editor.setStrength(id, 'ao', 2));
    assert.throws(() => editor.setStrength(id, 'normal', 10.01));
    assert.throws(() => editor.setStrength(id, 'normal', NaN));

    editor.clear();
    assert.equal(first.metallic, .2);
    assert.equal(first.roughness, .55);
    assert.equal(first.ambientTextureStrength, .7);
    assert.equal(first.bumpTexture, normal);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('specular materials keep their workflow until metalness is raised', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const mat = new PBRMaterial('specular', scene);
  mat.microSurface = .625;
  const editor = createMaterialEditor(() => {});
  try {
    editor.register(mat, false);
    const initial = editor.list()[0].slots;
    assert.equal(initial.roughness.strength, .375);
    assert.equal(initial.normal.canAdjustStrength, false);
    assert.equal(initial.ao.canAdjustStrength, false);
    editor.setStrength(mat.uniqueId, 'roughness', .25);
    assert.equal(mat.isMetallicWorkflow(), false);
    editor.setStrength(mat.uniqueId, 'metallic', .5);
    assert.equal(mat.isMetallicWorkflow(), true);
    assert.equal(mat.roughness, .25);
    editor.setStrength(mat.uniqueId, 'metallic', 0);
    assert.equal(mat.isMetallicWorkflow(), false);
    assert.equal(editor.list()[0].slots.roughness.strength, .25);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});
