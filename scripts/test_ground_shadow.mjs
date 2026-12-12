import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder.js';
import { Scene } from '@babylonjs/core/scene.js';
import { createGroundShadow, shadowFrame } from '../src/features/model/ground-shadow.js';
import { modeNumber } from '../src/features/model/inspection-channels.js';

test('斜光、顶光和低角度光下，接收面及阴影相机覆盖所有地上顶点的落点', () => {
  const floor = -3;
  for (const [dimensions, height] of [
    [[.001, .002, .003], .001], [[3000, 1000, 2000], 1200],
    [[1, 8, .2], 2], [[4, 0, 3], 0], [[0, 4, 2], 5],
  ]) {
    const mid = new Vector3(7, floor + height, -2), size = new Vector3(...dimensions);
    for (const light of [[0, -1, 0], [2, -3, -1], [-1, -.02, 1]]) {
      const direction = new Vector3(...light).normalize();
      const frame = shadowFrame({ mid, size }, floor, direction);
      assert.ok(frame && Object.values(frame).every(Number.isFinite));
      assert.ok(frame.width > 0 && frame.depth > 0 && frame.y <= floor);
      const camera = mid.subtract(direction.scale(frame.span));
      // 独立按光线与接收面相交求落点，穿过地面的部分从地面算起。
      for (const x of [-.5, .5]) for (const y of [-.5, .5]) for (const z of [-.5, .5]) {
        const corner = mid.add(new Vector3(x * size.x, y * size.y, z * size.z));
        corner.y = Math.max(corner.y, floor);
        const point = corner.add(direction.scale((frame.y - corner.y) / direction.y));
        assert.ok(Math.abs(point.x - frame.x) <= frame.width / 2);
        assert.ok(Math.abs(point.z - frame.z) <= frame.depth / 2);
        const depth = Vector3.Dot(point.subtract(camera), direction);
        assert.ok(depth > 0 && depth <= frame.far);
      }
    }
  }
});

test('模型升起后地面高度固定，投影沿光向平移，投影尺寸不变', () => {
  const direction = new Vector3(-3, -4, 0).normalize();
  const bounds = { mid: new Vector3(3, 1, 4), size: new Vector3(2, 2, 2) };
  const low = shadowFrame(bounds, 0, direction);
  bounds.mid.y += 4;
  const high = shadowFrame(bounds, 0, direction);
  assert.ok(Math.abs(high.x - low.x + 3) < 1e-8);
  for (const key of ['y', 'z', 'width', 'depth']) assert.equal(high[key], low[key]);
  assert.ok(high.far > low.far);
});

test('零尺寸、完全埋入地面、近水平光与地下光源均无投影', () => {
  const bounds = { mid: Vector3.Zero(), size: Vector3.One() };
  assert.equal(shadowFrame({ ...bounds, size: Vector3.Zero() }, 0, Vector3.Down()), null);
  assert.equal(shadowFrame(bounds, 1, Vector3.Down()), null);
  for (const direction of [Vector3.Up(), Vector3.Right(), new Vector3(1, -.001, 0).normalize()])
    assert.equal(shadowFrame(bounds, -1, direction), null);
});

function setup(t) {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const direct = new DirectionalLight('直射', Vector3.Down(), scene);
  const ambient = new HemisphericLight('天光', Vector3.Up(), scene);
  const inspection = { chosen: modeNumber.pbr, hover: null };
  const shadow = createGroundShadow(scene, direct, ambient, inspection);
  t.after(() => { shadow.dispose(); scene.dispose(); engine.dispose(); });
  const ground = scene.meshes.find(mesh => mesh.receiveShadows);
  const box = CreateBox('投射物', { size: 2 }, scene);
  const bounds = { mid: Vector3.Zero(), size: new Vector3(2, 2, 2) };
  shadow.attach([box], bounds);
  const map = direct.getShadowGenerator().getShadowMap();
  return { engine, scene, ground, box, direct, ambient, shadow, bounds, map, inspection };
}

test('接收面只受主灯影响且透明、不可拾取，替换模型后只投射新模型并重设地面', t => {
  const { scene, ground, box, direct, shadow, bounds, map } = setup(t);
  assert.equal(ground.isEnabled(), false);
  shadow.update(bounds, true, false);
  assert.equal(ground.isEnabled(), true);
  assert.equal(ground.isPickable, false);
  assert.equal(ground.material.needAlphaBlending(), true);
  assert.equal(ground.material.disableDepthWrite, true);
  assert.deepEqual(ground.lightSources.map(light => light.uniqueId), [direct.uniqueId]);
  assert.deepEqual(map.renderList.map(mesh => mesh.uniqueId), [box.uniqueId]);
  const y = ground.position.y;
  const next = CreateBox('新模型', { size: 2 }, scene);
  next.position.y = bounds.mid.y = 5;
  shadow.attach([next], bounds);
  shadow.update(bounds, true, false);
  assert.deepEqual(map.renderList.map(mesh => mesh.uniqueId), [next.uniqueId]);
  assert.ok(Math.abs(ground.position.y - y - 5) < 1e-8);
  shadow.attach([], bounds);
  shadow.update(bounds, true, false);
  assert.equal(ground.isEnabled(), false);
  assert.equal(map.renderList.length, 0);
});

test('贴地阴影使用高斯渐变，分散的小物体使用较小的模糊半径', t => {
  const { shadow, box, bounds, direct, map, ground } = setup(t);
  const generator = direct.getShadowGenerator();
  shadow.update(bounds, true, false);
  assert.equal(generator.useBlurExponentialShadowMap, true);
  assert.equal(generator.useKernelBlur, true);
  assert.ok(generator.depthScale > 0 && generator.depthScale < 1);
  const single = generator.blurKernel;
  const margin = (direct.shadowFrustumSize - bounds.size.length()) / 2;
  const radius = (single - 1) / 2 * generator.blurScale / map.getSize().width * direct.shadowFrustumSize;
  assert.ok(margin > radius);
  assert.ok(ground.scaling.x > bounds.size.x + 2 * radius);
  const row = { mid: Vector3.Zero(), size: new Vector3(20, 2, 2) };
  shadow.attach([box], row);
  assert.ok(generator.blurKernel > 1 && generator.blurKernel < single);
  const small = generator.blurKernel;
  box.scaling.x = 10;
  box.computeWorldMatrix(true);
  shadow.attach([box], row);
  assert.ok(generator.blurKernel < single);
  assert.ok(generator.blurKernel >= small);
});

test('物体移入地面以下后不残留软阴影，回到地面后重新投影', t => {
  const { shadow, box, bounds, map } = setup(t);
  shadow.update(bounds, true, false);
  const cast = () => map.getCustomRenderList(0, map.renderList, map.renderList.length);
  assert.deepEqual(cast(), [box]);
  box.position.y = -4;
  box.computeWorldMatrix(true);
  assert.deepEqual(cast(), []);
  box.position.y = 0;
  box.computeWorldMatrix(true);
  assert.deepEqual(cast(), [box]);
});

test('检查通道与关灯隐藏接收面，混合通道和线框分次绘制分别传入正确的左右模式', t => {
  const { engine, scene, ground, direct, shadow, bounds, inspection } = setup(t);
  shadow.update(bounds, false, false);
  assert.equal(ground.isEnabled(), false);
  direct.intensity = 0;
  shadow.update(bounds, true, false);
  assert.equal(ground.isEnabled(), false);
  direct.intensity = 1;
  shadow.update(bounds, true, false);
  assert.equal(ground.isEnabled(), true);
  const plugin = ground.material.pluginManager.getPlugin('PrismInspectionFloor');
  inspection.hover = modeNumber.normal;
  const effect = { setFloat4: t.mock.fn() };
  plugin.hardBindForSubMesh(null, scene, engine, { effect });
  assert.deepEqual(effect.setFloat4.mock.calls[0].arguments.slice(0, 3),
    ['prismFloor', modeNumber.pbr, modeNumber.normal]);
  inspection.passMode = modeNumber.wireframe;
  plugin.hardBindForSubMesh(null, scene, engine, { effect });
  assert.deepEqual(effect.setFloat4.mock.calls[1].arguments.slice(0, 3),
    ['prismFloor', modeNumber.wireframe, modeNumber.wireframe]);
});

test('静态阴影复用深度图，移动、灯光转向和播放动画时刷新，亮度调整只更新透明度', t => {
  const { ground, box, direct, ambient, shadow, bounds, map } = setup(t);
  assert.equal(map.refreshRate, 0);
  const reset = t.mock.method(map, 'resetRefreshCounter');
  const update = (playing = false) => shadow.update(bounds, true, playing);
  update();
  const alpha = ground.material.alpha, y = ground.position.y;
  update();
  ambient.intensity += 1;
  update();
  assert.ok(ground.material.alpha > 0 && ground.material.alpha < alpha);
  assert.equal(reset.mock.callCount(), 1);
  box.position.y = bounds.mid.y = 2;
  shadow.invalidate();
  update();
  assert.equal(ground.position.y, y);
  assert.equal(reset.mock.callCount(), 2);
  direct.direction.set(1, -1, 0).normalize();
  update();
  assert.ok(ground.position.x > 0);
  assert.equal(reset.mock.callCount(), 3);
  update(true);
  update(true);
  update();
  assert.equal(reset.mock.callCount(), 5);
});
