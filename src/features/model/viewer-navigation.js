import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { PointerEventTypes } from '@babylonjs/core/Events/pointerEvents.js';
import '@babylonjs/core/Culling/ray.js';

const homeDirection = new Vector3(.44, .29, .85).normalize();
const movementKeys = new Set(['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown',
  'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);

// 把近裁面移到场景前方的空处，避免浪费区分近重叠表面的深度精度。
export function nearClipForBounds({ mid, size }, eye, look, minimum) {
  const center = (mid.x - eye.x) * look.x + (mid.y - eye.y) * look.y + (mid.z - eye.z) * look.z;
  const halfDepth = (size.x * Math.abs(look.x) + size.y * Math.abs(look.y) + size.z * Math.abs(look.z)) * .5;
  return Math.max(minimum, (center - halfDepth) * .5);
}

export function fitRadius(size, outward, aspect, fov) {
  // 把包围盒的八个角都投到当前视角下，按最容易出画的那个角决定相机要退多远。
  const right = Vector3.Cross(Vector3.UpReadOnly, outward);
  if (right.lengthSquared() < 1e-8) right.set(1, 0, 0);
  right.normalize();
  const up = Vector3.Cross(outward, right).normalize();
  const tan = Math.tan(fov / 2);
  let dist = 0;
  for (const x of [-.5,.5]) for (const y of [-.5,.5]) for (const z of [-.5,.5]) {
    const corner = new Vector3(x * size.x, y * size.y, z * size.z);
    const halfExtent = Math.max(Math.abs(Vector3.Dot(corner, up)) / tan, Math.abs(Vector3.Dot(corner, right)) / (tan * aspect));
    dist = Math.max(dist, halfExtent + Vector3.Dot(corner, outward));
  }
  return Math.max(dist * 1.12, .0001);
}

// 管理环绕和第一人称两套相机操作。
export function createNavigation(scene, canvas, pickable, notifySelection, hitsHandle, isSelecting) {
  const orbit = new ArcRotateCamera('环绕相机', 1.10, 1.30, 5, Vector3.Zero(), scene);
  const first = new FreeCamera('第一人称相机', Vector3.Zero(), scene);
  orbit.fov = first.fov = .62;
  orbit.wheelDeltaPercentage = .012;
  orbit.pinchDeltaPercentage = .008;
  orbit.upperBetaLimit = Math.PI - .015;
  orbit.lowerBetaLimit = .015;
  orbit.useInputToRestoreState = false;
  const attachOrbit = () => orbit.attachControl(canvas, false, false);
  attachOrbit();
  const input = orbit.movement.input;
  input.setInteraction('pointer', { button: 1 }, 'pan');
  input.setInteraction('pointer', { button: 0, modifiers: { shift: true } }, 'pan');
  input.setInteraction('pointer', { button: 0, modifiers: { ctrl: true } }, 'zoom');
  scene.activeCamera = orbit;
  const events = new AbortController();
  const options = { signal: events.signal };
  let mode = 'orbit', bounds = null, selected = null, press = null, distance = 5;
  let speedScale = 1;
  let framedAspect, framedSize;
  let minimumNear = .001;
  const keys = new Set();

  // 计算当前朝向的视线向量。
  function direction() {
    const camera = mode === 'orbit' ? orbit : first;
    camera.getViewMatrix(true);
    return camera.getForwardRay(1).direction.normalize();
  }
  // 清除相机残留的惯性运动。
  function stopInertia() {
    orbit.inertialAlphaOffset = orbit.inertialBetaOffset = orbit.inertialRadiusOffset = 0;
    orbit.inertialPanningX = orbit.inertialPanningY = 0;
    orbit.movement.resetPanVelocity();
  }
  // 按模型包围盒计算合适的取景距离。
  function fit(box, outward) {
    if (!box || !bounds) return;
    const { mid, size } = box;
    framedSize = size;
    framedAspect = Math.max(.12, scene.getEngine().getAspectRatio(orbit));
    distance = fitRadius(size, outward, framedAspect, orbit.fov);
    const focusSize = Math.max(size.length(), .0001), sceneSize = Math.max(bounds.size.length(), focusSize);
    orbit.lowerRadiusLimit = focusSize * .008;
    orbit.upperRadiusLimit = Math.max(sceneSize * 40, distance * 18);
    minimumNear = Math.max(1e-7, focusSize * .00015);
    first.maxZ = orbit.maxZ = Math.max(10, sceneSize * 80, distance * 30);
    orbit.panningSensibility = 1100 / focusSize;
    const eye = mid.add(outward.scale(distance));
    stopInertia();
    orbit.setTarget(mid.clone());
    orbit.setPosition(eye);
    first.position.copyFrom(eye);
    first.setTarget(mid);
    updateNearClip();
  }
  // 缩放、绕转和穿行时都按当前视角更新，进入模型后使用原来的近距下限。
  function updateNearClip() {
    if (!bounds) return;
    const camera = scene.activeCamera;
    const ray = camera.getForwardRay(1);
    camera.minZ = Math.min(camera.maxZ * .5, nearClipForBounds(bounds, ray.origin, ray.direction, minimumNear));
  }
  const clipObserver = scene.onBeforeRenderObservable.add(updateNearClip);
  // 切换相机导航方式并衔接当前视角。
  function setMode(value) {
    const next = value === 'firstPerson' || value === 'first-person' ? 'firstPerson' : 'orbit';
    if (next === mode) return;
    // 从第一人称切回环绕时，用当前视线和之前的环绕距离找回旋转中心，避免画面跳动。
    const look = direction();
    stopInertia();
    if (next === 'firstPerson') {
      orbit.detachControl();
      distance = orbit.radius;
      first.position.copyFrom(orbit.position);
      first.setTarget(orbit.target);
      scene.activeCamera = first;
    } else {
      const target = first.position.add(look.scale(distance));
      orbit.setTarget(target);
      orbit.setPosition(first.position);
      attachOrbit();
      scene.activeCamera = orbit;
    }
    mode = next;
    updateNearClip();
    press = null;
    keys.clear();
  }

  canvas.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return;
    const rect = canvas.getBoundingClientRect();
    if (hitsHandle?.(e.clientX - rect.left, e.clientY - rect.top)) {
      press = null;
      return;
    }
    canvas.focus({ preventScroll: true });
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, dragged: false };
    if (mode === 'firstPerson') canvas.setPointerCapture(e.pointerId);
  }, options);
  canvas.addEventListener('pointermove', e => {
    if (press?.id !== e.pointerId) return;
    const dx = e.clientX - press.lastX, dy = e.clientY - press.lastY;
    press.lastX = e.clientX;
    press.lastY = e.clientY;
    press.dragged ||= Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4;
    if (!press.dragged) return;
    if (mode === 'orbit') {
      if (e.ctrlKey) orbit.radius = Math.min(orbit.upperRadiusLimit ?? Infinity,
        Math.max(orbit.lowerRadiusLimit ?? .001, orbit.radius * Math.exp(dy * .008)));
      return;
    }
    const look = direction();
    const yaw = Math.atan2(look.x, -look.z) + dx * .003;
    const pitch = Math.max(-Math.PI / 2 + .012, Math.min(Math.PI / 2 - .012, Math.asin(Math.max(-1, Math.min(1, look.y))) - dy * .003));
    look.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    first.setTarget(first.position.add(look.scale(distance)));
  }, options);
  canvas.addEventListener('pointerup', e => {
    if (press?.id !== e.pointerId) return;
    if (!press.dragged && bounds) {
      const rect = canvas.getBoundingClientRect();
      selected = scene.pick(e.clientX - rect.left, e.clientY - rect.top, pickable)?.pickedMesh || null;
      notifySelection(selected);
    }
    press = null;
  }, options);
  canvas.addEventListener('pointercancel', () => { press = null; }, options);
  canvas.addEventListener('contextmenu', e => e.preventDefault(), options);
  canvas.addEventListener('wheel', e => {
    if (mode !== 'firstPerson') return;
    e.preventDefault();
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientHeight : 1);
    speedScale = Math.max(.125, Math.min(16, speedScale * Math.exp(-delta * .0015)));
  }, { ...options, passive: false });
  // 更新相机的环绕中心。
  function setPivot(event) {
    if (mode !== 'orbit' || !bounds || isSelecting()) return;
    const rect = canvas.getBoundingClientRect();
    if (hitsHandle?.(event.clientX - rect.left, event.clientY - rect.top)) return;
    const hit = scene.pick(event.clientX - rect.left, event.clientY - rect.top, pickable);
    if (hit?.pickedPoint) {
      stopInertia();
      orbit.setTarget(hit.pickedPoint);
    } else fit(bounds, homeDirection);
  }
  canvas.addEventListener('dblclick', setPivot, options);
  const touchPivot = scene.onPointerObservable.add(({event}) => {
    if (event.pointerType === 'touch') setPivot(event);
  }, PointerEventTypes.POINTERDOUBLETAP);
  canvas.addEventListener('keydown', e => {
    if (mode !== 'firstPerson' || e.target !== canvas || e.ctrlKey || e.metaKey || e.altKey || !movementKeys.has(e.code)) return;
    keys.add(e.code);
    e.preventDefault();
  }, options);
  window.addEventListener('keyup', e => keys.delete(e.code), options);
  canvas.addEventListener('blur', () => { keys.clear(); press = null; }, options);
  window.addEventListener('blur', () => { keys.clear(); press = null; }, options);
  document.addEventListener('visibilitychange', () => { if (document.hidden) keys.clear(); }, options);
  return {
    setMode,
    // 分屏和面板改变宽高比时，保留旋转、平移和用户相对取景的缩放比例。
    resize() {
      if (!framedSize || !canvas.clientWidth || !canvas.clientHeight) return;
      const aspect = Math.max(.12, scene.getEngine().getAspectRatio(orbit));
      if (framedAspect === aspect) return;
      if (mode === 'orbit') {
        const outward = direction().negate();
        const radius = ratio => fitRadius(framedSize, outward, ratio, orbit.fov);
        orbit.radius *= radius(aspect) / radius(framedAspect);
      }
      framedAspect = aspect;
    },
    updateClipping() {
      if (!bounds) return;
      const size = bounds.size.length();
      minimumNear = Math.max(1e-7, size * .00015);
      // 模型可能被移到原来的远裁面以外，只改裁剪距离，镜头留在用户放的位置。
      first.maxZ = orbit.maxZ = Math.max(10, size * 80, distance * 30,
        Vector3.Distance(scene.activeCamera.position, bounds.mid) + size);
      updateNearClip();
    },
    // 记录模型边界用于相机取景。
    setBounds(box) {
      bounds = box;
      selected = null;
      keys.clear();
      speedScale = 1;
      scene.activeCamera = mode === 'orbit' ? orbit : first;
      fit(bounds, homeDirection);
    },
    // 重置相机到初始导航位置。
    reset() { fit(bounds, homeDirection); },
    // 把相机对准用户选中的位置。
    focusSelection(box) {
      if (!box && selected && !selected.isDisposed()) {
        selected.computeWorldMatrix(true);
        const b = selected.getBoundingInfo().boundingBox;
        box = { mid: b.centerWorld, size: b.maximumWorld.subtract(b.minimumWorld) };
      }
      fit(box ?? bounds, direction().negate());
    },
    // 逐帧更新当前导航模式。
    update(dt, rotating) {
      if (mode === 'orbit') {
        if (rotating) orbit.alpha += dt * .00020;
      } else if (keys.size && bounds) {
        const look = direction(), right = Vector3.Cross(look, Vector3.UpReadOnly).normalize();
        const forward = Number(keys.has('KeyW') || keys.has('ArrowUp')) -
          Number(keys.has('KeyS') || keys.has('ArrowDown'));
        const sideways = Number(keys.has('KeyD') || keys.has('ArrowRight')) -
          Number(keys.has('KeyA') || keys.has('ArrowLeft'));
        const stride = look.scale(forward).addInPlace(right.scale(sideways));
        const boost = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 3 : 1;
        const speed = Math.max(.0001, bounds.size.length()) * .0007 * boost * speedScale;
        first.position.addInPlace(stride.normalize().scale(dt * speed));
      }
    },
    // 解除相机绑定并清理导航资源。
    dispose() {
      events.abort();
      scene.onBeforeRenderObservable.remove(clipObserver);
      keys.clear();
      scene.onPointerObservable.remove(touchPivot);
      orbit.detachControl();
    }
  };
}
