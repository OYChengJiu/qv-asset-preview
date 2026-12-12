// 授权始终经过飞牛官方界面。独立网页在当前标签页跳转时，
// 保留原始文件路径和随机状态值以供回调校验。
import { TrimApp } from '@trimjs/web-app';
import { supportsPreview } from '../../app/preview-formats.js';

const appName = 'prismstudio';
const entry = '/app/prismstudio/preview.html';
const pendingKey = 'prismstudio:v02:pending-grant';
let sdk;
// 获取并初始化飞牛桌面客户端。
export function fnOSClient() {
  if (!sdk) {
    sdk = new TrimApp();
    // 读取回调参数时无须连接桌面桥接。
    sdk.ready().catch(() => {});
  }
  return sdk;
}

// 解析飞牛传入的文件路径。
function filePath(path) {
  return typeof path === 'string' && path.startsWith('/') && !/[\x00-\x1f\\]/.test(path) &&
    !path.split('/').some(segment => segment === '..' || segment === '.') &&
    supportsPreview(path);
}

// 手动选择和授权返回都使用文件管理器的固定预览入口。
export function previewURL(path) {
  if (!filePath(path)) throw new Error('请选择支持预览的飞牛文件。');
  return entry + '?' + new URLSearchParams({path});
}

// 读取预览启动时的参数。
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
  history.replaceState(null, '', previewURL(saved.path));
  return {path: saved.path, valid: true, cancelled: result.status !== 'success'};
}

// 通过飞牛接口请求文件访问授权。
export async function grantAccess(path, directory, routeOnly = false) {
  if (!filePath(path)) throw new Error('请选择可预览的文件后申请授权。');
  const app = fnOSClient();
  try { await app.ready(); }
  catch (error) {
    // 局域网 HTTP 内嵌页面可能已接入正确网关，但仍没有桌面桥接。
    // 生成授权地址无须等待该桥接握手。
    if (!app.isWeb) throw error;
    routeOnly = true;
  }
  const method = directory ? 'pickUserFile' : 'authorizeUserFile';
  const params = directory ? {directory: true, sidebarGroup: ['myFiles', 'otherShare', 'favorites']} : {path};
  if (app.isStandaloneWeb || routeOnly) {
    // 局域网的 HTTP 页面及其同源内嵌页面均可调用 getRandomValues。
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
  // 不同版本的 SDK 会返回 true 或已授权路径数组。
  if (reply.data === true || (Array.isArray(reply.data) && (directory ? reply.data.length > 0 : reply.data.includes(path)))) return 'granted';
  return 'cancel';
}


