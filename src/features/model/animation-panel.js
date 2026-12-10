import { fnOSFilePath } from '../../platform/fnos/fnos.js';
import { createAnimationSource } from './animation-source.js';

// 列出当前模型的动画，使用同一个播放状态更新每一行按钮。
export function createAnimationPanel(panel, onToggle, onImport) {
  const add = panel.querySelector('#animation-add');
  const input = panel.querySelector('#animation-files');
  const status = panel.querySelector('#animation-import-status');
  const listHost = panel.querySelector('#animation-clips');
  let rows = [];
  let current, asset, pending;
  const source = createAnimationSource(importFiles, () => input.click());

  add.onclick = () => fnOSFilePath(asset?.file) ? source.open(asset.file) : input.click();
  input.onchange = () => {
    const files = Array.from(input.files, file => ({ name: file.name, read: () => file }));
    input.value = '';
    void importFiles(files);
  };

  // 逐个下载并导入，单项失败时继续处理其余动作。
  async function importFiles(files) {
    const viewer = current;
    if (!files.length || !viewer || add.disabled) return;
    pending = new AbortController();
    const { signal } = pending;
    add.disabled = true;
    status.hidden = false;
    const failures = [];
    let added = 0;
    for (const [index, file] of files.entries()) {
      if (signal.aborted) return;
      status.textContent = `正在导入 ${index + 1}/${files.length} · ${file.name}`;
      try {
        const motion = await file.read(signal);
        if (signal.aborted) return;
        added += await viewer.addAnimations(motion);
      }
      catch (error) { failures.push(`${file.name} · ${error.message}`); }
    }
    if (signal.aborted) return;
    add.disabled = false;
    render(viewer);
    onImport();
    status.textContent = [added ? `已添加 ${added} 条动画` : '未添加动画', ...failures].join('\n');
  }

  // 保留列表与键盘焦点，只更新按钮的播放或暂停状态。
  function refresh({ index, playing }) {
    for (const row of rows) {
      const active = playing && row.index === index;
      const action = active ? '暂停' : '播放';
      row.button.textContent = action;
      row.button.setAttribute('aria-label', action + ' ' + row.name);
    }
  }

  // 为每条动画生成独立按钮，重名的动画也按原来的顺序显示。
  function render(viewer) {
    const clips = viewer.listAnimations();
    rows = [];
    if (!clips.length) {
      const empty = document.createElement('p');
      empty.className = 'inspector-empty';
      empty.textContent = viewer.getStats()?.hasSkeleton ? '当前模型没有动画，可添加 FBX 动作。' : '当前模型没有动画。';
      listHost.replaceChildren(empty);
      return;
    }
    const list = document.createElement('ul');
    list.className = 'animation-list';
    for (const { index, name } of clips) {
      const item = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = label.title = name;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'animation-play';
      button.onclick = () => onToggle(index);
      item.append(label, button);
      list.append(item);
      rows.push({ index, name, button });
    }
    listHost.replaceChildren(list);
    refresh(viewer.getAnimationState());
  }

  // 模型切换后重新构建列表，并让上一批导入的结果失效。
  function attach(viewer, nextAsset) {
    clear();
    current = viewer;
    asset = nextAsset;
    add.disabled = !viewer.getStats()?.hasSkeleton;
    add.title = add.disabled ? '请先打开一个带骨架的模型' : '可选择一个或多个 FBX 动画文件';
    render(viewer);
  }

  // 清除旧模型的动画列表。
  function clear() {
    pending?.abort();
    source.close();
    current = asset = null;
    rows = [];
    listHost.replaceChildren();
    status.hidden = true;
    status.textContent = '';
  }

  return { attach, clear, refresh };
}
