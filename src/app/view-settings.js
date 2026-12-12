import './view-settings.css';

// 连接视图设置菜单与当前预览。
export function createViewSettings({ getViewer, controls, resetImage, onFullscreenError }) {
  const $ = (id) => document.getElementById(id);
  const stage = $('stage');
  const menu = $('settings');
  const trigger = $('settings-toggle');
  const nav = $('nav-menu');
  const navButton = $('nav-mode');
  const help = $('help-center');
  const rotate = $('auto-rotate'), turn = $('turn');
  const hd = $('hd-textures');
  const skeleton = $('show-skeleton');
  const choices = [...nav.querySelectorAll('[data-navigation]')];
  let navigation = 'orbit';
  let autoRotate = false;
  let highDefinition = true;
  let showSkeleton = false;
  let closeNavTimer;
  const list = $('settings-list');
  const compactMenu = () => stage.clientWidth < 540;

  // 按可用空间定位设置菜单。
  function placeMenu() {
    if (menu.hidden) return;
    const compact = compactMenu();
    menu.dataset.compact = String(compact);
    if (!nav.hidden && !compact) {
      const row = navButton.getBoundingClientRect().top - menu.getBoundingClientRect().top;
      const top = Math.min(list.offsetHeight - nav.offsetHeight, row - 4);
      menu.style.setProperty('--flyout-top', Math.max(0, top) + 'px');
    }
  }
  new ResizeObserver(placeMenu).observe(stage);
  list.addEventListener('scroll', placeMenu, {passive:true});

  // 切换导航子菜单的显示状态。
  function showNavigation(open, focus = false) {
    clearTimeout(closeNavTimer);
    nav.hidden = !open;
    navButton.setAttribute('aria-expanded', String(open));
    placeMenu();
    if (open && focus) choices.find((b) => b.dataset.navigation === navigation).focus();
  }
  // 切换设置菜单的显示状态。
  function showMenu(open, returnFocus = false) {
    showNavigation(false);
    menu.hidden = !open;
    placeMenu();
    trigger.setAttribute('aria-expanded', String(open));
    if (returnFocus) trigger.focus();
  }
  // 显示帮助对话框。
  function showHelp() {
    showMenu(false);
    if (!help.open) help.showModal();
  }
  // 同步自动旋转按钮状态。
  function syncRotation(viewer = getViewer()) {
    // 第一人称下暂停，回到盘旋导航时沿用之前的选择。
    const available = !navButton.disabled && navigation === 'orbit';
    const active = available && autoRotate;
    rotate.disabled = turn.disabled = !available;
    rotate.title = turn.title = navButton.disabled ? '请先打开三维预览'
      : available ? '自动旋转' : autoRotate ? '切回盘旋导航后将继续自动旋转' : '自动旋转仅适用于盘旋导航';
    rotate.setAttribute('aria-checked', String(active));
    turn.setAttribute('aria-pressed', String(active));
    viewer?.setAutoRotate(active);
  }
  function updateHint() {
    const surface = stage.dataset.surface;
    $('navigation-hint').textContent = surface === 'image' || (surface === '3d' && stage.dataset.layout === 'uv')
      ? '拖动平移　 滚轮缩放　 空格复位'
      : surface === 'audio' ? '拖动波形定位　 ← → 微调　 空格播放 / 暂停'
      : surface !== '3d' ? '' : navigation === 'orbit'
        ? '左键旋转　 右键平移　 滚轮缩放　 F 聚焦　 空格复位'
        : '拖动环顾　 WASD 移动　 Shift 加速　 滚轮调速';
  }
  new MutationObserver(updateHint).observe(stage, { attributes: true, attributeFilter: ['data-layout', 'data-surface'] });
  // 切换导航模式并将选择应用到查看器。
  function chooseNavigation(mode) {
    if (navButton.disabled) return;
    getViewer()?.setNavigationMode(mode);
    navigation = mode;
    updateHint();
    syncRotation();
    for (const choice of choices)
      choice.setAttribute('aria-checked', String(choice.dataset.navigation === mode));
    $('viewport').setAttribute('aria-label', mode === 'orbit'
      ? '三维模型，拖动旋转，滚轮缩放'
      : '三维模型，拖动环顾，W、A、S、D 或方向键移动，滚轮调节速度');
    showMenu(false);
    $(stage.dataset.layout === 'uv' ? 'uv-canvas' : 'viewport').focus({ preventScroll: true });
  }
  // 重新取景以适配当前内容。
  function frameView(selection) {
    if (stage.dataset.surface === 'image') return resetImage();
    if (stage.dataset.surface !== '3d') return;
    if (stage.dataset.layout !== 'uv') {
      if (selection) getViewer()?.focusSelection();
      else getViewer()?.resetCamera();
    }
    controls.fitUV();
  }
  // 请求或退出全屏。
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await stage.requestFullscreen();
    } catch {
      onFullscreenError();
    }
  }
  // 把当前设置应用到新查看器。
  function applyTo(viewer) {
    viewer.setNavigationMode(navigation);
    syncRotation(viewer);
    viewer.setHDTextures(highDefinition);
    const stats = viewer.getStats();
    skeleton.hidden = !stats?.hasSkeleton;
    const visible = !skeleton.hidden && (stats.skeletonOnly || showSkeleton);
    skeleton.setAttribute('aria-checked', String(visible));
    viewer.setSkeletonVisible(visible);
  }
  // 更新设置菜单所对应的预览区域。
  function setSurface(mode) {
    const model = mode === '3d';
    navButton.disabled = !model;
    hd.disabled = !model;
    skeleton.hidden = true;
    const frameable = model || mode === 'image';
    $('focus-selected').disabled = !frameable;
    $('reset-camera').disabled = !frameable;
    if (!model) {
      syncRotation();
      showNavigation(false);
    }
  }

  trigger.onclick = (e) => {
    showMenu(menu.hidden);
    if (!menu.hidden && e.detail === 0) $('menu-fullscreen').focus();
  };
  trigger.setAttribute('aria-controls', 'settings');
  for (const b of list.querySelectorAll('button')) {
    b.onpointerenter = e => {
      if (e.pointerType === 'touch' || compactMenu()) return;
      clearTimeout(closeNavTimer);
      if (b === navButton && !b.disabled) showNavigation(true);
      else if (!nav.hidden) closeNavTimer = setTimeout(() => showNavigation(false), 230);
    };
  }
  // 为斜向移入子菜单的鼠标留出足够时间。
  nav.onpointerenter = nav.onfocusin = () => clearTimeout(closeNavTimer);
  navButton.onclick = e => showNavigation(true, e.detail === 0 || compactMenu());
  $('nav-back').onclick = () => {
    showNavigation(false);
    navButton.focus();
  };
  for (const b of choices) b.onclick = () => chooseNavigation(b.dataset.navigation);
  rotate.onclick = turn.onclick = () => {
    autoRotate = !autoRotate;
    syncRotation();
  };
  hd.onclick = () => {
    highDefinition = !highDefinition;
    getViewer()?.setHDTextures(highDefinition);
    controls.setHDTextures(highDefinition);
    hd.setAttribute('aria-checked', String(highDefinition));
  };
  skeleton.onclick = () => {
    const viewer = getViewer();
    const visible = skeleton.getAttribute('aria-checked') !== 'true';
    if (!viewer?.getStats()?.skeletonOnly) showSkeleton = visible;
    skeleton.setAttribute('aria-checked', String(visible));
    viewer?.setSkeletonVisible(visible);
  };
  $('fullscreen').onclick = $('menu-fullscreen').onclick = () => {
    showMenu(false);
    toggleFullscreen();
  };
  document.addEventListener('fullscreenchange', () => {
    const label = document.fullscreenElement ? '退出全屏模式' : '切换至全屏模式';
    $('menu-fullscreen').querySelector('span').textContent = label;
    $('fullscreen').title = label;
    $('fullscreen').setAttribute('aria-label', label);
  });
  for (const id of ['focus-selected', 'reset-camera']) {
    $(id).onclick = () => {
      frameView(id === 'focus-selected');
      showMenu(false);
      if (stage.dataset.surface === '3d')
        $(stage.dataset.layout === 'uv' ? 'uv-canvas' : 'viewport').focus();
    };
  }
  $('frame').onclick = $('focus-selected').onclick;
  $('home-view').onclick = $('reset-camera').onclick;
  $('open-help').onclick = $('help-toggle').onclick = showHelp;
  $('help-close').onclick = () => help.close();
  help.addEventListener('close', () => { if (document.activeElement === document.body) trigger.focus(); });
  help.addEventListener('click', (e) => {
    if (e.target !== help) return;
    const r = help.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) help.close();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && !trigger.contains(e.target)) showMenu(false);
  });
  document.addEventListener('focusin', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && !trigger.contains(e.target)) showMenu(false);
  });
  document.addEventListener('prism:close-settings', () => showMenu(false));
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape' && !menu.hidden) {
      if (!nav.hidden) {
        showNavigation(false);
        navButton.focus();
      } else showMenu(false, true);
      e.preventDefault();
      return;
    }
    const target = e.target;
    if (target.isContentEditable || target.closest?.('input, textarea, select')) return;
    if (!menu.hidden && e.key.startsWith('Arrow')) {
      const inNav = nav.contains(target);
      const horizontal = e.key === 'ArrowRight' || e.key === 'ArrowLeft';
      if (horizontal && target === navButton) showNavigation(true, true);
      else if (horizontal && inNav) {
        showNavigation(false);
        navButton.focus();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const options = inNav ? choices : [...list.querySelectorAll('button:enabled:not([hidden])')];
        const i = options.indexOf(target);
        const next = i < 0 ? (e.key === 'ArrowDown' ? 0 : options.length - 1)
          : (i + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
        if (!inNav) showNavigation(false);
        options[next].focus();
        if (inNav) chooseNavigation(options[next].dataset.navigation);
      } else return;
      e.preventDefault();
      return;
    }
    const key = e.key.toLowerCase();
    if (e.ctrlKey && !e.metaKey && !e.shiftKey) {
      if (!e.altKey && key === 'h') showHelp();
      else if (!e.altKey && (key === 'z' || key === 'y') && !$('transform-tools').hidden) {
        const viewer = getViewer();
        if (key === 'z') viewer?.undoTransform();
        else viewer?.redoTransform();
      } else if (e.altKey && (key === 'o' || key === 'u') && !navButton.disabled)
        chooseNavigation(key === 'o' ? 'orbit' : 'firstPerson');
      else return;
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && ['image','3d'].includes(stage.dataset.surface)) {
      if (key === 'f') frameView(true);
      else if (key === ' ' && !target.closest?.('button, a, summary, [role="button"]')) frameView(false);
      else return;
    } else return;
    e.preventDefault();
  }, true);
  setSurface(stage.dataset.surface);
  return { applyTo, setSurface };
}


