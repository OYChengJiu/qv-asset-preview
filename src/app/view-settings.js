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
  const rotate = $('auto-rotate'), helpRotate = $('turn');
  const hd = $('hd-textures');
  const skeleton = $('show-skeleton');
  const choices = [...nav.querySelectorAll('[data-navigation]')];
  let navigation = 'orbit';
  let autoRotate = false;
  let highDefinition = true;
  let showSkeleton = false;
  let closeNavTimer;
  const list = $('settings-list');
  const compactMenu = () => stage.clientWidth < 440;

  // 按可用空间定位设置菜单。
  function placeMenu() {
    if (menu.hidden) return;
    const padding = 8;
    const stageBox = stage.getBoundingClientRect();
    const gear = trigger.getBoundingClientRect();
    const width = stage.clientWidth;
    const compact = compactMenu();
    let main = Math.min(280, width - padding * 2);
    let left = Math.max(padding, Math.min(gear.left + gear.width / 2 - stageBox.left - 158, width - padding - main));
    menu.dataset.compact = String(compact);
    if (!nav.hidden && !compact) {
      // 除非缩窄后的两列也放不下，否则继续让菜单对齐齿轮按钮。
      left = Math.min(left, width - padding - 418);
      const available = width - padding - left;
      const right = Math.max(236, Math.min(280, available - main));
      main = Math.min(main, available - right);
      menu.style.setProperty('--flyout-width', right + 'px');
    }
    menu.style.setProperty('--menu-left', left + 'px');
    menu.style.setProperty('--main-width', main + 'px');
    if (!nav.hidden && !compact) {
      const rowBottom = navButton.getBoundingClientRect().bottom - menu.getBoundingClientRect().top;
      const top = Math.min(list.offsetHeight - nav.offsetHeight, rowBottom + 1 - nav.offsetHeight);
      menu.style.setProperty('--flyout-top', Math.max(0,top) + 'px');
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
    if (open) document.dispatchEvent(new Event('prism:close-details'));
    showNavigation(false);
    menu.hidden = !open;
    placeMenu();
    trigger.setAttribute('aria-expanded', String(open));
    if (returnFocus) trigger.focus();
  }
  // 显示帮助对话框。
  function showHelp() {
    showMenu(false);
    document.dispatchEvent(new Event('prism:close-details'));
    if (!help.open) help.showModal();
  }
  // 同步自动旋转按钮状态。
  function syncRotation(viewer = getViewer()) {
    // 第一人称下暂停，回到盘旋导航时沿用之前的选择。
    const available = !navButton.disabled && navigation === 'orbit';
    const active = available && autoRotate;
    rotate.disabled = helpRotate.disabled = !available;
    rotate.title = helpRotate.title = navButton.disabled ? '请先打开三维预览'
      : available ? '' : autoRotate ? '切回盘旋导航后将继续自动旋转' : '自动旋转仅适用于盘旋导航';
    rotate.setAttribute('aria-checked', String(active));
    helpRotate.setAttribute('aria-pressed', String(active));
    viewer?.setAutoRotate(active);
  }
  // 切换导航模式并将选择应用到查看器。
  function chooseNavigation(mode) {
    if (navButton.disabled) return;
    getViewer()?.setNavigationMode(mode);
    navigation = mode;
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
  rotate.onclick = helpRotate.onclick = () => {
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
  $('open-help').onclick = showHelp;
  $('help-close').onclick = () => help.close();
  help.addEventListener('close', () => trigger.focus());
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
    if (e.defaultPrevented || e.isComposing || help.open) return;
    if (e.key === 'Escape' && !menu.hidden) {
      if (!nav.hidden) {
        showNavigation(false);
        navButton.focus();
      } else showMenu(false, true);
      e.preventDefault();
      return;
    }
    const target = e.target;
    if (target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    if (!menu.hidden && e.key.startsWith('Arrow')) {
      const inNav = nav.contains(target);
      if (e.key === 'ArrowRight' && target === navButton) showNavigation(true, true);
      else if (e.key === 'ArrowLeft' && !nav.hidden) {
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
      else if (e.altKey && (key === 'o' || key === 'u') && !navButton.disabled)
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


