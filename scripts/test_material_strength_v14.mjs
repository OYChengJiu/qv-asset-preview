import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';
import { createMaterialEditor } from '../src/material-editor.js';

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
