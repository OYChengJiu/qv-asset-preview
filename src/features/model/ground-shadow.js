import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder.js';
import { InspectionFloor } from './inspection-channels.js';

const mapSize = 256;
const blurScale = 2;
const maxKernel = 41;

// 小物体之间的空隙不应放大模糊半径。载入时按物体占场景的比例选一次核大小。
function kernelForMeshes(meshes, size) {
  let largest = 0;
  for (const mesh of meshes) {
    const box = mesh.getBoundingInfo().boundingBox;
    largest = Math.max(largest, box.extendSizeWorld.length() * 2);
  }
  // 一排挂件也可能合并成单个网格，避免用整排的长度决定模糊半径。
  const [a, b] = size.asArray().sort((x, y) => x - y);
  const ratio = Math.min(largest, Math.hypot(a, b)) / (size.length() || 1);
  return Math.min(maxKernel, Math.max(9, 4 * Math.round(12 * ratio) + 1));
}

// 包围盒只决定接收面和灯光相机的范围，阴影的形状由实际网格的深度决定。
export function shadowFrame({ mid, size }, floor, direction, kernel = maxKernel) {
  const span = size.length();
  const drop = -direction.y;
  if (drop < .01 || !span || mid.y + size.y / 2 < floor) return null;
  const bottom = Math.max(0, mid.y - size.y / 2 - floor) / drop;
  const top = (mid.y + size.y / 2 - floor) / drop;
  const distance = (bottom + top) / 2;
  // 两侧各留半个高斯核，斜射时按光线方向延展地面，防止渐变边缘被截断。
  const frustum = span / (1 - (kernel + 1) * blurScale / mapSize);
  const padding = frustum - span;
  return {
    x: mid.x + direction.x * distance,
    y: floor - span * .0003,
    z: mid.z + direction.z * distance,
    width: size.x + Math.abs(direction.x) * (top - bottom) + padding * Math.hypot(1, direction.x / drop),
    depth: size.z + Math.abs(direction.z) * (top - bottom) + padding * Math.hypot(1, direction.z / drop),
    span, frustum,
    far: span * 1.6 + top,
  };
}

export function createGroundShadow(scene, direct, ambient, inspection) {
  const ground = CreateGround('地面阴影', { width: 1, height: 1 }, scene);
  const material = new StandardMaterial('投影接收面', scene);
  material.transparencyMode = StandardMaterial.MATERIAL_ALPHABLEND;
  material.disableDepthWrite = true;
  material.maxSimultaneousLights = 1;
  ambient.excludedMeshes.push(ground);
  ground.material = material;
  ground.alphaIndex = -1;
  ground.receiveShadows = true;
  ground.isPickable = false;
  ground.setEnabled(false);
  new InspectionFloor(material, inspection);

  let generator, floor, dirty = false;
  const direction = Vector3.Zero();

  function attach(meshes, bounds) {
    ground.setEnabled(false);
    floor = bounds.mid.y - bounds.size.y / 2;
    if (!generator && meshes.length) {
      generator = new ShadowGenerator(mapSize, direct);
      // 对网格投影做双向高斯模糊，低深度系数让贴地处也保留柔和过渡。
      generator.useBlurExponentialShadowMap = true;
      generator.useKernelBlur = true;
      generator.blurScale = blurScale;
      generator.depthScale = .2;
      generator.setTransparencyShadow(true);
      generator.enableSoftTransparentShadow = true;
      // 静态场景复用深度图，旋转镜头时无需重绘所有投射物。
      const map = generator.getShadowMap();
      map.refreshRate = 0;
      // 低深度系数下仍需剔除沉到地面以下的物体，避免原位残留阴影。
      map.getCustomRenderList = (_pass, casters) =>
        casters.filter(mesh => mesh.getBoundingInfo().boundingBox.maximumWorld.y >= ground.position.y);
    }
    if (generator) {
      generator.getShadowMap().renderList = meshes.slice();
      if (meshes.length) generator.blurKernel = kernelForMeshes(meshes, bounds.size);
    }
    dirty = true;
  }

  function update(bounds, visible, playing) {
    const map = generator?.getShadowMap();
    if (!map?.renderList.length) return;
    const power = direct.intensity * direct.diffuse.toLuminance() * Math.max(0, -direct.direction.y);
    material.alpha = .54 * power / (power + .45 + ambient.intensity);
    if (!visible || !power) {
      ground.setEnabled(false);
      return;
    }
    if (!dirty && !playing && ground.isEnabled() && direction.equals(direct.direction)) return;

    direction.copyFrom(direct.direction);
    const frame = shadowFrame(bounds, floor, direction, generator.blurKernel);
    ground.setEnabled(Boolean(frame));
    if (!frame) return;
    ground.position.set(frame.x, frame.y, frame.z);
    ground.scaling.set(frame.width, 1, frame.depth);
    // 正交光源的深度范围也要覆盖落地点，低角度或悬空时阴影才不会被截断。
    direct.position.copyFrom(bounds.mid).subtractInPlace(direction.scale(frame.span));
    direct.shadowFrustumSize = frame.frustum;
    direct.shadowMinZ = 0;
    direct.shadowMaxZ = frame.far;
    map.resetRefreshCounter();
    dirty = false;
  }

  return {
    attach, update,
    invalidate() { dirty = true; },
    dispose() {
      generator?.dispose();
      ground.dispose();
      material.dispose();
    },
  };
}
