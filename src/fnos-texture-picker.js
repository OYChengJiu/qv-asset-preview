import { fnOSClient } from './fnos-auth.js';
import { isFnOS, readFnOSTexture } from './fnos.js';

const app = isFnOS() ? fnOSClient() : null;
const appName = 'prismstudio';
const callback = '/app/prismstudio/pick_texture_v21.html';
const options = {
  directory: false,
  accept: ['.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif', '.bmp'],
  sidebarGroup: ['myFiles', 'otherShare', 'favorites', 'external', 'remote', 'team', 'storage'],
};

// Start host discovery before the click. A fresh browser gesture is required to open a web picker.
let host = 'pending';
const ready = app?.ready().then(() => { host = app.isStandaloneWeb ? 'route' : 'bridge'; },
  () => { host = app.isWeb ? 'route' : 'unavailable'; });

function untilAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, {once: true});
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}

function waitForCallback(popup, state, method, signal) {
  return new Promise((resolve, reject) => {
    function finish(operation, value) {
      window.removeEventListener('message', receive);
      signal?.removeEventListener('abort', cancel);
      clearInterval(timer);
      operation(value);
    }
    const cancel = () => finish(resolve, null);
    function receive(event) {
      if (event.source !== popup || event.origin !== location.origin ||
          event.data?.type !== 'prismstudio:texture-result' || typeof event.data.query !== 'string') return;
      const params = new URLSearchParams(event.data.query);
      const result = app.parseAppAuthCallback(params);
      if (result.state !== state || (params.has('method') && result.method !== method) ||
          (params.has('appName') && result.appName !== appName)) return;
      if (result.status === 'cancel') return cancel();
      if (result.status === 'success' && method === 'authorizeUserFile') return finish(resolve, true);
      if (result.status !== 'success' || result.path?.length !== 1) {
        return finish(reject, new Error('飞牛未能返回一张已授权的图片，请重新选择。'));
      }
      finish(resolve, result.path[0]);
    }
    const timer = setInterval(() => { if (popup.closed) cancel(); }, 250);
    window.addEventListener('message', receive);
    signal?.addEventListener('abort', cancel, {once: true});
    if (signal?.aborted) cancel();
  });
}

async function requestPath(signal, directoryToAuthorize = null) {
  const method = directoryToAuthorize ? 'authorizeUserFile' : 'pickUserFile';
  const params = directoryToAuthorize ? {path: directoryToAuthorize} : options;
  // Reserve a window synchronously while the SDK is still discovering a web host.
  const popup = app.isWeb && host !== 'bridge' ? window.open('about:blank', '_blank', 'popup,width=920,height=680') : null;
  try {
    await untilAbort(ready, signal);
    if (host === 'route') {
      if (!popup) throw new Error('浏览器已拦截飞牛文件选择窗口，请允许当前站点弹出窗口后重试。');
      const state = [...crypto.getRandomValues(new Uint8Array(20))].map(n => n.toString(16).padStart(2, '0')).join('');
      const url = new URL(await untilAbort(app.buildAppAuthUrl(method,
        {appName, ...params, state, redirectUri: callback}), signal));
      if (url.origin !== location.origin) throw new Error('请通过同一飞牛桌面的文件管理重新打开模型。');
      if (popup.closed || signal?.aborted) return null;
      popup.location.replace(url.href);
      return await waitForCallback(popup, state, method, signal);
    }
    popup?.close();
    if (host !== 'bridge') throw new Error('飞牛文件选择器未就绪，请重新打开预览。');
    let result;
    try {
      const response = directoryToAuthorize ? app.authorizeUserFile(directoryToAuthorize)
        : app.pickUserFile({...options, multiple: false, title: '选择一张纹理贴图'});
      result = await untilAbort(response, signal);
    } catch (error) {
      if (signal?.aborted || !app.isWeb) throw error;
      host = 'route';
      throw new Error('飞牛文件选择器未能打开。再次点击可通过系统授权页选择图片。');
    }
    if (!result) return null;
    if (result.code !== 0) throw new Error('飞牛文件选择器返回 ' + result.code + (result.msg ? ' · ' + result.msg : ''));
    if (directoryToAuthorize) return result.data === true || (Array.isArray(result.data) && result.data.includes(directoryToAuthorize));
    if (!result.data?.length) return null;
    if (!Array.isArray(result.data) || result.data.length !== 1) throw new Error('请每次选择一张纹理贴图。');
    return result.data[0];
  } finally {
    if (popup && !popup.closed) popup.close();
  }
}

export async function pickFnOSTexture(signal, readFile = readFnOSTexture) {
  if (signal?.aborted) return null;
  if (!app) throw new Error('请从飞牛文件管理打开预览后选择 NAS 图片。');
  try {
    const path = await requestPath(signal);
    return path && !signal?.aborted ? await readFile(path, signal) : null;
  } catch (error) {
    if (signal?.aborted) return null;
    throw error;
  }
}

// The picker always confirms this known directory through the official fnOS UI.
export async function authorizeTextureDirectory(path, signal) {
  if (!app || !path || signal.aborted) return false;
  try {
    return Boolean(await requestPath(signal, path));
  } catch (error) {
    if (signal.aborted) return false;
    throw error;
  }
}
