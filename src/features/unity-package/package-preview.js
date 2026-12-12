import { FnOSFailure, openFnOSPackageSource } from '../../platform/fnos/fnos.js';

// 目录与当前子资源共享一次清单扫描，离开资源包时释放缓存。
export function createPackagePreview({ surface, feedback, onNasFailure, onRetry, onOpen }) {
  const actions = document.getElementById('package-actions');
  const cancel = document.getElementById('cancel-package');
  const retry = document.getElementById('retry-package');
  const pane = document.getElementById('package-pane');
  const status = document.getElementById('status');
  let view, activeRead, owner, contents;

  cancel.onclick = () => activeRead?.abort();
  retry.onclick = () => onRetry();
  function clear(next) {
    activeRead?.abort();
    activeRead = null;
    pane.inert = false;
    actions.hidden = true;
    if (owner && (next === owner || next?.parentPackage === owner)) return;
    view?.clear();
    owner = contents = null;
  }

  function begin(message, detail) {
    activeRead?.abort();
    activeRead = new AbortController();
    feedback(message, detail);
    status.textContent = message;
    actions.hidden = cancel.hidden = false;
    retry.hidden = true;
    return activeRead;
  }

  function finish(controller) {
    controller.abort();
    if (activeRead !== controller) return;
    activeRead = null;
    pane.inert = false;
    cancel.hidden = true;
    actions.hidden = retry.hidden;
  }

  async function openEntry(entry, kind) {
    if (!owner || activeRead) return;
    view.error('');
    pane.inert = true;
    const controller = begin(kind === 'model' ? '正在读取包内模型…' : '正在读取包内贴图…', entry.path);
    const { signal } = controller;
    let asset;
    try {
      asset = await contents.open(entry, signal);
      signal.throwIfAborted();
      if (activeRead !== controller) return;
      asset.parentPackage = owner;
    } catch (error) {
      if (activeRead !== controller) return;
      feedback();
      status.textContent = signal.aborted ? '已取消读取' : '打开失败';
      if (!signal.aborted) view.error(error.message);
      return;
    } finally {
      finish(controller);
    }
    onOpen(asset);
  }

  function reveal() {
    surface('package');
    feedback();
    status.textContent = '资源包目录已就绪';
  }

  async function show(asset, isCurrent) {
    if (owner === asset && contents) {
      reveal();
      view.resume();
      return;
    }
    const controller = begin('正在读取 Unity 资源包目录…');
    const { signal } = controller;
    const current = () => activeRead === controller && isCurrent();
    try {
      const [{ inspectUnityPackage }, { createPackageBrowser }, { createPackageAssets }] = await Promise.all([
        import('./unity-package.js'), import('./package-browser.js'), import('./package-assets.js'),
      ]);
      if (!current()) return;
      signal.throwIfAborted();
      const cache = {};
      async function scan(extractGuids, readSignal) {
        const source = asset.nasPath ? await openFnOSPackageSource(asset.nasPath, readSignal, cache) : asset.file;
        return inspectUnityPackage(source, readSignal, { includeGuids: true, includePreviews: !extractGuids, extractGuids });
      }
      const result = await scan(undefined, signal);
      if (!current()) return;
      signal.throwIfAborted();
      view ??= createPackageBrowser(pane, openEntry);
      view.show(asset.filename, result);
      contents = createPackageAssets(result.entries, scan);
      owner = asset;
      reveal();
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
      finish(controller);
    }
  }
  return { show, clear };
}
