import { FnOSFailure, openFnOSPackageStream } from '../../platform/fnos/fnos.js';

// 管理 Unity 资源包的扫描与目录预览。
export function createPackagePreview({ surface, feedback, onNasFailure, onRetry }) {
  const actions = document.getElementById('package-actions');
  const cancel = document.getElementById('cancel-package');
  const retry = document.getElementById('retry-package');
  const status = document.getElementById('status');
  let view, activeRead;

  // 手动取消要显示“重试”。切到别的文件时，旧任务则不能再改界面。
  cancel.onclick = () => activeRead?.abort();
  retry.onclick = () => onRetry();
  // 取消扫描并清理资源包预览。
  function clear() {
    activeRead?.abort();
    activeRead = null;
    view?.clear();
    actions.hidden = true;
  }

  // 启动当前资源包的扫描并展示目录。
  async function show(asset, isCurrent) {
    activeRead?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    activeRead = controller;
    const current = () => activeRead === controller && isCurrent();
    feedback('正在读取 Unity 资源包目录…');
    status.textContent = '正在读取资源包';
    actions.hidden = false;
    cancel.hidden = false;
    retry.hidden = true;
    try {
      const [{ inspectUnityPackage }, { createPackageBrowser }] = await Promise.all([
        import('./unity-package.js'), import('./package-browser.js'),
      ]);
      if (!current()) return;
      signal.throwIfAborted();
      const source = asset.nasPath ? await openFnOSPackageStream(asset.nasPath, signal) : asset.file;
      const result = await inspectUnityPackage(source, signal);
      if (!current()) return;
      signal.throwIfAborted();
      view ??= createPackageBrowser(document.getElementById('package-pane'));
      view.show(asset.filename, result);
      surface('package');
      feedback();
      status.textContent = '资源包目录已就绪';
    } catch (error) {
      if (!current()) return;
      if (asset.nasPath && error instanceof FnOSFailure && !signal.aborted) {
        onNasFailure(error.code, error.message);
        return;
      }
      feedback(signal.aborted ? '已取消读取资源包' : '无法显示资源包目录', signal.aborted ? '' : error.message);
      status.textContent = signal.aborted ? '已取消读取' : '打开失败';
      retry.hidden = false;
    } finally {
      controller.abort();
      if (activeRead === controller) {
        activeRead = null;
        cancel.hidden = true;
        actions.hidden = retry.hidden;
      }
    }
  }

  return { show, clear };
}
