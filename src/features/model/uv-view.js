import { featherGradient, featherRadius } from './inspection-feather.js';
import { byte, channelSurface, clamped, describe, gamma, readTexture } from '../../shared/texture-inspection.js';

// 按网格和材质整理可查看的 UV 分组。
function groupsFor(entries) {
  const byMaterial = new Map(),
    meshes = [];
  for (const [meshIndex, item] of entries.entries()) {
    const mesh = item.mesh || item;
    const geometry = mesh.sourceMesh || mesh;
    const material = item.mesh ? item.material : mesh.material;
    for (const sub of geometry.subMeshes || []) {
      const mat = material?.subMaterials ? material.subMaterials[sub.materialIndex] : material;
      const part = { geometry, sub, mat, meshIndex };
      const matName = mat?.name || '未命名材质';
      if (!byMaterial.has(mat)) byMaterial.set(mat, { name: matName, mat, parts: [] });
      byMaterial.get(mat).parts.push(part);
      meshes.push({
        name: mesh.name + (geometry.subMeshes.length > 1 ? ' · ' + matName : ''),
        mat,
        parts: [part],
      });
    }
  }
  return { materials: [...byMaterial.values()], meshes };
}

// 整理绘制 UV 线框所需的几何数据。
function wireGeometry(parts, set) {
  const layout = new Path2D(),
    pieces = [];
  let count = 0;
  for (const { geometry, sub, mat, meshIndex } of parts) {
    const uv = geometry.getVerticesData(set ? 'uv' + (set + 1) : 'uv');
    if (!uv?.length) continue;
    const path = new Path2D();
    const indices = geometry.getIndices();
    const indexed = indices?.length && !geometry.isUnIndexed;
    const start = indexed ? sub.indexStart : sub.verticesStart;
    const end = indexed
      ? Math.min(start + sub.indexCount, indices.length)
      : Math.min(start + sub.verticesCount, Math.floor(uv.length / 2));
    const offset = (i) => 2 * (indexed ? indices[i] : i);
    // 在画布路径中描出一个 UV 三角形。
    function triangle(i, j, k) {
      const a = offset(i),
        b = offset(j),
        c = offset(k);
      if (a === b || b === c || a === c || a + 1 >= uv.length || b + 1 >= uv.length || c + 1 >= uv.length)
        return;
      path.moveTo(uv[a], uv[a + 1]);
      path.lineTo(uv[b], uv[b + 1]);
      path.lineTo(uv[c], uv[c + 1]);
      path.closePath();
      count++;
    }
    const fill = mat?.fillMode ?? 0;
    if (fill === 7 || fill === 8) {
      for (let i = start; i + 2 < end; i++) triangle(fill === 8 ? start : i, i + 1, i + 2);
    } else if (fill === 0 || fill === 1) {
      for (let i = start; i + 2 < end; i += 3) triangle(i, i + 1, i + 2);
    }
    layout.addPath(path);
    pieces.push({ path, meshIndex });
  }
  return { path: layout, pieces, count };
}

// 获取无需采样贴图的通道颜色。
function constantColor(desc) {
  const rgb = desc.rgb
    ? desc.rgb.map((c) => byte(gamma(c)))
    : desc.normal
      ? [128, 128, 255]
      : Array(3).fill(byte(desc.ao ? 1 : desc.factor));
  return 'rgb(' + rgb.join(',') + ')';
}

// 管理 UV 检查画布及缩放和通道状态。
export function createUVView({ canvas, select, status, getViewer = () => null }) {
  const ctx = canvas.getContext('2d');
  let comparisonLayer;
  let hdTextures = true;
  let groups = [],
    group = null,
    mode = 'pbr',
    hover = null;
  let wires = new Map(),
    surfaces = new Map(),
    textures = new Map();
  let factor = 1,
    panX = 0,
    panY = 0,
    drag = null,
    frame = 0,
    disposed = false;

  // 安排下一帧重新绘制 UV 视图。
  function schedule() {
    if (!frame && !disposed) frame = requestAnimationFrame(draw);
  }
  // 把 UV 区域缩放到画布可视范围。
  function fit() {
    factor = 1;
    panX = panY = 0;
    schedule();
  }
  // 切换当前要绘制的 UV 分组。
  function selectGroup() {
    group = groups[Number(select.value)] || null;
    wires = new Map();
    surfaces = new Map();
    textures = new Map();
  }
  // 响应面板上的分组选择。
  function choose() {
    selectGroup();
    fit();
  }
  // 设置当前可用于绘制 UV 的网格。
  function setMeshes(entries = [], preserveView = false) {
    const previous = preserveView ? select.selectedIndex : 0;
    const { materials, meshes } = groupsFor(entries);
    groups = [];
    select.replaceChildren();
    for (const [label, list] of [
      ['材质', materials],
      ['网格', meshes],
    ]) {
      if (!list.length) continue;
      const opts = document.createElement('optgroup');
      opts.label = label;
      for (const item of list) {
        const option = document.createElement('option');
        option.value = String(groups.length);
        option.textContent = item.name;
        opts.append(option);
        groups.push(item);
      }
      select.append(opts);
    }
    select.disabled = !groups.length;
    select.selectedIndex = groups.length ? Math.min(Math.max(0, previous), groups.length - 1) : -1;
    if (preserveView) { selectGroup(); schedule(); }
    else choose();
  }

  // 获取当前通道对应的贴图画面。
  function imageFor(activeMode, desc, displayedSize) {
    const { texture } = desc;
    const storage = texture.getInternalTexture() || texture;
    // 按画面上的显示尺寸读取贴图层级，给过滤留些余量。放大后再读更清晰的那一层。
    const wanted = Math.max(1, displayedSize) * Math.min(devicePixelRatio || 1, 2) * 2;
    const limit = Math.min(hdTextures ? 4096 : 1024, 2 ** Math.ceil(Math.log2(wanted)));
    const style = [desc.channel, desc.factor, desc.inverted, desc.ao, desc.normal, desc.rawRGB,
      texture.gammaSpace, ...(desc.rgb || [])].join(',');
    let result = surfaces.get(activeMode);
    const same = result?.storage === storage && result.style === style;
    if (same && result.limit >= limit) return result;
    result = { image: same ? result.image : null, error: false, storage, style, limit };
    surfaces.set(activeMode, result);
    let pixels = textures.get(storage);
    if (!pixels || pixels.limit < limit) {
      pixels = {limit, read: readTexture(texture, limit)};
      textures.set(storage, pixels);
    }
    const selectedGroup = group;
    pixels.read
      .then((data) => {
        if (!disposed && selectedGroup === group && surfaces.get(activeMode) === result)
          result.image = channelSurface(data, desc);
      })
      .catch(() => {
        result.error = true;
      })
      .finally(schedule);
    return result;
  }

  // 为网格计算检查视图使用的颜色。
  function meshColor(id) {
    // 沿用三维形状检查视图的编号配色。
    const rgb = [0.01, 0.6767, 0.3433].map((offset) => {
      const band = Math.abs(((id * 0.618034 + offset) % 1) * 6 - 3) - 1;
      return byte(0.28 + 0.66 * clamped(band));
    });
    return 'rgb(' + rgb.join(',') + ')';
  }

  // 绘制指定通道的 UV 内容。
  function paint(ctx, activeMode, edge, width, box) {
    const desc = describe(group.mat, activeMode, getViewer());
    const texture = desc.texture;
    const uvSet = texture?.coordinatesIndex || 0;
    if (!wires.has(uvSet)) wires.set(uvSet, wireGeometry(group.parts, uvSet));
    const wire = wires.get(uvSet);
    const { x, y, size, h } = box;
    const invert =
      (texture || group.mat?.albedoTexture || group.mat?.bumpTexture || group.mat?.metallicTexture)
        ?.invertY ?? false;

    ctx.save();
    ctx.beginPath();
    ctx.rect(edge, 0, width, h);
    ctx.clip();
    ctx.translate(x, y + (invert ? size : 0));
    ctx.scale(size, invert ? -size : size);
    ctx.fillStyle = desc.wireOnly || texture ? '#202323' : constantColor(desc);
    ctx.fillRect(0, 0, 1, 1);
    let message = desc.message || '';
    if (activeMode === 'uv') {
      ctx.fillStyle = '#ccd0ca';
      ctx.fillRect(0, 0, 1, 1);
      ctx.fillStyle = '#2d3236';
      for (let row = 0; row < 12; row++) {
        for (let col = row % 2; col < 12; col += 2) ctx.fillRect(col / 12, row / 12, 1 / 12, 1 / 12);
      }
    } else if (activeMode === 'shapes') {
      for (const piece of wire.pieces) {
        ctx.fillStyle = meshColor(piece.meshIndex);
        ctx.fill(piece.path);
      }
    } else if (activeMode === 'matcap') {
      message = 'MatCap 随观察方向变化，平面显示 UV 线框';
    }
    if (texture) {
      const result = imageFor(activeMode, desc, size);
      if (result.image) ctx.drawImage(result.image, 0, 0, 1, 1);
      else message = result.error ? '贴图像素无法读取' : '正在读取贴图';
    } else if (!desc.wireOnly) message = '无独立贴图 · 显示材质常量';
    if (!group.mat && !wireModes.has(activeMode)) message = '此网格没有材质';
    ctx.lineWidth = 1 / size;
    ctx.strokeStyle = activeMode === 'uv' ? '#70b9ac' : '#424749';
    ctx.strokeRect(0, 0, 1, 1);
    if (wire.count) {
      // Babylon 以 mat4 × vec4(u,v,1,0) 变换 UV，其中包含 KHR_texture_transform。
      const m = texture?.getTextureMatrix?.().m;
      let geometry = wire.path;
      if (m && !(m[0] === 1 && m[1] === 0 && m[4] === 0 && m[5] === 1 && m[8] === 0 && m[9] === 0)) {
        geometry = new Path2D();
        geometry.addPath(wire.path, new DOMMatrix([m[0], m[1], m[4], m[5], m[8], m[9]]));
      }
      // 即使缩成缩略图，密集的 UV 线框也应让底下的通道颜色保持可辨。
      if (!desc.wireOnly) ctx.globalAlpha = Math.min(1, size / (8 * Math.sqrt(wire.count)));
      ctx.lineWidth = (desc.wireOnly ? 0.85 : 1.4) / size;
      ctx.strokeStyle = desc.wireOnly ? '#eef0ee' : 'rgba(20,23,25,.63)';
      ctx.stroke(geometry);
      if (!desc.wireOnly) {
        ctx.lineWidth = 0.64 / size;
        ctx.strokeStyle = 'rgba(250,251,250,.80)';
        ctx.stroke(geometry);
      }
    } else message = [message, '此网格没有可显示的 UV' + (uvSet + 1) + ' 三角面'].filter(Boolean).join(' · ');
    ctx.restore();
    return message;
  }

  // 把当前通道或对比结果绘制到画布。
  function draw() {
    frame = 0;
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (w < 2 || h < 2) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!group) {
      status.textContent = '没有可检查的网格';
      return;
    }
    const size = Math.min(w, h) * 0.75 * factor;
    const box = { x: (w - size) / 2 + panX, y: (h - size) / 2 + panY, size, h };
    let message;
    if (hover && hover !== mode) {
      const radius = featherRadius(w), start = w / 2 - radius, end = w / 2 + radius;
      comparisonLayer ??= document.createElement('canvas');
      const pixels = Math.ceil(end * dpr);
      if (comparisonLayer.width !== pixels || comparisonLayer.height !== canvas.height) {
        comparisonLayer.width = pixels;
        comparisonLayer.height = canvas.height;
      }
      const layer = comparisonLayer.getContext('2d');
      const layerWidth = pixels / dpr;
      layer.setTransform(dpr, 0, 0, dpr, 0, 0);
      layer.clearRect(0, 0, layerWidth, h);
      const left = paint(layer, hover, 0, layerWidth, box);
      const right = paint(ctx, mode, 0, w, box);
      // 对两个完整的通道画面加权，分别保留各自的 UV 变换与清晰线框。
      // 将预乘后的采样结果按一比一相加。
      for (const [target, reverse] of [[ctx, false], [layer, true]]) {
        target.save();
        target.globalCompositeOperation = 'destination-in';
        target.fillStyle = featherGradient(target, start, end, reverse);
        target.fillRect(0, 0, w, h);
        target.restore();
      }
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(comparisonLayer, 0, 0);
      ctx.restore();
      message = [left, right !== left ? right : ''].filter(Boolean).join(' · ');
    } else message = paint(ctx, mode, 0, w, box);
    status.textContent = message;
  }

  // 围绕指针位置调整 UV 缩放。
  function zoom(delta, x = canvas.clientWidth / 2, y = canvas.clientHeight / 2) {
    const next = Math.min(48, Math.max(0.12, factor * delta));
    const ratio = next / factor;
    panX = (panX + canvas.clientWidth / 2 - x) * ratio + x - canvas.clientWidth / 2;
    panY = (panY + canvas.clientHeight / 2 - y) * ratio + y - canvas.clientHeight / 2;
    factor = next;
    schedule();
  }
  const events = new AbortController(),
    opts = { signal: events.signal };
  select.addEventListener('change', choose, opts);
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const bounds = canvas.getBoundingClientRect();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? bounds.height : 1);
      zoom(Math.exp(-delta * 0.0015), e.clientX - bounds.left, e.clientY - bounds.top);
    },
    { ...opts, passive: false },
  );
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button > 2 || drag) return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    },
    opts,
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      panX += e.clientX - drag.x;
      panY += e.clientY - drag.y;
      drag.x = e.clientX;
      drag.y = e.clientY;
      schedule();
    },
    opts,
  );
  canvas.addEventListener(
    'lostpointercapture',
    () => {
      drag = null;
    },
    opts,
  );
  canvas.addEventListener('contextmenu', (e) => e.preventDefault(), opts);
  canvas.addEventListener('dblclick', fit, opts);
  const observer = new ResizeObserver(schedule);
  observer.observe(canvas);
  // 淘汰当前画面用不到的通道图缓存。
  function keepVisibleTextures() {
    const visible = [mode, hover].filter(Boolean);
    const needed = new Set(visible.map((key) => {
      const tex = describe(group?.mat, key, getViewer()).texture;
      return tex?.getInternalTexture() || tex;
    }));
    for (const cached of surfaces.keys()) if (!visible.includes(cached)) surfaces.delete(cached);
    for (const cached of textures.keys()) if (!needed.has(cached)) textures.delete(cached);
  }
  return {
    setMeshes,
    // 刷新材质贴图并保留当前取景。
    refreshMaterialMaps(materialId) {
      if (materialId != null && String(group?.mat?.uniqueId) !== String(materialId)) {
        const index = groups.findIndex((item) => item.mat && String(item.mat.uniqueId) === String(materialId));
        if (index !== -1) {
          select.value = String(index);
          // 调材质时保留用户正在查看的 UV 区域。
          selectGroup();
        }
      }
      keepVisibleTextures();
      schedule();
    },
    // 改变 UV 预览的采样画质。
    setHDTextures(on) {
      if (hdTextures === Boolean(on)) return;
      hdTextures = Boolean(on);
      surfaces.clear();
      textures.clear();
      schedule();
    },
    // 切换选中通道与临时对比通道。
    setModes(committed, hovered = null) {
      mode = committed;
      hover = hovered;
      // 在 4K 对比视图中只保留当前可见的一到两个通道画面。
      keepVisibleTextures();
      schedule();
    },
    fit,
    zoom,
    resize: schedule,
    // 释放 UV 预览资源。
    dispose() {
      disposed = true;
      events.abort();
      observer.disconnect();
      cancelAnimationFrame(frame);
      textures.clear();
      surfaces.clear();
      wires.clear();
      if (comparisonLayer) comparisonLayer.width = comparisonLayer.height = 1;
      groups = [];
      group = null;
    },
  };
}
