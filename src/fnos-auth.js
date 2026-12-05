// The grant always goes through the official fnOS UI. For standalone web,
// keep the original file and random state in this tab across the _self redirect.
import { TrimApp } from '@trimjs/web-app';

const appName = 'prismstudio';
const entry = '/app/prismstudio/preview_v21.html';
const pendingKey = 'prismstudio:v02:pending-grant';
let sdk;
export function fnOSClient() {
  if (!sdk) {
    sdk = new TrimApp();
    // Parsing callback parameters does not require a connected desktop bridge.
    sdk.ready().catch(() => {});
  }
  return sdk;
}

function filePath(path) {
  return typeof path === 'string' && path.startsWith('/') && !/[\x00-\x1f\\]/.test(path) &&
    !path.split('/').some(segment => segment === '..' || segment === '.') &&
    /\.(?:unitypackage|fbx|obj|glb|gltf|sbsar|spsm|png|jpe?g|webp|avif|gif|bmp)$/i.test(path);
}

export function readLaunch() {
  const url = new URL(location.href);
  if (!url.pathname.startsWith('/app/prismstudio/')) return null;
  const params = url.searchParams;
  if (!params.has('status') && !params.has('state')) {
    const path = params.get('path');
    return path ? {path, valid: filePath(path)} : null;
  }
  const result = fnOSClient().parseAppAuthCallback(url);
  let saved;
  try { saved = JSON.parse(sessionStorage.getItem(pendingKey)); } catch {}
  if (!saved || !filePath(saved.path) || result.state !== saved.state ||
      (result.appName && result.appName !== appName) || (result.method && result.method !== saved.method) ||
      (Date.now() - saved.created > 1800000)) {
    return {path: '', valid: false, error: '授权返回信息已过期，请从飞牛文件管理重新打开文件。'};
  }
  sessionStorage.removeItem(pendingKey);
  history.replaceState(null, '', entry + '?' + new URLSearchParams({path: saved.path}));
  return {path: saved.path, valid: true, cancelled: result.status !== 'success'};
}

export async function grantAccess(path, directory, routeOnly = false) {
  if (!filePath(path)) throw new Error('请选择可预览的文件后申请授权。');
  const app = fnOSClient();
  try { await app.ready(); }
  catch (error) {
    // A LAN HTTP iframe can have the correct gateway and no desktop bridge.
    // buildAppAuthUrl works independently of that handshake.
    if (!app.isWeb) throw error;
    routeOnly = true;
  }
  const method = directory ? 'pickUserFile' : 'authorizeUserFile';
  const params = directory ? {directory: true, sidebarGroup: ['myFiles', 'otherShare', 'favorites']} : {path};
  if (app.isStandaloneWeb || routeOnly) {
    // getRandomValues is available on LAN HTTP origins, including same-origin frames.
    const state = [...crypto.getRandomValues(new Uint8Array(20))].map(b => b.toString(16).padStart(2, '0')).join('');
    const url = new URL(await app.buildAppAuthUrl(method, {appName, ...params, state, redirectUri: entry}));
    if (url.origin !== location.origin) throw new Error('请通过同一飞牛桌面的文件管理重新打开当前文件。');
    sessionStorage.setItem(pendingKey, JSON.stringify({state, path, method, created: Date.now()}));
    location.assign(url.href);
    return 'navigating';
  }
  let reply;
  try {
    reply = directory ? await app.pickUserFile({...params, title: '选择包含模型与 Textures 的素材目录', okText: '授权所选目录'}) :
      await app.authorizeUserFile(path);
  } catch (error) {
    const hint = app.isWeb ? '也可点击「使用系统授权页」重试。' : '请检查飞牛 App 版本。';
    const failure = new Error('飞牛授权窗口未能完成请求。' + hint + (error?.message ? '\n' + error.message : ''));
    failure.allowRoute = app.isWeb;
    throw failure;
  }
  if (!reply) return 'cancel';
  if (reply.code !== 0) throw new Error('飞牛授权返回 ' + reply.code + (reply.msg ? ' · ' + reply.msg : ''));
  // SDK releases return either true or an array of granted paths.
  if (reply.data === true || (Array.isArray(reply.data) && (directory ? reply.data.length > 0 : reply.data.includes(path)))) return 'granted';
  return 'cancel';
}


