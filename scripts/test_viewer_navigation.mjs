import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { nearClipForBounds } from '../src/features/model/viewer-navigation.js';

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
