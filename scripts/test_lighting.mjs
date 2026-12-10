import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { CubeTexture } from '@babylonjs/core/Materials/Textures/cubeTexture.js';
import { ImageProcessingConfiguration } from '@babylonjs/core/Materials/imageProcessingConfiguration.js';
import { createSceneLighting } from '../src/features/model/scene-lighting.js';
import { defaultLighting } from '../src/features/model/lighting-defaults.js';

// 创建无图形界面的灯光测试场景。
function setup(t) {
  const engine = new NullEngine();
  t.after(() => engine.dispose());
  const scene = new Scene(engine);
  const studio = new CubeTexture('', scene);
  const viewer = createSceneLighting(scene, studio);
  const [direct, ambient] = scene.lights;
  return { scene, studio, viewer, direct, ambient, image: scene.imageProcessingConfiguration };
}

test('HDR environment, hemisphere and direct sources are independently adjustable', t => {
  const { scene, studio, viewer, direct, ambient } = setup(t);
  assert.deepEqual(viewer.getLighting(), defaultLighting);
  assert.equal(scene.environmentTexture, studio);
  const snapshot = viewer.getLighting();
  snapshot.ambientColor = '#010101';
  assert.deepEqual(viewer.getLighting(), defaultLighting);
  viewer.setLighting({ environment: 'none', ambientIntensity: 0, directColor: '#FF0000' });
  assert.equal(scene.environmentTexture, null);
  assert.equal(ambient.intensity, 0);
  assert.equal(direct.intensity, defaultLighting.directIntensity);
  assert.ok(Math.abs(direct.diffuse.r - 1) < 1e-8);
  assert.equal(direct.diffuse.g + direct.diffuse.b, 0);
  assert.deepEqual(direct.specular.asArray(), direct.diffuse.asArray());
  viewer.setLighting({ directIntensity: 0, ambientColor: '#008000', ambientIntensity: 2 });
  assert.equal(direct.intensity, 0);
  assert.equal(ambient.intensity, 2);
  assert.ok(Math.abs(ambient.diffuse.g - .21586) < .0001);
  assert.equal(ambient.groundColor.r + ambient.groundColor.b, 0);
  assert.ok(ambient.groundColor.g > 0 && ambient.groundColor.g < ambient.diffuse.g);
  viewer.setLighting({ environment: 'studio' });
  assert.equal(scene.environmentTexture, studio);
  assert.equal(direct.intensity, 0);
  assert.equal(ambient.intensity, 2);
});

test('linear keeps exposure, ACES selects the Babylon ACES shader, presets preserve direction and processing', t => {
  const { viewer, image } = setup(t);
  assert.equal(image.toneMappingType, ImageProcessingConfiguration.TONEMAPPING_ACES);
  assert.equal(image.toneMappingEnabled, true);
  const keep = { exposure: .35, toneMapping: 'linear', horizontal: 190, vertical: 270 };
  viewer.setLighting({ ...keep, environment: 'none', directIntensity: 0 });
  assert.equal(image.toneMappingEnabled, false);
  assert.equal(image.exposure, .35);
  for (const mode of ['warm', 'cool', 'studio']) {
    viewer.setEnvironment(mode);
    const snapshot = viewer.getLighting();
    for (const [key, value] of Object.entries(keep)) assert.equal(snapshot[key], value);
    assert.equal(snapshot.environment, 'studio');
    assert.ok(snapshot.directIntensity > 0);
  }
  viewer.setLighting({ toneMapping: 'aces', exposure: 0 });
  assert.equal(image.toneMappingEnabled, true);
  assert.equal(image.exposure, 0);
  viewer.setLighting({ exposure: NaN, ambientIntensity: -1, directIntensity: Infinity, directColor: 'red' });
  assert.equal(image.exposure, 0);
  assert.equal(viewer.getLighting().ambientIntensity, 0);
  assert.equal(viewer.getLighting().directColor, defaultLighting.directColor);
});

test('horizontal and vertical angles each complete a full turn in world space', t => {
  const { viewer, direct } = setup(t);
  for (const [horizontal, vertical, direction] of [
    [0, 0, [-1, 0, 0]], [90, 0, [0, 0, -1]], [180, 0, [1, 0, 0]], [270, 0, [0, 0, 1]],
    [20, 90, [0, -1, 0]], [0, 180, [1, 0, 0]], [320, 270, [0, 1, 0]], [360, 360, [-1, 0, 0]],
  ]) {
    viewer.setLighting({ horizontal, vertical });
    assert.ok(Math.abs(direct.direction.length() - 1) < 1e-8);
    direct.direction.asArray().forEach((value, i) => assert.ok(Math.abs(value - direction[i]) < 1e-8));
    assert.equal(viewer.getLighting().horizontal, horizontal);
    assert.equal(viewer.getLighting().vertical, vertical);
  }
});
