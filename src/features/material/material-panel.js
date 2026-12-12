import './material-panel.css';
import { icon } from '../../shared/icons.js';
import { isTextureFile, materialStrengthLimits } from './materials.js';
import { createTextureSource } from './texture-source.js';
import { channelSurface, describe, readTexture } from '../../shared/texture-inspection.js';
import { createSurfaceControls } from './surface-controls.js';
import { createMorphPanel } from '../model/morph-panel.js';
import { createAnimationPanel } from '../model/animation-panel.js';
import { createLightingPanel } from '../model/lighting-panel.js';
import { createTransformPanel } from '../model/transform-panel.js';

const slots = {
  baseColor: '底色', metallic: '金属感', roughness: '粗糙度',
  normal: '法线', ao: '遮挡', emissive: '自发光', comeMask: 'ComeMask',
};
const missingMapHint = {
  normal: '指定法线贴图后可调整法线强度',
  ao: '指定遮挡贴图或分配 ComeMask 遮挡通道后可调整强度',
};
const channels = ['rgb', 'r', 'g', 'b', 'a'];
const presets = {
  hdrp: { metallic: 'r', ao: 'g', roughness: 'a', smoothness: true },
  metal: { metallic: 'r', ao: '', roughness: 'a', smoothness: true },
  inspect: { metallic: '', ao: '', roughness: '', smoothness: false },
};
const $ = id => document.getElementById(id);

// 创建带图标和提示的面板按钮。
function button(label, glyph, className) {
  const el = document.createElement('button');
  el.type = 'button';
  el.title = label;
  el.setAttribute('aria-label', label);
  el.className = className;
  if (glyph) el.append(icon(glyph));
  return el;
}

// 连接材质面板与查看器的编辑操作。
export function createMaterialPanel(controls, onLightingChange, onAnimationToggle, onAnimationImport) {
  const toggle = $('maps-toggle'), panel = $('maps-panel'), materialSelect = $('maps-material');
  const materialContent = $('maps-material-content'), materialState = $('maps-material-state');
  const morph = createMorphPanel($('morph-panel'));
  const animation = createAnimationPanel($('animation-panel'), onAnimationToggle, onAnimationImport);
  const tabs = [...panel.querySelectorAll('[role="tab"]')];
  const panes = tabs.map(tab => $(tab.getAttribute('aria-controls')));
  const transformTab = tabs.indexOf($('transform-tab')), materialTab = tabs.indexOf($('maps-title'));
  const lightingTab = tabs.indexOf($('lighting-tab'));
  const renderFace = $('maps-render-face');
  const dialog = $('map-source'), message = $('maps-feedback');
  const history = new WeakMap(), rows = new Map();
  const previews = new WeakMap();
  let viewer = null, sceneViewer = null, asset = null, generation = 0, activeId = '', materials = [];
  const lighting = createLightingPanel($('lighting-panel'), patch => {
    if (!sceneViewer) return;
    sceneViewer.setLighting(patch);
    if (['environment', 'ambientIntensity', 'ambientColor', 'directIntensity', 'directColor'].some(key => key in patch))
      onLightingChange();
    refreshLighting();
  });
  // 使用当前灯光状态刷新灯光面板。
  function refreshLighting() {
    lighting.refresh(sceneViewer?.getLighting() ?? null);
  }
  const routingInputs = [...$('mask-routing').querySelectorAll('[data-route]')];
  for (const el of routingInputs) {
    el.append(new Option('不使用', ''), ...channels.slice(1).map(c => new Option(c.toUpperCase(), c)));
  }
  let busy = false, loadingSlot = '', assignment = null;
  let activeTab = materialTab;
  let previousTab = materialTab;
  const transform = createTransformPanel(controls, enabled => {
    if (enabled) {
      previousTab = activeTab;
      showTab(transformTab);
    } else if (activeTab === transformTab) showTab(previousTab);
  });
  const current = () => materials.find(m => m.id === activeId);
  // 切换检查器的选项卡。
  function showTab(index) {
    activeTab = index;
    for (const [position, tab] of tabs.entries()) {
      const selected = index === position;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      panes[position].hidden = !selected;
    }
    panel.scrollTop = 0;
    if (index === materialTab) refresh();
    if (index === lightingTab) refreshLighting();
  }
  for (const [index, tab] of tabs.entries()) {
    tab.onclick = () => showTab(index);
    tab.onkeydown = event => {
      const { key } = event;
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
      event.preventDefault();
      const offset = key === 'ArrowLeft' ? -1 : 1;
      const visible = tabs.filter(item => !item.hidden);
      const next = key === 'Home' ? visible[0] : key === 'End' ? visible.at(-1)
        : visible[(visible.indexOf(tab) + offset + visible.length) % visible.length];
      showTab(tabs.indexOf(next));
      next.focus();
    };
  }
  const surfaceControls = createSurfaceControls({
    // 把底色输入写入当前材质。
    changeColor(hex) {
      const target = current();
      if (!target || busy) return;
      viewer.setMaterialBaseColor(target.id, hex);
      savedState(target).baseColor = hex;
      controls.refreshMaterialMaps(target.id);
    },
    // 更新当前材质的底色透明度。
    changeAlpha(alpha) {
      const target = current();
      if (!target || busy) return;
      viewer.setMaterialBaseAlpha(target.id, alpha);
      savedState(target).baseAlpha = alpha;
    },
    // 提交当前材质的混合和裁切设置。
    changeSurface(patch) {
      const target = current();
      if (!target || busy) return;
      viewer.setMaterialSurface(target.id, patch);
      const saved = savedState(target);
      saved.surface = { ...saved.surface, ...patch };
      return viewer.getMaterialSurface(target.id);
    },
  });
  const emissionField = document.createElement('div');
  emissionField.className = 'map-color';
  const emissionLabel = document.createElement('label');
  const emissionColor = document.createElement('input');
  emissionColor.type = 'color';
  emissionColor.id = 'map-emissive-color';
  emissionColor.value = '#000000';
  emissionColor.setAttribute('aria-label', '自发光颜色');
  emissionLabel.textContent = '颜色';
  emissionLabel.htmlFor = emissionColor.id;
  emissionField.append(emissionLabel, emissionColor);
  emissionColor.oninput = () => {
    const target = current();
    if (!target || busy) return;
    viewer.setMaterialEmissiveColor(target.id, emissionColor.value);
    savedState(target).emissiveColor = emissionColor.value;
    emissionColor.title = emissionColor.value.toUpperCase();
  };

  // 切换材质检查面板的展开状态。
  function setOpen(open, focus = false) {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.title = open ? '收起检查器' : '展开检查器';
    toggle.setAttribute('aria-label', toggle.title);
    if (open) {
      document.dispatchEvent(new Event('prism:close-settings'));
      refresh();
    }
    if (focus) (open ? $('maps-close') : toggle).focus();
  }
  // 获取用于识别当前材质的键。
  function materialKey(material) {
    const index = materials.findIndex(m => m.id === material.id);
    return JSON.stringify([index, asset.set || asset.kind === 'material' ? '' : material.name]);
  }
  // 查询指定材质保存的编辑状态。
  function savedState(material) {
    if (!history.has(asset)) history.set(asset, new Map());
    const states = history.get(asset), key = materialKey(material);
    if (!states.has(key)) states.set(key, { files: new Map(), strengths: new Map(), maskChannel: 'rgb' });
    return states.get(key);
  }
  // 生成通道强度的滑条与数值框。
  function createStrength(slot, label) {
    const field = document.createElement('div'), caption = document.createElement('span');
    const input = document.createElement('input'), value = document.createElement('input');
    const max = materialStrengthLimits[slot];
    let strength = 1, initial = 1;
    field.className = 'map-strength';
    caption.textContent = '强度';
    input.type = 'range';
    input.min = '0';
    input.max = String(max);
    input.step = '0.01';
    input.dataset.strength = slot;
    input.setAttribute('aria-label', label + '强度');
    value.type = 'number';
    value.min = input.min;
    value.max = input.max;
    value.step = 'any';
    value.inputMode = 'decimal';
    value.dataset.strengthValue = slot;
    value.setAttribute('aria-label', label + '强度数值');

    // 同步滑条轨道的显示。
    function updateTrack() {
      input.value = String(strength);
      input.style.setProperty('--strength-fill', (input.valueAsNumber / max * 100) + '%');
    }
    // 应用当前输入的强度值。
    function apply(next) {
      const target = current();
      if (!target || input.disabled || next === strength) return;
      viewer.setMaterialStrength(target.id, slot, next);
      savedState(target).strengths.set(slot, next);
      strength = next;
      updateTrack();
    }
    // 提交已确认的强度输入。
    function commit() {
      const next = value.valueAsNumber;
      if (Number.isFinite(next)) apply(Math.max(0, Math.min(max, next)));
      value.value = String(strength);
      controls.refreshMaterialStrength();
    }
    input.oninput = () => {
      apply(input.valueAsNumber);
      value.value = String(strength);
    };
    input.onchange = () => controls.refreshMaterialStrength();
    value.onfocus = () => { initial = strength; };
    value.oninput = () => {
      if (Number.isFinite(value.valueAsNumber) && value.validity.valid) apply(value.valueAsNumber);
    };
    value.onchange = value.onblur = commit;
    value.onkeydown = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        apply(initial);
        value.value = String(strength);
        value.blur();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        value.blur();
      }
    };
    field.append(caption, input, value);
    return {
      field,
      // 同步强度输入与当前材质。
      refresh(map, reason) {
        strength = map.strength;
        value.value = String(strength);
        updateTrack();
        input.disabled = value.disabled = Boolean(reason);
        for (const control of [input, value]) {
          if (reason) control.setAttribute('aria-description', reason);
          else control.removeAttribute('aria-description');
        }
        field.title = reason;
      }
    };
  }
  // 重绘对应贴图通道的缩略图。
  function refreshThumbnail(slot, row, materialId) {
    const material = viewer.getEditableMaterial(materialId);
    const desc = describe(material, slot, viewer);
    const texture = desc.texture;
    const channel = desc.channel;
    if (!texture || !texture.isReady()) {
      row.previewJob = null;
      row.thumbnail.hidden = true;
      return;
    }
    const key = [channel, desc.inverted].join(':');
    if (!previews.has(texture)) previews.set(texture, new Map());
    const images = previews.get(texture);
    if (!images.has(key)) {
      images.set(key, readTexture(texture, 48).then(pixels => {
        const image = channelSurface(pixels, { rawRGB: channel == null, channel, inverted: desc.inverted, factor: 1 });
        if (!texture.invertY) return image.toDataURL();
        const upright = document.createElement('canvas');
        upright.width = image.width;
        upright.height = image.height;
        const ctx = upright.getContext('2d');
        ctx.translate(0, image.height);
        ctx.scale(1, -1);
        ctx.drawImage(image, 0, 0);
        return upright.toDataURL();
      }).catch(() => null));
    }
    const job = images.get(key);
    if (row.previewJob === job) return;
    row.previewJob = job;
    row.thumbnail.hidden = true;
    void job.then(url => {
      if (row.previewJob !== job || !url) return;
      row.thumbnail.src = url;
      row.thumbnail.hidden = false;
    });
  }
  // 按所选材质刷新面板内容。
  function refresh() {
    materials = viewer?.getEditableMaterials() || [];
    materialSelect.disabled = busy;
    const material = current();
    renderFace.disabled = busy || !material;
    emissionColor.disabled = busy || !material;
    if (!material) return;
    emissionColor.value = viewer.getMaterialEmissiveColor(material.id);
    emissionColor.title = emissionColor.value.toUpperCase();
    renderFace.value = viewer.getMaterialRenderFace(material.id);
    surfaceControls.refresh(viewer.getMaterialBaseColor(material.id), viewer.getMaterialBaseAlpha(material.id),
      viewer.getMaterialSurface(material.id), busy);
    const mask = material.slots.comeMask;
    for (const [slot, row] of rows) {
      const map = material.slots[slot];
      const name = map?.name || '';
      const loading = slot === loadingSlot;
      row.name.textContent = loading ? '加载中…' : name || '未指定';
      row.browse.title = loading ? '加载中…' : name || row.browse.getAttribute('aria-label');
      row.browse.toggleAttribute('data-loading', loading);
      row.browse.dataset.assigned = String(Boolean(name));
      if (slot !== 'emissive') row.show.disabled = busy || (slot === 'comeMask' && !name);
      row.browse.disabled = busy;
      row.reset.hidden = !map?.overridden;
      row.reset.disabled = busy;
      if (!panel.hidden && activeTab === materialTab) refreshThumbnail(slot, row, material.id);
      if (row.strength) {
        row.strength.refresh(map, busy ? '正在更新材质' : map.canAdjustStrength ? '' : missingMapHint[slot]);
      }
    }
    $('mask-channels').hidden = $('mask-routing').hidden = !mask?.name;
    const routing = material.maskRouting || presets.hdrp;
    const matched = Object.entries(presets).find(([,p]) => Object.keys(p).every(k => p[k] === routing[k]));
    $('mask-preset').value = matched?.[0] || 'custom';
    for (const el of routingInputs) el.value = routing[el.dataset.route];
    $('mask-surface-type').value = routing.smoothness ? 'smoothness' : 'roughness';
    $('mask-routing').disabled = busy;
    for (const b of $('mask-channels').children) {
      b.disabled = busy;
      b.setAttribute('aria-pressed', String(b.dataset.channel === (material.maskChannel || 'rgb').toLowerCase()));
    }
  }
  // 为通道读取并绑定指定贴图。
  async function assign(slot, selection) {
    const target = current();
    if (!target || busy) return;
    const id = generation;
    const request = new AbortController();
    const selectFile = typeof selection === 'function';
    assignment = request;
    loadingSlot = selection ? slot : '';
    busy = true;
    message.textContent = '';
    refresh();
    try {
      const file = selectFile ? await selection(request.signal) : selection;
      if (id !== generation || (selectFile && !file)) return;
      if (file && !isTextureFile(file)) throw new Error('请选择 PNG、JPEG、WebP、AVIF、BMP 或 GIF 图像。');
      const changed = await viewer.setMaterialMap(target.id, slot, file);
      if (id !== generation) return;
      const saved = savedState(target);
      if (file) saved.files.set(slot, file);
      else saved.files.delete(slot);
      if (changed) controls.refreshMaterialMaps(target.id);
      message.textContent = file ? '' : '已恢复原贴图设置';
    } catch (error) {
      if (id === generation) message.textContent = error.message || '贴图读取失败';
    } finally {
      if (id === generation) {
        busy = false;
        assignment = null;
        loadingSlot = '';
        refresh();
      }
    }
  }
  // 把贴图分量映射应用到材质。
  async function applyRouting(routing) {
    const material = current();
    if (!material || busy) return;
    const id = generation;
    busy = true;
    message.textContent = '';
    refresh();
    try {
      await viewer.setMaskRouting(material.id, routing);
      if (id !== generation) return;
      savedState(material).routing = { ...routing };
      controls.refreshMaterialMaps(material.id);
    } catch (error) {
      if (id === generation) message.textContent = error.message || '通道分配失败';
    } finally {
      if (id === generation) { busy = false; refresh(); }
    }
  }
  $('mask-preset').onchange = e => {
    const preset = presets[e.target.value];
    if (preset) void applyRouting({ ...preset });
  };
  // 响应用户对通道分量的修改。
  function changeRouting() {
    const routing = Object.fromEntries(routingInputs.map(el => [el.dataset.route, el.value]));
    routing.smoothness = $('mask-surface-type').value === 'smoothness';
    void applyRouting(routing);
  }
  for (const el of routingInputs) el.onchange = changeRouting;
  $('mask-surface-type').onchange = changeRouting;
  const source = createTextureSource((slot, selection) => { void assign(slot, selection); });
  for (const [slot, label] of Object.entries(slots)) {
    const row = document.createElement('div');
    row.className = 'map-slot';
    row.dataset.slot = slot;
    const inspectable = slot !== 'emissive';
    const show = inspectable ? button('查看' + label, null, 'map-slot-main') : document.createElement('span');
    show.className = 'map-slot-main';
    const frame = document.createElement('span');
    frame.className = 'map-thumbnail-frame';
    const thumbnail = document.createElement('img');
    thumbnail.className = 'map-thumbnail';
    thumbnail.alt = '';
    thumbnail.hidden = true;
    const title = document.createElement('span'), name = document.createElement('span');
    name.setAttribute('aria-live', 'polite');
    title.textContent = label;
    frame.append(thumbnail);
    show.append(frame, title);
    if (inspectable) show.onclick = () => controls.showChannel(slot, activeId);
    const browse = button('指定' + label + '贴图', 'folder', 'map-texture-field');
    browse.prepend(name);
    browse.dataset.action = 'assign';
    browse.onclick = () => source.open(asset, slot, label);
    const reset = button('恢复' + label + '原贴图', 'close', 'map-action');
    reset.dataset.action = 'restore';
    reset.onclick = () => void assign(slot, null);
    const heading = document.createElement('div');
    heading.className = 'map-slot-heading';
    heading.append(show, browse, reset);
    row.append(heading);
    if (slot === 'baseColor') row.append(surfaceControls.colorField);
    if (slot === 'emissive') row.append(emissionField);
    const strength = Object.hasOwn(materialStrengthLimits, slot) ? createStrength(slot, label) : null;
    if (strength) row.append(strength.field);
    $('maps-slots').append(row);
    rows.set(slot, { show, name, browse, reset, strength, thumbnail, previewJob: null });
    row.ondragover = e => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault(); e.stopPropagation();
      row.dataset.drop = 'true';
    };
    row.ondragleave = e => { if (!row.contains(e.relatedTarget)) delete row.dataset.drop; };
    row.ondrop = e => {
      e.preventDefault(); e.stopPropagation();
      delete row.dataset.drop;
      $('stage').classList.remove('dragging');
      if (e.dataTransfer.files.length === 1) void assign(slot, e.dataTransfer.files[0]);
      else message.textContent = '每个通道请拖入一张贴图。';
    };
  }
  // 拖放到编辑器内的文件只用于编辑，避免替换舞台上的模型。
  for (const el of [panel, dialog]) {
    for (const type of ['dragover','drop']) el.addEventListener(type, e => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault(); e.stopPropagation();
      $('stage').classList.remove('dragging');
    });
  }
  for (const channel of channels) {
    const b = document.createElement('button');
    b.textContent = channel.toUpperCase();
    b.dataset.channel = channel;
    b.setAttribute('aria-label', '查看 ComeMask ' + b.textContent);
    b.onclick = () => {
      const material = current();
      if (!material) return;
      viewer.setMaskChannel(material.id, channel);
      savedState(material).maskChannel = channel;
      controls.showChannel('comeMask', material.id);
      refresh();
    };
    $('mask-channels').append(b);
  }
  materialSelect.onchange = () => {
    activeId = materialSelect.value;
    message.textContent = '';
    viewer?.flashMaterial(activeId);
    controls.refreshMaterialMaps(activeId);
    refresh();
  };
  renderFace.onchange = () => {
    const material = current();
    if (!material || busy) return;
    viewer.setMaterialRenderFace(material.id, renderFace.value);
    savedState(material).renderFace = renderFace.value;
  };
  // 解除面板与当前场景的绑定。
  function detach() {
    generation++;
    assignment?.abort();
    assignment = null;
    loadingSlot = '';
    source.clear();
    for (const row of rows.values()) row.previewJob = null;
    setOpen(false);
    toggle.hidden = true;
    viewer = sceneViewer = asset = null;
    materials = [];
    busy = false;
    activeId = '';
    message.textContent = '';
    materialState.textContent = '正在准备材质…';
    materialState.hidden = false;
    materialContent.hidden = true;
    morph.clear();
    animation.clear();
    transform.attach(null);
    tabs[transformTab].hidden = true;
    refreshLighting();
    showTab(materialTab);
  }
  // 接入模型预览及其可编辑材质。
  function attachModel(next, nextAsset) {
    // 白模一出来就能调形态键，贴图在后台继续加载。
    sceneViewer = next;
    const model = nextAsset.kind === 'model';
    transform.attach(model ? next : null);
    tabs[transformTab].hidden = !model;
    showTab(materialTab);
    morph.attach(next);
    animation.attach(next, nextAsset);
    toggle.hidden = false;
  }
  // 打开灯光设置面板。
  function openLighting() {
    if (!sceneViewer) return;
    showTab(lightingTab);
    tabs[lightingTab].focus();
  }
  // 根据预览内容挂载材质面板。
  async function attach(next, nextAsset) {
    const id = generation;
    viewer = next;
    asset = nextAsset;
    materials = viewer.getEditableMaterials();
    for (const material of materials) {
      const saved = history.get(asset)?.get(materialKey(material));
      if (!saved) continue;
      for (const [slot, file] of saved.files) {
        await next.setMaterialMap(material.id, slot, file);
        if (generation !== id) return;
      }
      if (saved.routing) {
        await next.setMaskRouting(material.id, saved.routing);
        if (generation !== id) return;
      }
      if (saved.maskChannel !== 'rgb') next.setMaskChannel(material.id, saved.maskChannel);
      if (saved.baseColor) next.setMaterialBaseColor(material.id, saved.baseColor);
      if (saved.emissiveColor) next.setMaterialEmissiveColor(material.id, saved.emissiveColor);
      if (saved.baseAlpha !== undefined) next.setMaterialBaseAlpha(material.id, saved.baseAlpha);
      if (saved.surface) next.setMaterialSurface(material.id, saved.surface);
      if (saved.renderFace) next.setMaterialRenderFace(material.id, saved.renderFace);
      for (const [slot, strength] of saved.strengths) {
        next.setMaterialStrength(material.id, slot, strength);
      }
    }
    activeId = materials[0]?.id || '';
    materialSelect.replaceChildren(...materials.map((m,i) => new Option(m.name || '材质 ' + (i+1), m.id)));
    materialState.hidden = Boolean(materials.length);
    materialState.textContent = '当前场景没有可编辑的材质。';
    materialContent.hidden = !materials.length;
    refresh();
  }
  return { setOpen, attachModel, attach, detach, openLighting, refreshLighting, refreshAnimation: animation.refresh };
}

