import './scene-hierarchy.css';
import { icon } from '../../shared/icons.js';

const $ = id => document.getElementById(id);
const key = text => text.normalize('NFC').toLowerCase();

export function createSceneHierarchy() {
  const panel = $('scene-hierarchy'), tree = $('hierarchy-tree'), search = $('hierarchy-search');
  const sidebar = $('scene-tools'), toggle = $('scene-toggle'), close = $('scene-close');
  const nodes = new Map(), roots = [];
  let viewer, selected, tabStop, filter, enabled = false, loaded = false;

  // 同名物体仍按独立的节点 ID 选择。层级只在当前模型第一次切换到选择模式时读取。
  function load() {
    for (const item of viewer.getTransformHierarchy()) {
      const name = item.name || '未命名对象';
      nodes.set(item.id, { ...item, name, key: key(name), children: [] });
    }
    for (const node of nodes.values()) {
      node.parent = nodes.get(node.parentId);
      (node.parent?.children ?? roots).push(node);
      node.folded = nodes.size > 100 && Boolean(node.parent);
    }
    loaded = true;
  }

  function createRow(node, depth) {
    const row = document.createElement('button');
    row.type = 'button';
    row.tabIndex = -1;
    row.dataset.nodeId = node.id;
    row.dataset.mesh = node.hasMesh;
    row.setAttribute('role', 'treeitem');
    row.setAttribute('aria-level', depth + 1);
    row.setAttribute('aria-selected', String(node === selected));
    const type = node.hasMesh ? '网格对象' : '空物体';
    row.setAttribute('aria-description', type);
    row.title = node.name + ' · ' + type + ' · 双击聚焦';
    row.style.setProperty('--depth', depth);
    const fold = document.createElement('span'), label = document.createElement('span');
    fold.className = 'hierarchy-fold';
    fold.setAttribute('aria-hidden', 'true');
    label.textContent = node.name;
    row.append(fold, icon('cube'), label);
    return row;
  }

  function setTabStop(row) {
    if (tabStop) tabStop.tabIndex = -1;
    tabStop = row;
    if (row) row.tabIndex = 0;
  }

  // 仅展开可见分支，复用已有的行。深层级通过栈遍历，避免递归。
  function render() {
    const fragment = document.createDocumentFragment();
    const stack = roots.map(node => ({ node, depth: 0 })).reverse();
    while (stack.length) {
      const { node, depth } = stack.pop();
      if (filter && !filter.has(node)) continue;
      const row = node.row ??= createRow(node, depth);
      const expandable = filter ? node.children.some(child => filter.has(child)) : node.children.length > 0;
      const folded = filter ? node.searchFolded : node.folded;
      if (expandable) row.setAttribute('aria-expanded', String(!folded));
      else row.removeAttribute('aria-expanded');
      fragment.append(row);
      if (!folded && expandable) {
        for (let i = node.children.length - 1; i >= 0; i--)
          stack.push({ node: node.children[i], depth: depth + 1 });
      }
    }
    tree.replaceChildren(fragment);
    setTabStop(selected?.row?.isConnected ? selected.row : tree.firstElementChild);
    $('hierarchy-empty').hidden = Boolean(tree.firstElementChild);
    $('hierarchy-empty').textContent = filter ? '没有匹配的对象' : '当前模型没有可选对象';
  }

  function reveal() {
    if (!selected) return;
    if (!selected.row?.isConnected) {
      if (filter && !filter.has(selected)) {
        filter = null;
        search.value = '';
      }
      for (let parent = selected.parent; parent; parent = parent.parent)
        parent[filter ? 'searchFolded' : 'folded'] = false;
      render();
    }
    setTabStop(selected.row);
    selected.row?.lastElementChild.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // 拖动坐标轴会高频更新数值，只有选中对象变化时才更新对应行。
  function refresh() {
    if (panel.hidden) return;
    const next = nodes.get(viewer.getTransformState()?.id);
    if (next === selected) return;
    selected?.row?.setAttribute('aria-selected', 'false');
    selected = next;
    selected?.row?.setAttribute('aria-selected', 'true');
    reveal();
  }

  function filterTree() {
    const term = key(search.value.trim());
    filter = term ? new Set() : null;
    if (filter) {
      // 保留匹配物体的父链。搜索时折叠分支不会改变清空搜索后的展开状态。
      for (const node of nodes.values()) {
        if (!node.key.includes(term)) continue;
        for (let item = node; item && !filter.has(item); item = item.parent) {
          item.searchFolded = false;
          filter.add(item);
        }
      }
    }
    render();
    tree.scrollLeft = tree.scrollTop = 0;
    if (!filter) reveal();
  }
  search.oninput = filterTree;
  search.onkeydown = event => {
    if (event.key === 'ArrowDown' && tree.firstElementChild) {
      event.preventDefault();
      tree.firstElementChild.focus();
    } else if (event.key === 'Escape' && search.value) {
      event.preventDefault();
      search.value = '';
      filterTree();
    }
  };

  function foldBranch(node) {
    const field = filter ? 'searchFolded' : 'folded';
    node[field] = !node[field];
    render();
    node.row.focus({ preventScroll: true });
  }
  const nodeFor = target => nodes.get(Number(target.closest('[role="treeitem"]')?.dataset.nodeId));
  tree.addEventListener('focusin', event => setTabStop(event.target));
  tree.onclick = event => {
    const node = nodeFor(event.target);
    if (!node) return;
    if (event.target.closest('.hierarchy-fold') && node.row.hasAttribute('aria-expanded')) foldBranch(node);
    else viewer.selectTransformNode(node.id);
  };
  tree.ondblclick = event => {
    if (nodeFor(event.target) && !event.target.closest('.hierarchy-fold')) viewer.focusSelection();
  };
  tree.onkeydown = event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const node = nodeFor(event.target);
    if (!node) return;
    const row = node.row, expanded = row.getAttribute('aria-expanded');
    let next;
    switch (event.key) {
      case 'ArrowUp': next = row.previousElementSibling; break;
      case 'ArrowDown': next = row.nextElementSibling; break;
      case 'Home': next = tree.firstElementChild; break;
      case 'End': next = tree.lastElementChild; break;
      case 'ArrowLeft':
        if (expanded === 'true') foldBranch(node);
        else next = node.parent?.row;
        break;
      case 'ArrowRight':
        if (expanded === 'false') foldBranch(node);
        else if (expanded === 'true') next = row.nextElementSibling;
        break;
      default: return;
    }
    event.preventDefault();
    if (next) {
      next.focus();
      viewer.selectTransformNode(Number(next.dataset.nodeId));
    }
  };

  function setEnabled(on) {
    enabled = on;
    const visible = Boolean(viewer && enabled);
    if (panel.hidden === !visible && (!visible || loaded)) return;
    const label = visible ? '场景层级' : '场景通道';
    panel.hidden = !visible;
    $('channel-rail').hidden = visible;
    $('scene-tools-title').textContent = label;
    $('scene-toggle-label').textContent = visible ? '层级' : '通道';
    sidebar.setAttribute('aria-label', label);
    toggle.setAttribute('aria-label', label);
    toggle.title = (sidebar.hidden ? '展开' : '收起') + label;
    close.title = '收起' + label;
    close.setAttribute('aria-label', close.title);
    if (!visible) return;
    sidebar.dispatchEvent(new Event('prism:show-hierarchy'));
    if (!loaded) {
      load();
      render();
    }
    refresh();
  }

  function attach(next) {
    viewer = next;
    nodes.clear();
    roots.length = 0;
    filter = selected = tabStop = null;
    loaded = false;
    search.value = '';
    tree.replaceChildren();
    setEnabled(Boolean(next) && enabled);
  }
  return { attach, setEnabled, refresh };
}
