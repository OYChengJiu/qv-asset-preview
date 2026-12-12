// 网格和方向标独立于 WebGL 场景，不参与拾取、阴影或通道检查。
function prepare(ctx, width, height, scale) {
  const { canvas } = ctx;
  const w = Math.round(width * scale), h = Math.round(height * scale);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  ctx.setTransform(scale, 0, 0, scale, w / 2, h / 2);
  ctx.clearRect(-width, -height, width * 2, height * 2);
}

function drawGrid(ctx, view, camera, origin, width, height) {
  const eye = camera.position;
  const altitude = eye.y - origin.y, distance = Math.abs(altitude);
  const side = Math.sign(altitude), halfW = width / 2, halfH = height / 2;
  const focal = halfH / Math.tan(camera.fov / 2);
  // 两种相机均保持世界 Y 轴朝上。以射线的俯角控制远处淡出，越过地平线后完全透明。
  const fadeStart = .12, fadeEnd = .5;
  if (distance < origin.unit * .001 || side * view[6] + Math.abs(view[5]) * halfH / focal <= fadeStart) return;
  function paint(color) {
    if (Math.abs(view[5]) < .001) return color;
    const y = value => (side * value - view[6]) * focal / view[5];
    const gradient = ctx.createLinearGradient(0, y(fadeStart), 0, y(fadeEnd));
    gradient.addColorStop(0, color + '00');
    gradient.addColorStop(1, color);
    return gradient;
  }

  // 大小网格按四倍间距交替淡入，镜头远离时限制线条总数。
  const level = Math.log(distance / (6 * origin.unit)) / Math.log(4);
  const step = origin.unit * 4 ** Math.floor(level);
  const blend = level - Math.floor(level);
  const count = Math.ceil(distance * Math.hypot(1, halfW / focal, halfH / focal) / (fadeStart * step)) + 1;
  const paths = [new Path2D(), new Path2D(), new Path2D(), new Path2D(), new Path2D()];
  function lines(offset, axis, colorIndex) {
    const nearest = Math.round(offset / step);
    for (let i = -count; i <= count; i++) {
      const n = nearest + i;
      // 屏幕射线与地平面相交，整理为 a*x - b*y = c。直接裁剪直线，避免投影相机背后的端点。
      const ratio = (n * step - offset) / altitude;
      const a = view[axis] + ratio * view[4], b = view[axis + 1] + ratio * view[5];
      const c = (view[axis + 2] + ratio * view[6]) * focal;
      if (Math.abs(c) > Math.abs(a) * halfW + Math.abs(b) * halfH) continue;
      const path = paths[n === 0 ? colorIndex : n % 4 ? 0 : n % 16 ? 1 : 2];
      if (Math.abs(a) > Math.abs(b)) {
        path.moveTo((c - halfH * b) / a, -halfH);
        path.lineTo((c + halfH * b) / a, halfH);
      } else if (b) {
        path.moveTo(-halfW, (-halfW * a - c) / b);
        path.lineTo(halfW, (halfW * a - c) / b);
      }
    }
  }
  lines(eye.z - origin.z, 8, 3);
  lines(eye.x - origin.x, 0, 4);
  const weights = [.12 * (1 - blend), .21 - .09 * blend, .21, .42, .46];
  ctx.lineWidth = .8;
  ctx.strokeStyle = paint('#c3cbd6');
  paths.forEach((path, i) => {
    if (i >= 3) {
      ctx.lineWidth = 1;
      ctx.strokeStyle = paint(i === 3 ? '#ed8083' : '#76a9ed');
    }
    ctx.globalAlpha = weights[i] * Math.min(1, distance / origin.unit);
    ctx.stroke(path);
  });
  ctx.globalAlpha = 1;
}

const colors = [
  ['#ff9a94', '#ef625d', '#a13639'],
  ['#abea8d', '#81c967', '#4b8a46'],
  ['#86c0ff', '#4c97ef', '#2f60b2'],
  ['#e1e5e9', '#a5aab1', '#717781'],
];

function drawAxes(ctx, view) {
  const axes = [0, 4, 8].map((i, id) => ({
    x: view[i], y: -view[i + 1], z: view[i + 2], id,
  }));
  function cone({ x, y, z, id }, sign) {
    const length = Math.hypot(x, y);
    if (length < .18) return;
    const [light, mid, shade] = colors[sign > 0 ? id : 3];
    ctx.save();
    ctx.globalAlpha = Math.min(1, (length - .18) * 5);
    ctx.rotate(Math.atan2(sign * y, sign * x));
    const base = 10 * length, radius = 4.4;
    const gradient = ctx.createLinearGradient(0, -radius, 0, radius);
    gradient.addColorStop(0, light);
    gradient.addColorStop(.42, mid);
    gradient.addColorStop(1, shade);
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.moveTo(29 * length, 0);
    ctx.ellipse(base, 0, Math.abs(z) * radius, radius, 0, Math.PI / 2, 1.5 * Math.PI);
    ctx.fill();
    if (sign * z < 0) {
      ctx.fillStyle = shade;
      ctx.beginPath();
      ctx.ellipse(base, 0, Math.abs(z) * radius, radius, 0, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.restore();
  }
  // 先画背向的锥体，再画立方体的三个可见面和朝向相机的锥体。
  for (const axis of axes) cone(axis, axis.z >= 0 ? -1 : 1);
  for (const axis of axes) {
    const u = axes[(axis.id + 1) % 3], v = axes[(axis.id + 2) % 3];
    const side = Math.sign(axis.z);
    ctx.fillStyle = ['#c5cbd1', '#f3f5f8', '#a4acb5'][axis.id];
    ctx.beginPath();
    for (const [a, b] of [[-1,-1],[1,-1],[1,1],[-1,1]])
      ctx.lineTo((axis.x * side + u.x * a + v.x * b) * 6, (axis.y * side + u.y * a + v.y * b) * 6);
    ctx.fill();
  }
  for (const axis of axes) cone(axis, axis.z >= 0 ? 1 : -1);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 11px "Segoe UI", sans-serif';
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#202329aa';
  for (const { x, y, id } of axes) {
    const length = Math.hypot(x, y);
    if (length < .26) continue;
    const offset = 29 + 7 / length;
    ctx.fillStyle = colors[id][0];
    ctx.strokeText('XYZ'[id], x * offset, y * offset);
    ctx.fillText('XYZ'[id], x * offset, y * offset);
  }
}

export function createViewportGuides(scene, canvas) {
  const doc = canvas.ownerDocument;
  const grid = doc.getElementById('scene-grid').getContext('2d');
  const axes = doc.getElementById('scene-axes').getContext('2d');
  const toggle = doc.getElementById('grid-toggle');
  const previous = new Float64Array(16);
  let origin, width, height, scale, fov, visible;
  return {
    // 相加和相乘需要不透明的 WebGL 背景，底层网格此时不可见。
    setBlendBackground(active) {
      toggle.disabled = active;
      toggle.title = active ? '相加或相乘混合时不显示地面网格' : '地面网格';
    },
    reset({ mid, size }) {
      // 固定在素材初始脚底。平移或缩放物体时，网格作为世界空间参照保持不动。
      origin = { x: mid.x, y: mid.y - size.y / 2, z: mid.z, unit: Math.max(size.length(), .0001) / 16 };
      width = 0;
    },
    update() {
      if (!origin || !scene.activeCamera) return;
      const view = scene.getViewMatrix().m, camera = scene.activeCamera;
      const ratio = Math.min(2, doc.defaultView.devicePixelRatio || 1);
      const enabled = !toggle.disabled && toggle.getAttribute('aria-pressed') === 'true';
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      let rotated = scale !== ratio, moved = width !== w || height !== h || fov !== camera.fov || visible !== enabled;
      for (let i = 0; i < 12; i++) if (previous[i] !== view[i]) rotated = true;
      for (let i = 12; i < 15; i++) if (previous[i] !== view[i]) moved = true;
      if (!rotated && !moved) return;
      width = w; height = h; scale = ratio; fov = camera.fov; visible = enabled;
      previous.set(view);
      if (rotated && axes) {
        prepare(axes, 86, 86, scale);
        drawAxes(axes, view);
      }
      if (enabled && grid) {
        prepare(grid, w, h, scale);
        drawGrid(grid, view, camera, origin, w, h);
      }
    },
    dispose() {
      origin = null;
      if (grid) grid.canvas.width = 0;
      if (axes) axes.canvas.width = 0;
    },
  };
}
