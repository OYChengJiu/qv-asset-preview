import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';

const rotationStep = 5 * Math.PI / 180;

// GLB、glTF 和已转换为米的打印/CAD 模型每厘米是 0.01 个场景单位。
// 未统一换算的格式按常见导出单位约定，FBX 为厘米，STL、3DM 为毫米，其余为米。
function centimeter(name, centimetersPerUnit) {
  if (Number.isFinite(centimetersPerUnit) && centimetersPerUnit > 0 && Number.isFinite(1 / centimetersPerUnit))
    return 1 / centimetersPerUnit;
  if (/\.fbx$/i.test(name)) return 1;
  if (/\.(?:stl|3dm)$/i.test(name)) return 10;
  return .01;
}

export function createTransformSnap(host) {
  const events = new AbortController();
  const observers = [];
  const before = Quaternion.Identity(), rotation = Quaternion.Identity();
  let control = false, active, moveStep = .01;
  let total = 0, applied = 0, ring, direction, angle;

  // Babylon 的 snapDistance 会把未走完的步长保留到下一次拖动。
  // 自行按每次按下 Ctrl 的起点计算整步，回拖也能精确回到起点。
  function reset() {
    total = applied = 0;
  }
  function increment(delta, step) {
    total += delta;
    const target = Math.sign(total) * Math.floor(Math.abs(total) / step + 1e-7) * step;
    const change = target - applied;
    applied = target;
    return change;
  }
  function key(event) {
    if (event.key !== 'Control') return;
    const pressed = event.type === 'keydown';
    if (control !== pressed) reset();
    control = pressed;
  }
  function blur() {
    control = false;
    reset();
    active?.releaseDrag();
  }
  const options = { capture: true, signal: events.signal };
  host?.addEventListener('keydown', key, options);
  host?.addEventListener('keyup', key, options);
  host?.addEventListener('blur', blur, { signal: events.signal });
  host?.document?.addEventListener('visibilitychange', () => {
    if (host.document.hidden) blur();
  }, options);

  function move(event, state) {
    if (!control || !event.dragDistance) return;
    const step = increment(event.dragDistance, moveStep);
    if (!step) {
      state.skipNextObservers = true;
      return;
    }
    // 保留拖动轴在世界空间中的方向，由 Babylon 处理父节点的变换。
    event.delta.scaleInPlace(step / event.dragDistance);
    event.dragDistance = step;
  }

  function bind(mode, handle) {
    if (mode !== 'move' && mode !== 'rotate') return;
    observers.push(handle.onDragStartObservable.add(event => {
      active = handle;
      control = event.pointerInfo?.event?.ctrlKey ?? control;
      reset();
    }));
    observers.push(handle.onDragEndObservable.add(() => {
      active = null;
      reset();
    }));
    for (const [axis, vector] of [['x', Vector3.Right()], ['y', Vector3.Up()], ['z', Vector3.Forward()]]) {
      const part = handle[axis + 'Gizmo'];
      const drag = part.dragBehavior.onDragObservable;
      // 先于 Babylon 的拖动处理器取值，旋转环算完带方向的角度后再写回整步旋转。
      observers.push(drag.add(mode === 'move' ? move : () => {
        if (!control) return;
        ring = part;
        direction = vector;
        angle = part.angle;
        before.copyFrom(handle.attachedNode.rotationQuaternion);
      }, -1, true));
    }
    if (mode === 'rotate') observers.push(handle.onDragObservable.add(() => {
      if (!control) return;
      const step = increment(ring.angle - angle, rotationStep);
      Quaternion.RotationAxisToRef(direction, step, rotation);
      before.multiplyToRef(rotation, handle.attachedNode.rotationQuaternion).normalize();
      handle.attachedNode.computeWorldMatrix(true);
    }));
  }

  return {
    bind,
    setModel(name, centimetersPerUnit) { moveStep = centimeter(name, centimetersPerUnit); reset(); },
    dispose() {
      events.abort();
      for (const observer of observers) observer.remove();
    },
  };
}
