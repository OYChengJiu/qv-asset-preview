import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { fitRadius, nearClipForBounds } from '../src/features/model/viewer-navigation.js';

test('近裁面随模型前方的空隙调整，贴近或穿入模型时恢复最小值', () => {
  const bounds = { mid: Vector3.Zero(), size: new Vector3(.408, .218, .015) };
  const forward = new Vector3(0, 0, -1);
  const floor = .00007;
  const near = nearClipForBounds(bounds, new Vector3(0, 0, .54), forward, floor);
  assert.ok(near > .2 && near < .5325);
  assert.ok(nearClipForBounds(bounds, new Vector3(0, 0, 1.08), forward, floor) > near);
  assert.equal(nearClipForBounds(bounds, Vector3.Zero(), forward, floor), floor);
  assert.equal(nearClipForBounds(bounds, new Vector3(0, 0, .54), forward.negate(), floor), floor);
  // 验证普通取景距离下，短至 0.01 毫米的前后间隔有足够的深度分辨率。
  const separation = near => near * 50 / (50 - near) * (1 / .54 - 1 / .54001) * (2 ** 24 - 1);
  assert.ok(separation(floor) < 1);
  assert.ok(separation(near) > 64);
});

test('分屏和窄窗口的取景距离容纳整个模型', () => {
  const size = new Vector3(2, 3, 1);
  const direction = new Vector3(0, 0, 1);
  const radius = aspect => fitRadius(size, direction, aspect, .62);
  assert.equal(radius(2), radius(1));
  assert.ok(radius(.5) > radius(1));
  for (const aspect of [.25, .5, 1, 2]) {
    const halfHeight = (radius(aspect) - size.z / 2) * Math.tan(.31);
    assert.ok(halfHeight >= size.y / 2);
    assert.ok(halfHeight * aspect >= size.x / 2);
  }
});
