import { fnOSFilePath, listModelDirectory, readFnOSAnimation } from '../../platform/fnos/fnos.js';
import { authorizeFnOSDirectory } from '../../platform/fnos/fnos-texture-picker.js';
import { icon } from '../../shared/icons.js';

const $ = id => document.getElementById(id);
const parent = path => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const join = (path, name) => !name ? path : path ? path + '/' + name : name;
const collation = new Intl.Collator('zh-CN', { numeric: true });

// 从模型所在 NAS 目录浏览动画，在不同子目录勾选的文件可一起导入。
export function createAnimationSource(onChoose, onLocal) {
  const dialog = $('animation-source'), list = $('animation-dir-list');
  const status = $('animation-dir-status'), path = $('animation-dir-path');
  const up = $('animation-dir-up'), more = $('animation-dir-more');
  const grant = $('animation-dir-grant'), confirm = $('animation-confirm');
  let file, base, folder, cursor, pending;
  const entries = new Map(), selected = new Map();

  // 取消旧目录请求，避免快速切换文件夹时换回上一页。
  function begin() {
    pending?.abort();
    pending = new AbortController();
    return pending.signal;
  }

  // 同步多选数量并保留跨目录的选择。
  function selectionChanged() {
    confirm.disabled = !selected.size;
    confirm.textContent = selected.size ? `添加所选动画（${selected.size}）` : '添加所选动画';
  }

  // 用文件夹按钮和文件复选框显示当前目录。
  function draw() {
    const dir = join(base, folder);
    const rows = [...entries.values()].sort((a, b) =>
      Number(b.directory) - Number(a.directory) || collation.compare(a.name, b.name));
    list.replaceChildren(...rows.map(({ name, directory }) => {
      const row = document.createElement(directory ? 'button' : 'label');
      const label = document.createElement('span');
      label.textContent = name;
      row.title = name;
      if (directory) {
        row.type = 'button';
        row.append(icon('folder'), label, icon('chevron'));
        row.onclick = () => void load(join(folder, name));
      } else {
        const itemPath = join(dir, name);
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.checked = selected.has(itemPath);
        check.onchange = () => {
          if (check.checked) selected.set(itemPath, {name, read: signal => readFnOSAnimation(itemPath, signal)});
          else selected.delete(itemPath);
          selectionChanged();
        };
        row.append(check, label);
      }
      return row;
    }));
    more.hidden = !cursor;
  }

  // 读取当前目录或下一页，并沿用贴图选择器的目录授权提示。
  async function load(next, append = false) {
    const signal = begin();
    folder = next;
    if (!append) { entries.clear(); cursor = null; list.scrollTop = 0; }
    path.textContent = join(base, folder);
    up.disabled = !folder;
    more.disabled = true;
    grant.hidden = true;
    grant.disabled = false;
    draw();
    status.textContent = '正在读取目录…';
    list.setAttribute('aria-busy', 'true');
    try {
      const result = await listModelDirectory(file, folder, cursor, signal, 'animation');
      if (signal.aborted) return;
      for (const entry of result.entries) entries.set(entry.name, entry);
      cursor = result.nextCursor;
      draw();
      status.textContent = entries.size ? '' : cursor ? '可继续查看后面的文件。' : '此目录没有 FBX 动画或子文件夹。';
    } catch (error) {
      if (signal.aborted) return;
      grant.hidden = !['DIRECTORY_GRANT_REQUIRED', 'PACKAGE_DENIED', 'GRANT_REQUIRED'].includes(error.code);
      status.textContent = grant.hidden ? error.message : '授权后可浏览当前目录中的动画。';
    } finally {
      if (!signal.aborted) { more.disabled = false; list.removeAttribute('aria-busy'); }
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
      if (!signal.aborted) status.textContent = error.message;
    } finally {
      if (!signal.aborted) grant.disabled = false;
    }
  };
  up.onclick = () => void load(parent(folder));
  more.onclick = () => void load(folder, true);
  confirm.onclick = () => { const choices = [...selected.values()]; close(); onChoose(choices); };
  $('animation-from-local').onclick = () => { close(); onLocal(); };
  dialog.onclose = () => { if (!dialog.open) close(); };

  // 每次打开时回到模型目录。
  function open(model) {
    file = model;
    base = parent(fnOSFilePath(model));
    selected.clear();
    selectionChanged();
    dialog.showModal();
    void load('');
  }

  // 切换模型或关闭弹窗时取消目录任务。
  function close() {
    pending?.abort();
    if (dialog.open) dialog.close();
  }

  return { open, close };
}
