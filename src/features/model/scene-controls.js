import './scene-details.css';
import { icon } from '../../shared/icons.js';
import { createUVView } from './uv-view.js';

const channels = [
  [
    ['pbr', '最终渲染', 'final'],
    ['raw', '原始渲染', 'cube'],
  ],
  [
    ['baseColor', '底色', 'base'],
    ['metallic', '金属感', 'metal'],
    ['roughness', '粗糙度', 'rough'],
    ['normal', '法线', 'normal'],
    ['ao', '遮挡', 'ao'],
    ['comeMask', 'ComeMask 遮罩', 'mask'],
  ],
  [
    ['matcap', '材质捕获', 'matcap'],
    ['uv', 'UV 检查器', 'checker'],
    ['wireframe', '线框', 'wire'],
    ['shapes', '形状', 'shapes'],
  ],
];
const $ = (id) => document.getElementById(id);

// 管理场景检查器及通道快捷控件。
export function createSceneControls() {
  const stage = $('stage'),
    rail = $('scene-tools'),
    nav = $('channel-rail'),
    toggle = $('scene-toggle');
  const uvPane = $('uv-pane'),
    modelPane = $('model-pane');
  const maskStatus = document.createElement('span');
  maskStatus.className = 'model-mask-status';
  maskStatus.setAttribute('role', 'status');
  modelPane.append(maskStatus);
  let viewer = null,
    uv = null,
    uvReady = false,
    enabled = false,
    layout = 'model',
    committed = 'pbr',
    hover = null;

  const anchor = $('scene-info-anchor'),
    panel = $('info-panel'),
    details = $('info-toggle'),
    tip = $('scene-tip');
  const numbers = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
  let hdTextures = true;
  let pendingMaterialId = null, maskHint = '';
  let tipOwner = null,
    tipPoint = null,
    tipTimer = 0;

  // 用键盘切换通道时，列表可能自动滚到鼠标下面。等鼠标真的挪动，再开始悬停对比。
  let keyboardNavigation = false,
    pointerX,
    pointerY;
  document.addEventListener(
    'keydown',
    () => {
      keyboardNavigation = true;
    },
    true,
  );
  document.addEventListener(
    'pointerdown',
    () => {
      keyboardNavigation = false;
    },
    true,
  );
  document.addEventListener(
    'pointermove',
    (e) => {
      if (e.clientX !== pointerX || e.clientY !== pointerY) keyboardNavigation = false;
      pointerX = e.clientX;
      pointerY = e.clientY;
    },
    true,
  );
  // 判断当前指针是否应触发通道预览。
  function acceptsHover(event) {
    return (
      event.pointerType !== 'touch' &&
      (!keyboardNavigation || event.clientX !== pointerX || event.clientY !== pointerY)
    );
  }

  // 把提示放到控件附近并避开视口边缘。
  function placeTip() {
    if (!tipOwner || tip.hidden) return;
    const stageRect = stage.getBoundingClientRect();
    const button = tipOwner.getBoundingClientRect();
    const x = (tipPoint?.x ?? button.right) - stageRect.left + 9;
    const y = (tipPoint?.y ?? button.top + button.height / 2) - stageRect.top + 12;
    const maxX = stage.clientWidth - tip.offsetWidth - 5;
    const maxY = stage.clientHeight - tip.offsetHeight - 5;
    tip.style.left = Math.max(5, Math.min(x, maxX)) + 'px';
    tip.style.top = Math.max(5, y <= maxY ? y : Math.min(maxY, y - tip.offsetHeight - 28)) + 'px';
  }
  // 隐藏提示并清理等待状态。
  function hideTip(owner) {
    if (owner && tipOwner !== owner) return;
    clearTimeout(tipTimer);
    tipOwner?.removeAttribute('aria-describedby');
    tipOwner = null;
    tipPoint = null;
    tip.hidden = true;
  }
  // 为控件绑定延迟显示的提示。
  function bindTip(button, label) {
    button.removeAttribute('title');
    // 生成并显示对应控件的提示。
    function show(event, keyboard = false) {
      if (!keyboard && !acceptsHover(event)) return;
      hideTip();
      tipOwner = button;
      tipPoint = keyboard ? null : { x: event.clientX, y: event.clientY };
      const paint = () => {
        tip.textContent = button.dataset.disabledReason || button.dataset.hint || label;
        tip.hidden = false;
        button.setAttribute('aria-describedby', tip.id);
        placeTip();
      };
      if (keyboard) paint();
      else tipTimer = setTimeout(paint, 220);
    }
    button.addEventListener('pointerenter', (e) => show(e));
    button.addEventListener('pointermove', (e) => {
      if (!acceptsHover(e)) return;
      if (tipOwner !== button) return show(e);
      tipPoint = { x: e.clientX, y: e.clientY };
      placeTip();
    });
    button.addEventListener('focus', (e) => {
      if (button.matches(':focus-visible')) show(e, true);
    });
    button.addEventListener('pointerleave', (e) => {
      if (acceptsHover(e)) hideTip(button);
    });
    button.addEventListener('blur', () => hideTip(button));
  }

  // 限制详情卡片高度以适合当前窗口。
  function limitCardHeight() {
    if (panel.hidden) return;
    const space = details.getBoundingClientRect().top - stage.getBoundingClientRect().top - 14;
    panel.style.maxHeight = Math.max(0, space) + 'px';
  }
  const edgeAngle = $('edge-angle'), edgeStatus = $('edge-angle-status');
  let appliedAngle = 'source', angleRequest = 0;
  edgeAngle.onchange = async () => {
    const request = ++angleRequest;
    const value = edgeAngle.value;
    const preview = viewer?.getEdgePreview();
    if (!preview) return;
    edgeAngle.setAttribute('aria-busy', 'true');
    edgeStatus.textContent = value === 'source' ? '' : '正在计算…';
    try {
      const count = await preview.set(value);
      if (request !== angleRequest) return;
      appliedAngle = value;
      edgeStatus.textContent = value === 'source' ? '' : count ? '已按 ' + value + '° 补充锐边' : '此角度下无需补充锐边';
      if (value !== 'source' && preview.skipped) edgeStatus.textContent += '（仅静态三角网格）';
    } catch (error) {
      if (request !== angleRequest || error.name === 'AbortError') return;
      edgeAngle.value = appliedAngle;
      edgeStatus.textContent = error.message;
    } finally {
      if (request === angleRequest) edgeAngle.removeAttribute('aria-busy');
    }
  };
  // 填充模型和网格的详细信息。
  function fillDetails() {
    const stats = viewer?.getStats();
    for (const node of panel.querySelectorAll('[data-stat]')) {
      const key = node.dataset.stat;
      const size = ['height', 'length', 'width'].includes(key);
      const value = size ? stats?.dimensions?.[key] : stats?.[key];
      const unit = size ? stats?.dimensions?.unit : '';
      node.textContent = Number.isFinite(value)
        ? numbers.format(value) + (unit === 'm' ? 'm' : unit ? ' ' + unit : '')
        : '—';
    }
  }
  // 切换详情卡片显示状态。
  function showDetails(show) {
    if (panel.hidden === !show) return;
    if (show) {
      document.dispatchEvent(new Event('prism:close-settings'));
      expanded(false);
      preview(null);
      fillDetails();
    }
    panel.hidden = !show;
    rail.classList.toggle('details-open', show);
    details.setAttribute('aria-expanded', String(show));
    details.setAttribute('aria-label', show ? '关闭详情' : '详情');
    details.replaceChildren(icon(show ? 'close' : 'info'));
    limitCardHeight();
  }
  // 关闭场景检查器中的弹出层。
  function closePopups() {
    hideTip();
    showDetails(false);
    document.dispatchEvent(new Event('prism:close-settings'));
  }
  bindTip(details, '详情');
  details.onclick = () => showDetails(panel.hidden);
  document.addEventListener('prism:close-details', () => {
    hideTip();
    showDetails(false);
  });
  document.addEventListener('pointerdown', (e) => {
    if (!anchor.contains(e.target)) showDetails(false);
    if (!rail.contains(e.target)) {
      expanded(false);
      hideTip();
    }
  });
  new ResizeObserver(() => {
    limitCardHeight();
    placeTip();
  }).observe(stage);

  // 更新当前材质的通道遮罩状态。
  function updateMaskStatus() {
    const message = enabled && (hover === 'comeMask' || committed === 'comeMask') ? maskHint : '';
    if (maskStatus.textContent !== message) maskStatus.textContent = message;
  }
  // 将选中与悬停通道同步到查看器。
  function applyModes() {
    viewer?.setRenderMode(committed);
    viewer?.setHoverMode(hover);
    if (uvReady && layout !== 'model') uv.setModes(committed, hover);
    updateMaskStatus();
  }
  // 临时预览鼠标指向的通道。
  function preview(mode) {
    const next = mode !== committed ? mode : null;
    if (hover === next) return;
    hover = next;
    viewer?.setHoverMode(hover);
    if (uvReady && layout !== 'model') uv.setModes(committed, hover);
    updateMaskStatus();
  }
  const modeButtons = [];
  // 选中指定通道并更新场景。
  function choose(mode) {
    committed = mode;
    hover = null;
    applyModes();
    for (const b of modeButtons) b.setAttribute('aria-pressed', String(b.dataset.render === mode));
  }
  for (const group of channels) {
    const container = document.createElement('div');
    container.className = 'channels';
    for (const [key, label, glyph] of group) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.render = key;
      b.setAttribute('aria-label', label);
      b.setAttribute('aria-pressed', String(key === committed));
      const span = document.createElement('span');
      span.className = 'channel-text';
      span.textContent = label;
      b.append(icon(glyph), span);
      b.onpointerenter = (e) => {
        if (acceptsHover(e) && b.getAttribute('aria-disabled') !== 'true') preview(key);
      };
      b.onpointerleave = (e) => {
        if (acceptsHover(e)) preview(null);
      };
      b.onfocus = () => {
        if (b.matches(':focus-visible') && b.getAttribute('aria-disabled') !== 'true') preview(key);
      };
      b.onblur = () => preview(null);
      b.onclick = () => {
        if (b.getAttribute('aria-disabled') !== 'true') choose(key);
      };
      bindTip(b, label);
      modeButtons.push(b);
      container.append(b);
    }
    $('channel-list').append(container);
  }
  // 按当前面板状态调整布局。
  function setLayout(next) {
    layout = next;
    stage.dataset.layout = layout;
    uvPane.hidden = layout === 'model';
    modelPane.hidden = layout === 'uv';
    for (const b of nav.querySelectorAll('[data-layout-mode]'))
      b.setAttribute('aria-pressed', String(b.dataset.layoutMode === layout));
    if (viewer && layout !== 'model') {
      if (!uv) uv = createUVView({
        canvas: $('uv-canvas'), select: $('uv-select'), status: $('uv-status'), getViewer: () => viewer,
      });
      if (!uvReady) {
        uv.setHDTextures(hdTextures);
        uv.setMeshes(viewer.getInspectableEntries());
        if (pendingMaterialId != null) uv.refreshMaterialMaps(pendingMaterialId);
        uvReady = true;
      }
      uv.setModes(committed, hover);
      uv.resize();
    }
    if (viewer && layout !== 'uv') viewer.resize();
  }
  for (const b of nav.querySelectorAll('[data-layout-mode]')) {
    bindTip(b, b.getAttribute('aria-label'));
    b.onclick = () => setLayout(b.dataset.layoutMode);
  }
  // 切换通道工具栏的展开状态。
  function expanded(on) {
    rail.classList.toggle('expanded', on);
  }
  // 从工具栏外移入信息按钮时，工具栏不会展开。
  // 按钮的扩展命中区让已展开的工具栏在鼠标跨过 8 像素间隙时保持打开。
  nav.onpointerenter = (e) => {
    if (e.pointerType !== 'touch' && panel.hidden) expanded(true);
  };
  nav.onpointerleave = (e) => {
    if (!anchor.contains(e.relatedTarget) && !nav.querySelector(':focus-visible')) expanded(false);
    preview(null);
  };
  anchor.onpointerleave = (e) => {
    if (!nav.contains(e.relatedTarget) && !nav.querySelector(':focus-visible')) expanded(false);
  };
  nav.onpointerdown = () => {
    showDetails(false);
    expanded(true);
  };
  nav.onfocusin = (e) => {
    if (e.target.matches(':focus-visible') && panel.hidden) expanded(true);
  };
  nav.onfocusout = (e) => {
    if (!nav.contains(e.relatedTarget) && !anchor.contains(e.relatedTarget) && !nav.matches(':hover'))
      expanded(false);
  };
  // 连接场景检查列表与当前预览。
  function inspect(on) {
    enabled = !!viewer && on;
    toggle.setAttribute('aria-pressed', String(enabled));
    toggle.title = enabled ? '关闭场景查看器' : '打开场景查看器';
    toggle.setAttribute('aria-label', toggle.title);
    rail.hidden = !enabled;
    closePopups();
    expanded(false);
    choose('pbr');
    setLayout('model');
  }
  // 刷新检查器使用的材质贴图。
  function refreshMaterialMaps(materialId) {
    if (materialId != null) pendingMaterialId = materialId;
    if (uvReady) uv.refreshMaterialMaps(materialId);
    let hasMask = false, missingMask = false, missingUV = false;
    for (const { mesh, material } of viewer?.getInspectableEntries() || []) {
      const geometry = mesh.sourceMesh || mesh;
      const check = (mat) => {
        if (mat && viewer.getMaterialMask(mat).texture) {
          hasMask = true;
          if (!geometry.isVerticesDataPresent('uv')) missingUV = true;
        } else missingMask = true;
      };
      if (material?.subMaterials) {
        for (const sub of geometry.subMeshes || []) check(material.subMaterials[sub.materialIndex]);
      } else check(material);
    }
    maskHint = !hasMask ? '尚未指定 ComeMask 遮罩，可在材质面板中添加'
      : missingUV ? '缺少 UV 的网格显示原材质'
      : missingMask ? '未指定 ComeMask 的材质显示原材质' : '';
    const button = modeButtons.find((b) => b.dataset.render === 'comeMask');
    button.dataset.hint = maskHint;
    if (maskHint) button.setAttribute('aria-description', maskHint);
    else button.removeAttribute('aria-description');
    if (tipOwner === button && !tip.hidden) tip.textContent = maskHint || button.getAttribute('aria-label');
    updateMaskStatus();
    if (!panel.hidden) fillDetails();
  }
  toggle.onclick = () => inspect(!enabled);
  document.addEventListener('keydown', (e) => {
    if (
      e.key !== 'Escape' ||
      e.defaultPrevented ||
      !$('settings').hidden ||
      document.querySelector('dialog[open]')
    )
      return;
    if (!panel.hidden) {
      showDetails(false);
      details.focus();
      hideTip();
      e.preventDefault();
    } else if (!tip.hidden) {
      hideTip();
      e.preventDefault();
    } else if (enabled && !document.fullscreenElement) {
      inspect(false);
      toggle.focus();
      e.preventDefault();
    }
  });
  return {
    // 接入新资产并更新检查器。
    asset(next) {
      if (uvReady) {
        uv.setMeshes([]);
        uvReady = false;
      }
      viewer = next;
      angleRequest++;
      edgeAngle.value = appliedAngle = 'source';
      edgeStatus.textContent = '';
      edgeAngle.removeAttribute('aria-busy');
      $('edge-controls').hidden = !viewer?.getEdgePreview();
      pendingMaterialId = null;
      toggle.disabled = !viewer;
      const shapes = modeButtons.find((b) => b.dataset.render === 'shapes');
      const geometries = viewer?.getStats().geometries ?? 0;
      const disabled = geometries <= 1;
      shapes.setAttribute('aria-disabled', String(disabled));
      if (disabled) {
        const reason =
          geometries === 1 ? '由于此模型只有一个几何体，因此已禁用几何体检查' : '当前资产没有可检查的几何体';
        shapes.dataset.disabledReason = reason;
        shapes.setAttribute('aria-description', reason);
      } else {
        delete shapes.dataset.disabledReason;
        shapes.removeAttribute('aria-description');
      }
      inspect(false);
      refreshMaterialMaps();
    },
    refreshMaterialMaps,
    // 同步资产中可检查的材质。
    refreshAssetMaterials() {
      if (uvReady) uv.setMeshes(viewer.getInspectableEntries(), true);
      refreshMaterialMaps();
    },
    // 刷新当前材质通道的强度显示。
    refreshMaterialStrength() { if (uvReady && layout !== 'model') uv.resize(); },
    // 从外部控件切换检查通道。
    showChannel(mode, materialId) {
      if (!viewer) return;
      const button = modeButtons.find((b) => b.dataset.render === mode);
      if (!button || button.getAttribute('aria-disabled') === 'true') return;
      if (!enabled) inspect(true);
      refreshMaterialMaps(materialId);
      choose(mode);
    },
    // 同步三维和 UV 预览的贴图画质。
    setHDTextures(on) {
      hdTextures = Boolean(on);
      uv?.setHDTextures(hdTextures);
    },
    // 将 UV 图框调整到可视区域。
    fitUV() {
      if (layout !== 'model') uv?.fit();
    },
    closePopups,
  };
}
