import { grantAccess, previewURL, readLaunch } from './fnos-auth.js';
import { pickFnOSAsset } from './fnos-texture-picker.js';
import { fileGrantCodes, isFnOS, loadFnOSSelection } from './fnos.js';
import { extension, modelFormats } from '../../app/preview-formats.js';

const $ = id => document.getElementById(id);
const nasHint = {
  GATEWAY_IDENTITY: '请从已登录的飞牛桌面重新打开当前文件。',
  USER_ACL: '请让文件所有者或管理员为当前账号开通读取权限，然后重试。',
  PACKAGE_DENIED: '请点击「授权此文件」，在飞牛确认窗口允许QV素材预览读取它。',
  ACCESS_DENIED: '请确认文件可读，再向飞牛申请当前文件的读取权限。',
  GRANT_REQUIRED: '此位置需要素材目录授权。请选择包含此资产的目录，然后重新读取。',
  PLATFORM_API: '无法查询飞牛权限服务，请检查系统版本及应用权限。',
  PATH: '此路径无法通过文件入口访问，请从文件管理重新打开。',
  NOT_FOUND: '请确认文件仍在原位置，或从本机选择一份副本。',
  TOO_LARGE: '模型或贴图超出本次预览的读取上限。',
  NETWORK: '请检查与飞牛的连接，然后重新读取。',
  AUTH_CANCELLED: '本次授权未完成，可以重新申请或从本机选择文件。',
};

// 处理从飞牛文件管理发起的预览流程。
export function createFnOSLaunch({ surface, feedback, note, modelProgress, importFiles, openPackage }) {
  let launch, nasFile, request, picker, revision = 0, lastFailure = '', grantDirectory = false;
  // 取消当前飞牛文件的读取。
  function cancel() {
    revision++;
    request?.abort();
    picker?.abort();
  }
  // 选择器取消或返回不支持的文件时，保留当前预览。
  const openNas = $('open-nas');
  openNas.hidden = !isFnOS();
  openNas.onclick = async () => {
    if (openNas.hidden || picker) return;
    const controller = new AbortController();
    picker = controller;
    openNas.disabled = true;
    try {
      const path = await pickFnOSAsset(controller.signal);
      if (!path || controller.signal.aborted) return;
      location.assign(previewURL(path));
      cancel();
    } catch (error) {
      if (!controller.signal.aborted) $('status').textContent = error.message;
    } finally {
      picker = null;
      openNas.disabled = false;
    }
  };
  // 从当前飞牛路径提取文件名。
  function filename() { return launch.path?.split('/').pop() || ''; }
  // 更新当前预览标题。
  function updateTitle() { document.title = (filename() || '飞牛文件') + ' · QV素材预览'; }
  // 显示文件读取失败及重试入口。
  function showReadFailure(code, message, route = false) {
    modelProgress();
    lastFailure = code;
    surface('none');
    updateTitle();
    note();
    feedback('无法打开飞牛文件');
    $('nas-actions').hidden = false;
    $('grant-file').hidden = !launch.valid || !fileGrantCodes.has(code);
    $('grant-dir').hidden = !launch.valid || !(fileGrantCodes.has(code) || code === 'GRANT_REQUIRED');
    $('retry-nas').hidden = !launch.valid;
    $('grant-route').hidden = !route;
    const hint = code === 'TOO_LARGE' && /\.unitypackage$/i.test(launch.path || '')
      ? 'Unity 资源包的压缩文件大小上限为 4 GiB。' : nasHint[code];
    const explanations = [...new Set([message, hint].filter(Boolean))];
    if (launch.valid && /\.fbx$/i.test(launch.path) && !$('grant-dir').hidden)
      explanations.push('FBX 使用外置贴图时，可单独选择包含模型与 Textures 的素材目录。');
    $('nas-detail').textContent = filename() + '\n' + explanations.join('\n') + '（' + code + '）';
    $('status').textContent = '飞牛文件读取失败';
  }
  // 读取当前飞牛文件并打开预览。
  async function readCurrent() {
    cancel();
    const id = revision;
    const controller = new AbortController();
    request = controller;
    $('nas-actions').hidden = true;
    $('grant-textures').hidden = true;
    surface('none');
    updateTitle();
    const openingModel = modelFormats.has(extension(launch.path));
    modelProgress(openingModel ? '正在从飞牛读取模型…' : '');
    feedback(openingModel ? '' : '正在从飞牛读取资产…');
    $('status').textContent = '正在读取飞牛文件';
    note();
    try {
      // Unity 包可能很大，这里只交路径，交给资源包模块边读边列目录。
      if (/\.unitypackage$/i.test(launch.path))
        return openPackage({ kind: 'package', filename: filename(), nasPath: launch.path });
      const found = await loadFnOSSelection(launch.path, controller.signal, (path, primary) => {
        if (openingModel) modelProgress((primary ? '正在读取模型 · ' : '正在读取几何依赖 · ') + path.split('/').pop());
        else feedback(primary ? '正在从飞牛读取资产…' : '正在读取关联文件…', path.split('/').pop());
      }, openingModel);
      // 用户已经切了别的文件，飞牛晚回来的结果就别接进来了。
      if (id !== revision || !found.length) return;
      nasFile = found[0];
      request = null;
      importFiles(found, nasFile);
    } catch (error) {
      if (id === revision) showReadFailure(error.code || 'NETWORK', error.message);
    } finally {
      if (request === controller) request = null;
    }
  }
  // 请求访问授权后重新尝试读取。
  async function requestGrant(directory, route = false) {
    const id = ++revision;
    const textureAction = !$('grant-textures').hidden;
    grantDirectory = directory;
    const buttons = ['grant-file', 'grant-dir', 'grant-route', 'grant-textures'].map($);
    buttons.forEach(button => { button.disabled = true; });
    try {
      $('status').textContent = '等待飞牛授权确认';
      const result = await grantAccess(launch.path, directory, route);
      if (id !== revision || result === 'navigating') return;
      if (result === 'granted') return await readCurrent();
      if (textureAction) $('status').textContent = '已取消贴图目录授权';
      else showReadFailure('AUTH_CANCELLED', '');
    } catch (error) {
      if (id !== revision) return;
      if (textureAction) {
        $('status').textContent = '贴图目录授权未完成';
        note(error.message + '\n可使用「导入文件夹」打开模型和 Textures。');
      } else showReadFailure(lastFailure || 'PACKAGE_DENIED', error.message, error.allowRoute);
    } finally {
      buttons.forEach(button => { button.disabled = false; });
    }
  }

  $('grant-file').onclick = () => requestGrant(false);
  $('grant-dir').onclick = $('grant-textures').onclick = () => requestGrant(true);
  $('grant-route').onclick = () => requestGrant(grantDirectory, true);
  $('retry-nas').onclick = readCurrent;
  $('recover-local').onclick = () => $('same-file').click();
  $('same-file').onchange = event => {
    const picked = event.target.files[0];
    if (picked) {
      if (launch?.valid && picked.name !== filename())
        $('nas-detail').textContent = '请选择同名文件，或通过顶部「打开文件」选择其他素材。';
      else importFiles([picked], picked);
    }
    event.target.value = '';
  };

  return {
    cancel, showReadFailure,
    // 本机也可能选到同名模型，这里只认飞牛读回来的那份文件。
    isSourceFile(file) { return !!nasFile && file === nasFile; },
    // 根据飞牛启动参数开始加载。
    start() {
      if (!isFnOS() || !location.search) return false;
      launch = readLaunch();
      if (!launch) return false;
      if (!launch.valid) showReadFailure('PATH', launch.error || '文件入口参数无效。');
      else if (launch.cancelled) showReadFailure('AUTH_CANCELLED', '');
      else void readCurrent();
      return true;
    },
  };
}
