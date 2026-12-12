import { icon } from '../../shared/icons.js';
import { packageKind } from './package-assets.js';
import { packageIcon } from './package-icon.js';
import './package-browser.css';

const pageSize = 80;
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const number = new Intl.NumberFormat('zh-CN');
const types = {
  prefab: '预制体', unity: '场景', mat: '材质', shader: '着色器', shadergraph: '着色器图',
  cs: 'C# 脚本', asmdef: '程序集定义', asset: 'Unity 资产', meta: '元数据', controller: '动画控制器',
  anim: '动画', fbx: 'FBX 模型', obj: 'OBJ 模型', glb: 'GLB 模型', gltf: 'glTF 模型',
  sbsar: 'Substance 材质', spsm: '智能材质', uasset: 'Unreal 资产', umap: 'Unreal 地图',
};

// 创建用于资源包浏览器的界面元素。
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// 根据路径判断资源类别。
function typeOf(item) {
  if (item.directory) return '文件夹';
  const dot = item.name.lastIndexOf('.');
  if (dot < 1 || dot === item.name.length - 1) return '文件';
  const ext = item.name.slice(dot + 1).toLowerCase();
  return Object.hasOwn(types, ext) ? types[ext] : ext.toUpperCase();
}

// 将文件字节数格式化为可读大小。
function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '未知';
  if (bytes < 1024) return number.format(bytes) + ' B';
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes / 1024, index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
  return Number(value.toFixed(1)) + ' ' + units[index];
}

// 建立资源包目录与文件索引。
function makeIndex(entries) {
  const root = { path: '', children: [] };
  const folders = new Map([['', root]]);
  const counts = new Map();
  const all = [];
  let files = 0, skipped = 0;
  // 将单项资源登记到目录索引。
  function add(parent, name, path, directory, size) {
    const item = { name, path, directory, size, key: path.normalize('NFC').toLowerCase() };
    parent.children.push(item);
    all.push(item);
    if (directory) {
      item.children = [];
      folders.set(path, item);
    } else {
      counts.set(path, (counts.get(path) || 0) + 1);
      files++;
    }
    return item;
  }
  for (const entry of entries) {
    const parts = typeof entry?.path === 'string' ? entry.path.replaceAll('\\', '/').split('/').filter(Boolean) : [];
    if (!parts.length || parts.some(part => part === '.' || part === '..')) { skipped++; continue; }
    let parent = root;
    for (let i = 0; i < parts.length; i++) {
      const name = parts[i], path = parent.path ? parent.path + '/' + name : name;
      if (i === parts.length - 1 && !entry.directory) {
        const item = add(parent, name, path, false, entry.size);
        item.entry = entry;
        item.kind = packageKind(entry);
      }
      else parent = folders.get(path) || add(parent, name, path, true);
    }
  }
  for (const folder of folders.values()) {
    folder.children.sort((a, b) => Number(b.directory) - Number(a.directory) || collator.compare(a.name, b.name));
  }
  return { folders, counts, all, files, skipped };
}

// 创建资源包目录浏览和筛选界面。
export function createPackageBrowser(root, onOpen) {
  root.classList.add('package-browser');
  root.hidden = true;
  root.innerHTML = `
    <header class="pkg-head">
      <div class="pkg-identity"><span class="pkg-mark"></span><div>
        <h1 id="package-title"></h1><p id="package-summary"></p>
      </div></div>
      <label class="pkg-search"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="10" cy="10" r="6.5"/><path d="m15 15 5 5"/></svg>
        <input type="search" id="package-search" aria-label="在包中搜索文件名或路径" placeholder="搜索文件名或路径" autocomplete="off" spellcheck="false">
      </label>
    </header>
    <details id="package-notice" hidden><summary></summary><ul></ul></details>
    <div class="pkg-nav">
      <nav id="package-breadcrumbs" aria-label="包内目录"></nav>
      <div class="pkg-filters" role="group" aria-label="资源类型">
        <button type="button" data-kind="" aria-pressed="true">目录</button>
        <button type="button" data-kind="model" aria-pressed="false">模型 <span></span></button>
        <button type="button" data-kind="texture" aria-pressed="false">贴图 <span></span></button>
      </div>
    </div>
    <div id="package-error" role="alert" hidden></div>
    <div class="pkg-scroll" tabindex="0" aria-label="资产清单">
      <table class="pkg-table" aria-label="包内资产"><colgroup><col><col class="pkg-kind-col"><col class="pkg-size-col"></colgroup>
        <thead><tr><th scope="col">名称</th><th scope="col">类型</th><th scope="col">大小</th></tr></thead>
        <tbody id="package-list"></tbody>
      </table>
      <p class="pkg-empty" hidden></p>
    </div>
    <footer class="pkg-footer"><span id="package-page" role="status"></span><div>
      <button id="package-prev" type="button" aria-label="上一页" title="上一页"></button>
      <button id="package-next" type="button" aria-label="下一页" title="下一页"></button>
    </div></footer>`;
  const q = selector => root.querySelector(selector);
  const title = q('#package-title'), summary = q('#package-summary'), search = q('#package-search');
  const crumbs = q('#package-breadcrumbs'), list = q('#package-list'), empty = q('.pkg-empty');
  const pageInfo = q('#package-page'), prev = q('#package-prev'), next = q('#package-next');
  const notice = q('#package-notice'), scroll = q('.pkg-scroll');
  q('.pkg-mark').append(icon('cube'));
  prev.append(icon('chevron'));
  next.append(icon('chevron'));
  const filters = [...root.querySelectorAll('.pkg-filters button')];
  const errorBox = q('#package-error');
  let index = null, path = '', term = '', category = '', matches = [], page = 0, lastButton;

  function error(message) {
    errorBox.textContent = message;
    errorBox.hidden = !message;
  }

  // 重绘当前路径的面包屑导航。
  function renderCrumbs() {
    crumbs.replaceChildren();
    let target = '';
    const names = path && !category && !term ? ['包根目录', ...path.split('/')] : ['包根目录'];
    names.forEach((name, i) => {
      if (i) target = target ? target + '/' + name : name;
      if (i) crumbs.append(icon('chevron'));
      const current = i === names.length - 1 && !term && !category;
      const item = el(current ? 'span' : 'button', '', name);
      if (current) item.setAttribute('aria-current', 'location');
      else { item.type = 'button'; item.dataset.folder = target; }
      item.title = target || name;
      crumbs.append(item);
    });
    if (term || category) {
      const label = el('span', '', term ? '全包搜索结果' : category === 'model' ? '全部模型' : '全部贴图');
      label.setAttribute('aria-current', 'location');
      crumbs.append(icon('chevron'), label);
    }
    crumbs.scrollLeft = crumbs.scrollWidth;
    for (const button of filters) button.setAttribute('aria-pressed', String(category === button.dataset.kind));
  }

  // 重绘当前页中的文件和目录。
  function renderPage() {
    if (!index) return;
    error('');
    lastButton = null;
    const items = term || category ? matches : index.folders.get(path).children;
    const start = page * pageSize, end = Math.min(start + pageSize, items.length);
    const fragment = document.createDocumentFragment();
    for (const item of items.slice(start, end)) {
      const row = el('tr');
      row.dataset.path = item.path;
      row.dataset.directory = String(item.directory);
      const cell = el('td'), name = el(item.directory || item.kind ? 'button' : 'span', 'pkg-name');
      if (item.directory) { name.type = 'button'; name.dataset.folder = item.path; }
      if (item.kind) {
        name.type = 'button';
        name.onclick = () => {
          lastButton = name;
          onOpen(item.entry, item.kind);
        };
      }
      name.title = item.path;
      name.append(packageIcon(item.entry, item.directory ? 'folder' : item.kind === 'model' ? 'cube' : item.kind || 'file'));
      const lines = el('span', 'pkg-lines');
      lines.append(el('span', 'pkg-filename', item.name));
      if (term || category) lines.append(el('small', 'pkg-path', item.path));
      if (!item.directory && index.counts.get(item.path) > 1) {
        lines.append(el('small', 'pkg-duplicate', '同路径资源 · ' + item.entry.guid));
      }
      name.append(lines);
      if (item.kind) {
        const action = el('span', 'pkg-action', item.kind === 'model' ? '打开模型' : '查看贴图');
        action.append(icon('chevron'));
        name.append(action);
      }
      cell.append(name);
      const kind = typeOf(item), kindCell = el('td', 'pkg-kind', kind);
      kindCell.title = kind;
      row.append(cell, kindCell, el('td', 'pkg-size', item.directory ? '—' : formatSize(item.size)));
      fragment.append(row);
    }
    list.replaceChildren(fragment);
    scroll.scrollTop = 0;
    empty.hidden = items.length > 0;
    empty.textContent = term ? '没有匹配的文件或文件夹' : (path ? '此文件夹为空' : '包中没有可列出的资产');
    pageInfo.textContent = items.length > pageSize
      ? number.format(start + 1) + '–' + number.format(end) + ' / ' + number.format(items.length) + ' 项'
      : number.format(items.length) + ' 项';
    prev.disabled = page === 0;
    next.disabled = end >= items.length;
    prev.hidden = next.hidden = items.length <= pageSize;
  }

  // 进入目标目录并刷新文件列表。
  function navigate(target) {
    if (!index?.folders.has(target)) return;
    path = target;
    search.value = term = category = '';
    matches = [];
    page = 0;
    renderCrumbs();
    renderPage();
    scroll.focus({ preventScroll: true });
  }
  // 按搜索条件筛选资源。
  function filter() {
    if (!index) return;
    term = search.value.trim().replaceAll('\\', '/').normalize('NFC').toLowerCase();
    matches = term || category
      ? index.all.filter(item => (!category || item.kind === category) && item.key.includes(term)) : [];
    page = 0;
    renderCrumbs();
    renderPage();
  }
  root.addEventListener('click', event => {
    const button = event.target.closest('button[data-folder]');
    if (button) navigate(button.dataset.folder);
  });
  search.addEventListener('input', filter);
  for (const button of filters) button.onclick = () => {
    category = button.dataset.kind;
    if (!category) search.value = '';
    filter();
  };
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && search.value) {
      event.preventDefault();
      event.stopPropagation();
      search.value = '';
      filter();
      search.focus();
    } else if (event.altKey && event.key === 'ArrowUp' && path && scroll.contains(event.target)) {
      event.preventDefault();
      navigate(path.split('/').slice(0, -1).join('/'));
    }
  });
  // 切换当前目录的列表页。
  function turnPage(step) {
    page += step;
    renderPage();
    if (prev.disabled) next.focus();
    else if (next.disabled) prev.focus();
  }
  prev.onclick = () => turnPage(-1);
  next.onclick = () => turnPage(1);

  // 清除资源包列表和导航状态。
  function clear() {
    root.hidden = true;
    index = null;
    matches = [];
    search.value = term = path = category = '';
    lastButton = null;
    error('');
    page = 0;
    title.textContent = title.title = summary.textContent = pageInfo.textContent = '';
    list.replaceChildren();
    crumbs.replaceChildren();
    notice.open = false;
    notice.hidden = true;
    q('#package-notice ul').replaceChildren();
  }
  // 展示指定资源包的目录索引。
  function show(fileName, { entries = [], warnings = [] } = {}) {
    clear();
    index = makeIndex(entries);
    for (const button of filters) {
      if (!button.dataset.kind) continue;
      const count = index.all.filter(item => item.kind === button.dataset.kind).length;
      button.querySelector('span').textContent = number.format(count);
      button.disabled = !count;
    }
    title.textContent = 'Unity 资源包';
    title.title = fileName;
    summary.textContent = number.format(index.files) + ' 个资产文件 · ' + number.format(index.folders.size - 1) + ' 个文件夹';
    const messages = [...warnings];
    if (index.skipped) messages.push('已略过 ' + number.format(index.skipped) + ' 项无效路径。');
    if (messages.length) {
      q('#package-notice summary').textContent = '读取提示（' + number.format(messages.length) + '）';
      const notes = messages.slice(0, 12).map(message => el('li', '', message));
      if (messages.length > notes.length) notes.push(el('li', '', '另有 ' + number.format(messages.length - notes.length) + ' 条提示。'));
      q('#package-notice ul').replaceChildren(...notes);
      notice.hidden = false;
    }
    const top = index.folders.get('').children;
    if (top.length === 1 && top[0].directory && top[0].path === 'Assets') path = 'Assets';
    root.hidden = false;
    renderCrumbs();
    renderPage();
  }
  function resume() {
    lastButton?.focus({ preventScroll: true });
  }
  return { show, clear, resume, error };
}
