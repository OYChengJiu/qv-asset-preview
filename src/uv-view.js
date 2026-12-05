import { featherGradient, featherRadius } from './inspection-feather.js';

const wireModes = new Set(['pbr', 'raw', 'wireframe', 'uv', 'matcap', 'shapes']);
const clamped = (value) => Math.max(0, Math.min(1, value));
const gamma = (linear) => (linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055);
const linear = (srgb) => (srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4);
const byte = (value) => Math.round(clamped(value) * 255);

function describe(material, mode, viewer) {
  if (!material || wireModes.has(mode)) return { wireOnly: true };
  const packed = material.metallicTexture;
  const unity = Boolean(material.pluginManager?.getPlugin('UnitySmoothness'));
  const strength = viewer?.getMaterialStrength(material, mode);
  if (mode === 'comeMask') {
    const mask = viewer?.getMaterialMask(material);
    if (!mask?.texture) return { wireOnly: true, message: '此材质尚未指定 ComeMask 遮罩' };
    if (mask.channel === 'RGB') return { texture: mask.texture, rawRGB: true };
    return { texture: mask.texture, channel: 'RGBA'.indexOf(mask.channel), factor: 1 };
  }
  if (mode === 'metallic' || mode === 'roughness' || mode === 'ao') {
    const map = viewer?.getEffectiveMap(material, mode);
    if (map) return { texture: map.texture, channel: 'rgba'.indexOf(map.component), inverted: map.invert,
      factor: strength ?? 1, ao: mode === 'ao' };
  }
  switch (mode) {
    case 'baseColor': {
      const color = material.albedoColor || material.diffuseColor || { r: 1, g: 1, b: 1 };
      return { texture: material.albedoTexture || material.diffuseTexture, rgb: [color.r, color.g, color.b] };
    }
    case 'normal':
      return { texture: material.bumpTexture, normal: true, factor: strength ?? material.bumpTexture?.level ?? 1 };
    case 'metallic':
      return {
        texture: packed,
        channel: material.useMetallnessFromMetallicTextureBlue ? 2 : 0,
        factor: material.metallic ?? (packed ? 1 : 0),
      };
    case 'roughness':
      return {
        texture:
          unity ||
          material.useRoughnessFromMetallicTextureAlpha ||
          material.useRoughnessFromMetallicTextureGreen
            ? packed
            : null,
        channel: unity || material.useRoughnessFromMetallicTextureAlpha ? 3 : 1,
        inverted: unity,
        factor: strength ?? (unity ? 1 : (material.roughness ?? 1)),
      };
    case 'ao':
      return {
        texture: material.ambientTexture || (material.useAmbientOcclusionFromMetallicTextureRed && packed),
        channel: 0,
        factor: material.ambientTextureStrength ?? 1,
        ao: true,
      };
    default:
      return { wireOnly: true };
  }
}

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

async function readTexture(tex, limit) {
  const [{GetTextureDataAsync}] = await Promise.all([
    import('@babylonjs/core/Misc/textureTools.js'),
    import('@babylonjs/core/Engines/Extensions/engine.readTexture.js'),
  ]);
  const size = tex.getSize();
  // Keep UV inspection memory independent of a 4K/8K asset's full dimensions.
  const lod = tex.getInternalTexture()?.generateMipMaps
    ? Math.max(0, Math.ceil(Math.log2(Math.max(size.width, size.height) / limit)))
    : 0;
  const scale = Math.min(1 / 2 ** lod, limit / Math.max(size.width, size.height));
  const width = Math.max(1, Math.floor(size.width * scale)),
    height = Math.max(1, Math.floor(size.height * scale));
  const data = await GetTextureDataAsync(tex, width, height, 0, lod, false, 0, false);
  return { width, height, data };
}

// GPU row 0 is V=0. The drawing transform below handles each loader's upload
// orientation, so the same transform applies to both the wire and the texels.
function channelSurface(source, desc) {
  const { width, height, data } = source;
  const surface = document.createElement('canvas');
  surface.width = width;
  surface.height = height;
  const ctx = surface.getContext('2d');
  const img = ctx.createImageData(width, height);
  const dst = img.data;
  if (desc.rgb) {
    const tables = desc.rgb.map((f) =>
      Uint8Array.from({ length: 256 }, (_, i) =>
        byte(gamma((desc.texture.gammaSpace ? linear(i / 255) : i / 255) * f)),
      ),
    );
    for (let i = 0; i < dst.length; i += 4) {
      dst[i] = tables[0][data[i]];
      dst[i + 1] = tables[1][data[i + 1]];
      dst[i + 2] = tables[2][data[i + 2]];
      dst[i + 3] = 255;
    }
  } else if (desc.normal && desc.factor !== 1) {
    for (let i = 0; i < dst.length; i += 4) {
      const x = (data[i] - 127.5) * desc.factor;
      const y = (data[i + 1] - 127.5) * desc.factor;
      const z = data[i + 2] - 127.5;
      const length = Math.sqrt(x*x + y*y + z*z);
      dst[i] = length ? byte(.5 + .5 * x/length) : 128;
      dst[i + 1] = length ? byte(.5 + .5 * y/length) : 128;
      dst[i + 2] = length && desc.factor ? byte(.5 + .5 * z/length) : 255;
      dst[i + 3] = 255;
    }
  } else if (desc.normal || desc.rawRGB) {
    dst.set(data);
    for (let i = 3; i < dst.length; i += 4) dst[i] = 255;
  } else {
    const levels = Uint8Array.from({ length: 256 }, (_, i) => {
      const value = (desc.inverted ? 255 - i : i) / 255;
      return byte(desc.ao ? 1 + (value - 1) * desc.factor : value * desc.factor);
    });
    for (let i = 0; i < dst.length; i += 4) {
      dst[i] = dst[i + 1] = dst[i + 2] = levels[data[i + desc.channel]];
      dst[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return surface;
}

function constantColor(desc) {
  const rgb = desc.rgb
    ? desc.rgb.map((c) => byte(gamma(c)))
    : desc.normal
      ? [128, 128, 255]
      : Array(3).fill(byte(desc.ao ? 1 : desc.factor));
  return 'rgb(' + rgb.join(',') + ')';
}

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

  function schedule() {
    if (!frame && !disposed) frame = requestAnimationFrame(draw);
  }
  function fit() {
    factor = 1;
    panX = panY = 0;
    schedule();
  }
  function selectGroup() {
    group = groups[Number(select.value)] || null;
    wires = new Map();
    surfaces = new Map();
    textures = new Map();
  }
  function choose() {
    selectGroup();
    fit();
  }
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

  function imageFor(activeMode, desc, displayedSize) {
    const { texture } = desc;
    const storage = texture.getInternalTexture() || texture;
    // Read the mip needed by this view, with headroom for filtering. Zooming
    // through native texel scale requests mip zero up to the existing HD limit.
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

  function meshColor(id) {
    // Match the ID palette used by the 3D shape inspector.
    const rgb = [0.01, 0.6767, 0.3433].map((offset) => {
      const band = Math.abs(((id * 0.618034 + offset) % 1) * 6 - 3) - 1;
      return byte(0.28 + 0.66 * clamped(band));
    });
    return 'rgb(' + rgb.join(',') + ')';
  }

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
      // Babylon samples map UVs at mat4 * vec4(u,v,1,0), including KHR_texture_transform.
      const m = texture?.getTextureMatrix?.().m;
      let geometry = wire.path;
      if (m && !(m[0] === 1 && m[1] === 0 && m[4] === 0 && m[5] === 1 && m[8] === 0 && m[9] === 0)) {
        geometry = new Path2D();
        geometry.addPath(wire.path, new DOMMatrix([m[0], m[1], m[4], m[5], m[8], m[9]]));
      }
      // A dense UV overlay should still leave the channel colors readable at thumbnail size.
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
      // Weight both complete channel drawings, including their individual UV
      // transforms and crisp wire overlays. Add the premultiplied samples 1:1.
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
    refreshMaterialMaps(materialId) {
      if (materialId != null && String(group?.mat?.uniqueId) !== String(materialId)) {
        const index = groups.findIndex((item) => item.mat && String(item.mat.uniqueId) === String(materialId));
        if (index !== -1) {
          select.value = String(index);
          // Editing a material should keep the user's current zoom and pan.
          selectGroup();
        }
      }
      keepVisibleTextures();
      schedule();
    },
    setHDTextures(on) {
      if (hdTextures === Boolean(on)) return;
      hdTextures = Boolean(on);
      surfaces.clear();
      textures.clear();
      schedule();
    },
    setModes(committed, hovered = null) {
      mode = committed;
      hover = hovered;
      // Keep only the one or two channel surfaces visible in a 4K comparison.
      keepVisibleTextures();
      schedule();
    },
    fit,
    zoom,
    resize: schedule,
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
