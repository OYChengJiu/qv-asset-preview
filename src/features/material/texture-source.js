import { icon } from '../../shared/icons.js';
import { isTextureFile } from './materials.js';
import { fnOSFilePath, isFnOS, listModelDirectory, readFnOSTexture, readFnOSTexturePreview } from '../../platform/fnos/fnos.js';
import { authorizeTextureDirectory, pickFnOSTexture } from '../../platform/fnos/fnos-texture-picker.js';

const $ = id => document.getElementById(id);
const parent = path => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const join = (path, name) => path ? path + '/' + name : name;
const localPath = file => (file.webkitRelativePath || file.name).replaceAll('\\', '/');
const collator = new Intl.Collator('zh-CN', {numeric: true});

export function createTextureSource(onChoose) {
  const dialog = $('map-source'), input = $('map-file');
  const list = $('map-dir-list'), pathLabel = $('map-dir-path'), up = $('map-dir-up');
  const more = $('map-dir-more'), grant = $('map-dir-grant'), directoryStatus = $('map-dir-status');
  const status = $('map-source-status');
  let asset = null, slot = '', nasPath = '', base = '', folder = '', nextCursor = null;
  let files = new Map(), rows = new Map(), pending = null;
  let thumbnails;
  const recent = new Map();
  async function readNAS(path, signal, known) {
    // A cached file only becomes usable after the server rechecks the current
    // session, path and ACL and confirms its current ETag.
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

  function cancel() {
    pending?.abort();
    pending = null;
    list.removeAttribute('aria-busy');
    more.disabled = grant.disabled = $('map-from-nas').disabled = false;
  }
  function begin() {
    cancel();
    pending = new AbortController();
    status.textContent = '';
    return pending.signal;
  }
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

  function finish(selection) {
    if (!asset || !dialog.open) return;
    const selectedSlot = slot;
    close();
    onChoose(selectedSlot, selection);
  }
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
  function selectFile(name) {
    const path = join(join(base, folder).replace(/\/$/, ''), name);
    const cached = files.get(path);
    if (cached) finish(cached);
    else if (nasPath) finish(signal => readNAS(path, signal));
  }
  function addKnownFiles() {
    const dir = folder ? join(base, folder) : base;
    const prefix = dir ? dir + '/' : '';
    for (const path of files.keys()) {
      if (!path.startsWith(prefix)) continue;
      const [name, child] = path.slice(prefix.length).split('/');
      if (name) rows.set(name, {name, directory: child !== undefined});
    }
  }
  function draw() {
    thumbnails?.abort();
    thumbnails = new AbortController();
    const { signal } = thumbnails;
    const previews = new Map();
    const queue = new Set();
    let active = 0;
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
      } catch { /* The image icon remains when the thumbnail is unavailable. */ }
    }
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
        previews.set(b, join(join(base, folder).replace(/\/$/, ''), name));
        observer.observe(b);
      }
      const label = document.createElement('span');
      label.textContent = name;
      b.append(label);
      b.title = name;
      if (directory) b.append(icon('chevron'));
      b.onclick = directory ? () => load(join(folder, name)) : () => selectFile(name);
      return b;
    });
    list.replaceChildren(...nodes);
    more.hidden = nextCursor == null;
  }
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
    const dir = folder ? join(base, folder) : base;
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
      const data = await listModelDirectory(asset.file, folder, append ? nextCursor : null, signal);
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
      const ok = await authorizeTextureDirectory(folder ? join(base, folder) : base, signal);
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
  function open(nextAsset, nextSlot, label) {
    cancel();
    asset = nextAsset;
    slot = nextSlot;
    nasPath = fnOSFilePath(asset.file);
    base = parent(nasPath || localPath(asset.file));
    files = new Map();
    for (const file of asset.companions || []) {
      if (!isTextureFile(file)) continue;
      const path = nasPath ? fnOSFilePath(file) : localPath(file);
      if (path) files.set(path, file);
    }
    const known = $('map-companions');
    known.open = false;
    known.hidden = !files.size || (!nasPath && !base);
    $('map-file-list').replaceChildren(...[...files].map(([path, file]) => {
      const b = document.createElement('button');
      b.textContent = file.name;
      b.title = path;
      b.onclick = () => finish(file);
      return b;
    }));
    $('map-source-title').textContent = '指定' + label + '贴图';
    $('map-from-nas').hidden = !isFnOS();
    dialog.showModal();
    void load('');
  }
  return { open, close, clear() { close(); recent.clear(); } };
}
