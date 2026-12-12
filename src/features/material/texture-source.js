import { icon } from '../../shared/icons.js';
import { packageIcon } from '../unity-package/package-icon.js';
import { isTextureFile } from './materials.js';
import { fnOSFilePath, isFnOS, listModelDirectory, readFnOSTexture, readFnOSTexturePreview } from '../../platform/fnos/fnos.js';
import { authorizeFnOSDirectory, pickFnOSTexture } from '../../platform/fnos/fnos-texture-picker.js';

const $ = id => document.getElementById(id);
const parent = path => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const join = (path, name) => !name ? path : path ? path + '/' + name : name;
const localPath = file => (file.webkitRelativePath || file.name).replaceAll('\\', '/');
const collator = new Intl.Collator('zh-CN', {numeric: true});

// 管理本机、飞牛和 Unity 资源包内贴图的选择流程。
export function createTextureSource(onChoose) {
  const dialog = $('map-source'), input = $('map-file');
  const list = $('map-dir-list'), pathLabel = $('map-dir-path'), up = $('map-dir-up');
  const more = $('map-dir-more'), grant = $('map-dir-grant'), directoryStatus = $('map-dir-status');
  const status = $('map-source-status');
  let asset = null, slot = '', nasPath = '', base = '', folder = '', nextCursor = null;
  let directoryKind = 'texture';
  let files = new Map(), rows = new Map(), pending = null;
  let thumbnails;
  const recent = new Map();
  // 读取 NAS 贴图并维护有限大小的缓存。
  async function readNAS(path, signal, known) {
    // 只有服务器重新核验会话、路径和访问控制列表，
    // 并确认当前 ETag 后，才能复用缓存文件。
    const previous = recent.get(path) || known?.get(path);
    let file;
    try { file = await readFnOSTexture(path, signal, previous); }
    catch (error) {
      if (!signal.aborted) recent.delete(path);
      throw error;
    }
    if (signal.aborted) return null;
    recent.delete(path);
    const maxBytes = 64 * 1024 * 1024;
    if (file.size <= maxBytes) {
      recent.set(path, file);
      let bytes = [...recent.values()].reduce((total, f) => total + f.size, 0);
      for (const [oldPath, old] of recent) {
        if (recent.size <= 8 && bytes <= maxBytes) break;
        recent.delete(oldPath);
        bytes -= old.size;
      }
    }
    return file;
  }

  // 中止当前目录或文件读取。
  function cancel() {
    pending?.abort();
    pending = null;
    list.removeAttribute('aria-busy');
    more.disabled = grant.disabled = $('map-from-nas').disabled = false;
  }
  // 取消上一项读取并开始新任务。
  function begin() {
    cancel();
    pending = new AbortController();
    status.textContent = '';
    return pending.signal;
  }
  // 关闭选择器并释放临时状态。
  function close() {
    thumbnails?.abort();
    cancel();
    asset = null;
    files = new Map();
    rows.clear();
    if (dialog.open) dialog.close();
  }
  dialog.addEventListener('close', () => { if (!dialog.open) close(); });
  $('map-source-close').onclick = close;

  // 结束选择并把结果交给材质面板。
  function finish(selection) {
    if (!asset || !dialog.open) return;
    const selectedSlot = slot;
    close();
    onChoose(selectedSlot, selection);
  }
  // 等待本机文件选择或取消。
  function pickLocalTexture(signal) {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        signal.removeEventListener('abort', cancelPick);
        input.removeEventListener('change', select);
        input.removeEventListener('cancel', cancelPick);
        input.value = '';
      };
      const complete = file => { cleanup(); resolve(file); };
      const select = () => complete(input.files[0] || null);
      const cancelPick = () => complete(null);
      signal.addEventListener('abort', cancelPick, { once: true });
      input.addEventListener('change', select, { once: true });
      input.addEventListener('cancel', cancelPick, { once: true });
      try { input.click(); }
      catch (error) { cleanup(); reject(error); }
    });
  }
  // NAS 贴图在应用前重新核验权限和文件版本，也包括模型已载入的贴图。
  function selectPath(path) {
    if (nasPath) {
      const known = files;
      finish(signal => readNAS(path, signal, known));
    } else if (files.has(path)) finish(files.get(path));
  }
  // 列表使用清单和包内缩略图，点选时才提取原始贴图。
  function showPackageTextures(owner) {
    const signal = begin();
    const search = $('map-package-search'), results = $('map-package-list'), status = $('map-package-page');
    const prev = $('map-package-prev'), next = $('map-package-next'), pageSize = 50;
    const counts = new Map();
    const entries = owner.packageTextures.map(entry => {
      counts.set(entry.path, (counts.get(entry.path) || 0) + 1);
      return { entry, key: entry.path.normalize('NFC').toLowerCase() };
    });
    let items = entries, start = 0;
    function drawPage() {
      results.replaceChildren(...items.slice(start, start + pageSize).map(({ entry }) => {
        const button = document.createElement('button'), label = document.createElement('span');
        const path = document.createElement('small');
        button.type = 'button';
        button.dataset.packagePath = entry.path;
        label.textContent = entry.path.slice(entry.path.lastIndexOf('/') + 1);
        path.textContent = parent(entry.path) || '包根目录';
        button.title = entry.path;
        if (counts.get(entry.path) > 1) {
          path.textContent += ' · ' + entry.guid;
          button.title += ' · ' + entry.guid;
        }
        label.append(path);
        button.append(packageIcon(entry, 'texture'), label);
        // finish 会关闭对话框，读取任务的取消信号由材质面板管理。
        button.onclick = () => finish(readSignal => owner.readPackageTexture(entry, readSignal));
        return button;
      }));
      results.scrollTop = 0;
      const end = Math.min(start + pageSize, items.length);
      prev.hidden = next.hidden = items.length <= pageSize;
      prev.disabled = start === 0;
      next.disabled = end === items.length;
      status.textContent = !items.length ? (entries.length ? '没有匹配的贴图' : '包内没有可用的贴图')
        : items.length <= pageSize ? items.length + ' 张贴图' : (start + 1) + '–' + end + ' / ' + items.length + ' 张贴图';
    }
    search.value = '';
    search.addEventListener('input', () => {
      const term = search.value.trim().replaceAll('\\', '/').normalize('NFC').toLowerCase();
      items = term ? entries.filter(item => item.key.includes(term)) : entries;
      start = 0;
      drawPage();
    }, { signal });
    prev.addEventListener('click', () => { start -= pageSize; drawPage(); }, { signal });
    next.addEventListener('click', () => { start += pageSize; drawPage(); }, { signal });
    signal.addEventListener('abort', () => results.replaceChildren(), { once: true });
    drawPage();
  }
  // 把已知贴图和子目录补进目录列表。
  function addKnownFiles() {
    const dir = join(base, folder);
    const prefix = dir ? dir + '/' : '';
    for (const path of files.keys()) {
      if (!path.startsWith(prefix)) continue;
      const [name, child] = path.slice(prefix.length).split('/');
      if (name) rows.set(name, {name, directory: child !== undefined});
    }
  }
  // 按文件夹和文件重绘列表。
  function draw() {
    thumbnails?.abort();
    thumbnails = new AbortController();
    const { signal } = thumbnails;
    const previews = new Map();
    const queue = new Set();
    let active = 0;
    // 读取并绘制可见图片的缩略图。
    async function preview(button) {
      const path = previews.get(button);
      const limit = 32 * 1024 * 1024;
      try {
        const file = files.get(path) || await readFnOSTexturePreview(path, 96, signal)
          || await readFnOSTexture(path, signal, undefined, limit);
        if (signal.aborted || file.size > limit) return;
        const bitmap = await createImageBitmap(file);
        try {
          if (signal.aborted) return;
          const tile = document.createElement('canvas');
          tile.width = tile.height = 72;
          const scale = 72 / Math.max(bitmap.width, bitmap.height);
          const w = bitmap.width * scale, h = bitmap.height * scale;
          tile.getContext('2d').drawImage(bitmap, (72 - w) / 2, (72 - h) / 2, w, h);
          const image = document.createElement('img');
          image.alt = '';
          image.src = tile.toDataURL();
          button.firstElementChild.replaceWith(image);
        } finally { bitmap.close(); }
      } catch { /* 缩略图不可用时保留图片图标。 */ }
    }
    // 按并发上限继续读取可见缩略图。
    function nextPreview() {
      while (!signal.aborted && active < 3 && queue.size) {
        const button = queue.values().next().value;
        queue.delete(button);
        observer.unobserve(button);
        active++;
        void preview(button).finally(() => { active--; nextPreview(); });
      }
    }
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) queue.add(entry.target);
        else queue.delete(entry.target);
      }
      nextPreview();
    }, { root: list });
    signal.addEventListener('abort', () => observer.disconnect(), { once: true });
    const entries = [...rows.values()].sort((a, b) =>
      Number(b.directory) - Number(a.directory) || collator.compare(a.name, b.name));
    const nodes = entries.map(({name, directory}) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset[directory ? 'dirName' : 'fileName'] = name;
      b.append(icon(directory ? 'folder' : 'texture'));
      if (!directory) {
        previews.set(b, join(join(base, folder), name));
        observer.observe(b);
      }
      const label = document.createElement('span');
      label.textContent = name;
      b.append(label);
      b.title = name;
      if (directory) b.append(icon('chevron'));
      b.onclick = directory ? () => load(join(folder, name)) : () => selectPath(join(join(base, folder), name));
      return b;
    });
    list.replaceChildren(...nodes);
    more.hidden = nextCursor == null;
  }
  // 读取目录或追加下一页文件。
  async function load(nextFolder, append = false) {
    if (!asset) return;
    const signal = begin();
    folder = nextFolder;
    if (!append) {
      rows = new Map();
      nextCursor = null;
      addKnownFiles();
      list.scrollTop = 0;
    }
    const dir = join(base, folder);
    pathLabel.textContent = dir || '已选本机文件';
    pathLabel.title = pathLabel.textContent;
    up.disabled = !folder;
    grant.hidden = true;
    draw();
    if (!nasPath) {
      directoryStatus.textContent = rows.size ? '' : '当前选择中没有其他贴图。';
      return;
    }
    directoryStatus.textContent = '正在读取目录…';
    list.setAttribute('aria-busy', 'true');
    more.disabled = true;
    try {
      const data = await listModelDirectory(asset.file, folder, append ? nextCursor : null, signal, directoryKind);
      if (signal.aborted) return;
      for (const entry of data.entries) rows.set(entry.name, entry);
      nextCursor = data.nextCursor ?? null;
      draw();
      directoryStatus.textContent = rows.size ? '' : nextCursor ? '可继续查看后面的文件。' : '此目录没有可选的贴图或子文件夹。';
    } catch (error) {
      if (signal.aborted) return;
      grant.hidden = !['DIRECTORY_GRANT_REQUIRED', 'PACKAGE_DENIED', 'GRANT_REQUIRED'].includes(error.code);
      directoryStatus.textContent = !grant.hidden ? '授权后可浏览当前目录中的贴图。' : error.message;
    } finally {
      if (!signal.aborted) { list.removeAttribute('aria-busy'); more.disabled = false; }
    }
  }
  grant.onclick = async () => {
    const signal = begin();
    grant.disabled = true;
    status.textContent = '等待飞牛确认当前目录…';
    try {
      const ok = await authorizeFnOSDirectory(join(base, folder), signal);
      if (signal.aborted) return;
      if (ok) await load(folder);
      else status.textContent = '已取消目录授权。';
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message || '目录授权未完成';
    } finally {
      if (!signal.aborted) grant.disabled = false;
    }
  };
  up.onclick = () => load(parent(folder));
  more.onclick = () => load(folder, true);
  $('map-from-nas').onclick = () => {
    const known = files;
    finish(signal => pickFnOSTexture(signal, (path, readSignal) => readNAS(path, readSignal, known)));
  };
  $('map-from-local').onclick = () => finish(pickLocalTexture);
  // 打开指定材质通道的贴图选择器。
  function open(nextAsset, nextSlot, label) {
    cancel();
    asset = nextAsset;
    slot = nextSlot;
    const fromPackage = Array.isArray(asset.packageTextures);
    nasPath = fromPackage ? '' : fnOSFilePath(asset.file);
    $('map-source-title').textContent = (nasPath ? '选择 NAS ' : '指定') + label + '贴图';
    $('map-from-nas').hidden = Boolean(nasPath) || !isFnOS();
    $('map-directory').hidden = fromPackage;
    $('map-package').hidden = !fromPackage;
    const known = $('map-companions');
    known.open = false;
    if (fromPackage) {
      known.hidden = true;
      showPackageTextures(asset);
      dialog.showModal();
      if (matchMedia('(pointer: fine)').matches) $('map-package-search').focus();
      return;
    }
    base = parent(nasPath || localPath(asset.file));
    // FBX 和 Textures 常放在同一个素材目录下，从素材目录开始找贴图。
    const inFbxFolder = /^\/vol[0-9]+\/.+\/fbx\/[^/]+\.fbx$/i.test(nasPath);
    directoryKind = inFbxFolder ? 'asset-texture' : 'texture';
    if (inFbxFolder) base = parent(base);
    files = new Map();
    for (const file of asset.companions || []) {
      if (!isTextureFile(file)) continue;
      const path = nasPath ? fnOSFilePath(file) : localPath(file);
      if (path) files.set(path, file);
    }
    known.hidden = Boolean(nasPath) || !files.size || !base;
    $('map-file-list').replaceChildren(...[...files].map(([path, file]) => {
      const b = document.createElement('button');
      b.textContent = file.name;
      b.title = path;
      b.onclick = () => selectPath(path);
      return b;
    }));
    dialog.showModal();
    void load('');
  }
  return { open, close, clear() { close(); recent.clear(); } };
}

