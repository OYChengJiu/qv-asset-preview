// 宽窗口并排停靠，窄窗口按需展开；同一窗口连续切换素材时保留面板选择。
export function createWorkspace(channels, inspector) {
  const $ = id => document.getElementById(id);
  const stage = $('stage'), left = $('scene-tools'), right = $('maps-panel');
  const compact = matchMedia('(max-width: 779px)');
  const wide = matchMedia('(min-width: 1060px)');
  let showLeft, showRight;
  function defaults() {
    showLeft = !compact.matches;
    showRight = wide.matches;
    if (!$('maps-toggle').hidden) attach();
  }
  function attach() {
    channels.setOpen(showLeft);
    inspector.setOpen(showRight);
  }
  left.addEventListener('prism:show-hierarchy', () => {
    if (!compact.matches && left.hidden) toggleLeft();
  });
  function toggleLeft() {
    showLeft = left.hidden;
    if (showLeft && compact.matches) {
      showRight = false;
      inspector.setOpen(false);
    }
    channels.setOpen(showLeft);
    if (!showLeft) $('scene-toggle').focus();
    else left.querySelector('[role="treeitem"][aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }
  function toggleRight() {
    showRight = right.hidden;
    if (showRight && compact.matches) {
      showLeft = false;
      channels.setOpen(false);
    }
    inspector.setOpen(showRight, true);
  }
  defaults();
  compact.addEventListener('change', defaults);
  wide.addEventListener('change', defaults);
  $('scene-toggle').onclick = $('scene-close').onclick = toggleLeft;
  $('maps-toggle').onclick = $('maps-close').onclick = toggleRight;
  left.addEventListener('click', e => {
    if (compact.matches && e.target.closest('button[data-render][aria-pressed="true"]')) toggleLeft();
  });
  left.addEventListener('dblclick', e => {
    if (compact.matches && e.target.closest('[role="treeitem"]') && !e.target.closest('.hierarchy-fold')) toggleLeft();
  });
  stage.querySelector('.work-area').addEventListener('pointerdown', () => {
    if (!compact.matches) return;
    if (!left.hidden) toggleLeft();
    if (!right.hidden) toggleRight();
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented || !$('settings').hidden ||
        document.querySelector('dialog[open]') || e.target.closest('input, select, textarea')) return;
    if (!right.hidden) toggleRight();
    else if (!left.hidden) toggleLeft();
    else return;
    e.preventDefault();
  });
  $('grid-toggle').onclick = () => {
    const grid = $('scene-grid');
    grid.hidden = !grid.hidden;
    $('grid-toggle').setAttribute('aria-pressed', String(!grid.hidden));
  };
  function openLighting() {
    if (right.hidden) toggleRight();
    inspector.openLighting();
  }
  return { attach, openLighting };
}
