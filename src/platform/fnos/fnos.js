const prefix = '/app/prismstudio/';
const maxBatchBytes = 768 * 1024 * 1024;
const imageMime = {jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  avif: 'image/avif', gif: 'image/gif', bmp: 'image/bmp'};
const nasSelection = new WeakMap();

// 判断当前是否处在飞牛预览模式。
export function isFnOS() {
  return location.pathname.startsWith(prefix);
}

// 拼接飞牛的文件路径。
function joinedPath(parent, reference, encoded) {
  let name = reference.trim().replace(/^"(.*)"$/, '$1').replaceAll('\\', '/');
  if (encoded) {
    try { name = decodeURIComponent(name); } catch { return null; }
  }
  if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(name) || /[\x00-\x1f]/.test(name)) return null;
  const parts = [...parent.split('/').filter(Boolean)];
  for (const segment of name.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') parts.pop();
    else parts.push(segment);
  }
  return '/' + parts.join('/');
}

// MTL 的贴图选项排在文件名之前，解析时要保留路径内部的空格。
function mapReference(args) {
  let parts = args.trim().split(/\s+/);
  const arity = { '-bm': 1, '-boost': 1, '-clamp': 1, '-imfchan': 1, '-type': 1,
    '-texres': 1, '-blendu': 1, '-blendv': 1, '-cc': 1, '-mm': 2, '-colorspace': 1 };
  while (parts[0]?.startsWith('-')) {
    const option = parts.shift().toLowerCase();
    if (['-o', '-s', '-t'].includes(option)) {
      let i = 0;
      while (i++ < 3 && parts.length > 1 && Number.isFinite(Number(parts[0]))) parts.shift();
    } else if (option in arity) parts.splice(0, arity[option]);
    else return null;
  }
  return parts.join(' ');
}

// 整理需要读取的外部资源引用。
export async function references(file, ext, geometryOnly) {
  if (!['obj', 'gltf', 'mtl'].includes(ext)) return [];
  if (ext === 'gltf') {
    const gltf = JSON.parse(await file.text());
    return [...(gltf.buffers || []), ...(geometryOnly ? [] : gltf.images || [])]
      .map(item => item.uri).filter(uri => typeof uri === 'string' && !uri.startsWith('data:'));
  }
  if (geometryOnly && ext === 'mtl') return [];
  // OBJ 可能很大，分块查找少量材质库声明即可。
  const result = new Set();
  // 从一行 OBJ 或 MTL 文本中提取材质库或贴图路径。
  function line(text) {
    const match = /^\s*(mtllib|map_\w+|bump|norm|disp|decal|refl)\s+(.+)$/i.exec(text.replace(/\s+#.*$/, '').trim());
    if (!match) return;
    if (ext === 'obj' && match[1].toLowerCase() === 'mtllib') {
      // 同一条声明可以用空格列出多个 MTL 文件名。
      for (const name of match[2].match(/"[^"]+"|.+?\.mtl(?=\s|$)/gi) || []) result.add(name.trim());
    } else if (ext === 'mtl') {
      const value = mapReference(match[2]);
      if (value) result.add(value);
    }
  }
  const reader = file.stream().getReader(), decoder = new TextDecoder();
  let remaining = '';
  while (true) {
    const {value, done} = await reader.read();
    const lines = (remaining + decoder.decode(value, {stream: !done})).split('\n');
    remaining = lines.pop();
    lines.forEach(line);
    if (done) break;
  }
  line(remaining);
  return [...result];
}

// 向飞牛预览服务发出读取请求。
function request(endpoint, target, signal, etag, preview) {
  const query = new URLSearchParams({path: target});
  if (preview) query.set('preview', preview);
  return fetch(prefix + 'api/' + endpoint + '?' + query, {
    credentials: 'same-origin', cache: 'no-store', signal, headers: etag ? {'If-None-Match': etag} : undefined,
  });
}

export class FnOSFailure extends Error {
  // 构造带错误代码的飞牛访问异常。
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const statusCode = {401: 'GATEWAY_IDENTITY', 403: 'ACCESS_DENIED', 404: 'NOT_FOUND', 413: 'TOO_LARGE', 503: 'PLATFORM_API'};
export const fileGrantCodes = new Set(['PACKAGE_DENIED', 'ACCESS_DENIED', 'AUTH_CANCELLED']);
// 主文件能打开时，缺贴图之类的提示一起放到预览下面。
export function fnOSWarning(file) {
  const warning = nasSelection.get(file)?.budget.warnings;
  return warning?.size ? [...warning].join('\n') : '';
}

// 校验飞牛文件接口的响应状态。
async function checkFileResponse(response) {
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    throw new FnOSFailure(details.code || statusCode[response.status] || 'HTTP_' + response.status,
      details.error || '飞牛未能读取文件。');
  }
  if (response.headers.get('content-type')?.includes('text/html'))
    throw new FnOSFailure('GATEWAY_IDENTITY', '当前飞牛登录状态已失效，请回到飞牛桌面重新登录并打开文件。');
}

// 小包仅在当前预览期间缓存压缩数据。重新读取时仍由飞牛核验权限和文件版本。
export async function openFnOSPackageSource(path, signal, cache) {
  try {
    const response = await request('file', path, signal, cache.blob && cache.etag);
    if (response.status === 304 && cache.blob) return cache.blob;
    await checkFileResponse(response);
    if (!response.body) throw new FnOSFailure('NETWORK', '未收到 Unity 资源包的数据。');
    const etag = response.headers.get('etag');
    if (cache.etag && cache.etag !== etag) {
      await response.body.cancel();
      throw new FnOSFailure('CHANGED', '资源包已更新，请重新打开资源包。');
    }
    cache.etag = etag;
    const size = Number(response.headers.get('content-length'));
    if (etag && size > 0 && size <= 64 * 1024 * 1024 && !response.headers.has('content-encoding')) {
      cache.blob = await response.blob();
      return cache.blob;
    }
    return response.body;
  } catch (error) {
    if (signal.aborted || error instanceof FnOSFailure) throw error;
    throw new FnOSFailure('NETWORK', '与飞牛的连接中断，请重新读取。');
  }
}

// 主文件读不到就报错，缺了配套文件还能先看模型。
async function readAsset(target, budget, required, signal, previous) {
  const timeout = new AbortController();
  const requestSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  const idleMs = budget.idleMs ?? (required ? 25000 : 8000);
  let timer;
  // 每收到一块数据就重新计时，大文件一直在传就继续等。
  function onProgress() {
    clearTimeout(timer);
    timer = setTimeout(() => timeout.abort(), idleMs);
  }
  try {
    const saved = nasSelection.get(previous);
    const etag = saved?.target === target ? saved.etag : '';
    onProgress();
    const response = await request('file', target, requestSignal, etag);
    onProgress();
    if (response.status === 304 && etag) return previous;
    await checkFileResponse(response);
    const declaredSize = Number(response.headers.get('content-length')) || 0;
    const limit = budget.limit ?? maxBatchBytes;
    if (budget.total + declaredSize > limit) {
      await response.body?.cancel();
      throw new FnOSFailure('TOO_LARGE', '模型和关联贴图超过 768 MiB 预览上限。');
    }
    let size = 0;
    const body = response.body?.pipeThrough(new TransformStream({
      // 转发流数据并累计进度。
      transform(chunk, stream) {
        onProgress();
        size += chunk.byteLength;
        if (budget.total + size > limit)
          throw new FnOSFailure('TOO_LARGE', '模型和关联贴图超过预览大小上限。');
        stream.enqueue(chunk);
      },
    }), { signal: requestSignal });
    const blob = await new Response(body).blob();
    budget.total += blob.size;
    const name = target.split('/').pop(), ext = name.split('.').pop().toLowerCase();
    // 没有源文件时间时不把本次下载时间误报为素材修改时间。
    const lastModified = Date.parse(response.headers.get('last-modified')) || 0;
    const file = new File([blob], name, {type: imageMime[ext] || '', lastModified});
    Object.defineProperty(file, 'webkitRelativePath', {value: target.slice(1)});
    nasSelection.set(file, {target, budget, etag: response.headers.get('etag')});
    return file;
  } catch (error) {
    if (signal?.aborted) throw error;
    if (timeout.signal.aborted) {
      if (required) throw new FnOSFailure('TIMEOUT', '飞牛读取超时，请点击「重试」重新读取文件。');
      budget.stalled = true;
    }
    if (required) throw error instanceof FnOSFailure ? error :
      new FnOSFailure('NETWORK', '与飞牛的连接中断，请检查网络后重试。');
    budget.warnings.add('部分关联文件未能读取。外置贴图请保留在原来的 Textures 目录，可导入整个资产文件夹。');
    return null;
  } finally {
    clearTimeout(timer);
  }
}
// 取得预览文件在飞牛中的原始路径。
export function fnOSFilePath(file) {
  return nasSelection.get(file)?.target || '';
}

// 分页读取模型附近的配套目录。
export async function listModelDirectory(file, folder, cursor, signal, kind = 'texture') {
  const path = fnOSFilePath(file);
  if (!path) throw new FnOSFailure('PATH', '当前文件没有飞牛目录。');
  const query = new URLSearchParams({path, folder, kind});
  if (cursor) query.set('cursor', cursor);
  const res = await fetch(prefix + 'api/model-directory?' + query, {credentials: 'same-origin', cache: 'no-store', signal});
  const data = await res.json().catch(() => null);
  if (!res.ok || !Array.isArray(data?.entries)) {
    throw new FnOSFailure(data?.code || statusCode[res.status] || 'NETWORK', data?.error || '未能读取模型目录。');
  }
  return data;
}

// 通过飞牛文件接口读取选中的 FBX，复用文件权限检查和分块下载。
export function readFnOSAnimation(path, signal) {
  return readAsset(path, {total: 0, lazy: new Map(), warnings: new Set()}, true, signal);
}

// 从飞牛读取贴图原文件。
export function readFnOSTexture(path, signal, previous, limit) {
  if (typeof path !== 'string' || !path.startsWith('/') || /[\x00-\x1f\\]/.test(path) ||
      path.slice(1).split('/').some(part => !part || part === '..' || part === '.') ||
      !Object.hasOwn(imageMime, path.split('.').pop().toLowerCase())) {
    throw new FnOSFailure('PATH', '请选择一张 PNG、JPEG、WebP、AVIF、GIF 或 BMP 图片。');
  }
  return readAsset(path, {total: 0, lazy: new Map(), warnings: new Set(), limit,
    idleMs: limit ? 8000 : undefined}, true, signal, previous);
}

// 转换后的 FBX 和 GLB 有时要到渲染时才会提供其他资源地址。
export async function fetchFnOSDependency(primary, resourceUri, signal) {
  const selection = nasSelection.get(primary);
  if (!selection || !resourceUri) return null;
  const {target, budget} = selection;
  const resolved = joinedPath(target.slice(0, target.lastIndexOf('/')), resourceUri, true);
  if (!resolved || !/\.(?:png|jpe?g|webp|gif|avif|bmp|ktx2|bin)$/i.test(resolved)) return null;
  if (!budget.lazy.has(resolved)) {
    const loading = readAsset(resolved, budget, false, signal).catch(error => {
      budget.lazy.delete(resolved);
      throw error;
    });
    budget.lazy.set(resolved, loading);
  }
  return budget.lazy.get(resolved);
}

// 收集当前文件对应的配套资源路径。
async function companionPaths(path, signal, budget) {
  try {
    const deadline = AbortSignal.timeout(5000);
    const response = await request('companions', path, signal ? AbortSignal.any([signal, deadline]) : deadline);
    if (!response.ok) throw new Error();
    const root = path.slice(0, path.lastIndexOf('/') + 1);
    return [...new Set((await response.json()).filter(name =>
      typeof name === 'string' && !name.startsWith('/') && !name.split(/[\\/]/).includes('..'))
      .map(name => joinedPath(root, name, false)).filter(Boolean))].slice(0, 127);
  } catch {
    signal?.throwIfAborted();
    budget.warnings.add('关联文件目录不可读。如需外置贴图，可导入包含模型与 Textures 的资产文件夹。');
    return [];
  }
}

// 请求飞牛服务生成贴图缩略图。
export async function readFnOSTexturePreview(path, edge, signal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(4500)]);
  try {
    const response = await request('file', path, deadline, undefined, edge);
    if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0] !== 'image/png') {
      await response.body?.cancel();
      return null;
    }
    const blob = await response.blob();
    if (!blob.size || blob.size > 2 * 1024 * 1024) return null;
    const file = new File([blob], path.split('/').pop(), {type: 'image/png'});
    Object.defineProperty(file, 'webkitRelativePath', {value: path.slice(1)});
    return file;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

// 为飞牛模型加载关联贴图。
export async function loadFnOSModelTextures(primary, signal, progress, showPreview) {
  const selection = nasSelection.get(primary);
  if (!selection || !/\.fbx$/i.test(primary.name)) return [];
  const { target, budget } = selection;
  const paths = (await companionPaths(target, signal, budget)).filter(path => Object.hasOwn(imageMime, path.split('.').pop().toLowerCase()));
  const previews = [];
  if (showPreview && paths.length) {
    const deadline = AbortSignal.timeout(6500);
    const previewSignal = AbortSignal.any([signal, deadline]);
    for (let index = 0; index < paths.length && !deadline.aborted; index += 3) {
      progress?.('正在读取低分辨率贴图…', index, paths.length);
      const batch = await Promise.allSettled(paths.slice(index, index + 3)
        .map(path => readFnOSTexturePreview(path, 512, previewSignal)));
      signal.throwIfAborted();
      previews.push(...batch.flatMap(item => item.status === 'fulfilled' && item.value ? [item.value] : []));
    }
    if (previews.length) await showPreview(previews);
  }
  const files = [];
  for (const [index, path] of paths.entries()) {
    signal.throwIfAborted();
    progress?.('正在加载高清贴图…', index, paths.length);
    const file = await (budget.lazy.get(path) ?? readAsset(path, budget, false, signal));
    budget.lazy.set(path, file);
    if (file) files.push(file);
    if (budget.stalled) {
      budget.stalled = false;
      break;
    }
  }
  // 哪张高清图没读到，就留着那张的缩略图。
  const fullPaths = new Set(files.map(file => file.webkitRelativePath));
  files.push(...previews.filter(file => !fullPaths.has(file.webkitRelativePath)));
  return files;
}

// 读取飞牛入口选中的文件及相关素材。
export async function loadFnOSSelection(path = new URLSearchParams(location.search).get('path'), signal, onFile, geometryOnly = false) {
  if (!isFnOS() || !path) return [];
  const queue = [path], seen = new Set(), files = [];
  const budget = {total: 0, lazy: new Map(), warnings: new Set()};
  for (let i = 0; i < queue.length && seen.size < 128; i++) {
    const target = queue[i];
    if (seen.has(target)) continue;
    seen.add(target);
    signal?.throwIfAborted();
    onFile?.(target, i === 0);
    const file = await readAsset(target, budget, i === 0, signal);
    if (!file) {
      if (budget.stalled) {
        budget.lazy.set(target, null);
        budget.stalled = false;
        if (/\.(fbx|sbsar|spsm)$/i.test(path)) break;
      }
      continue;
    }
    const ext = file.name.split('.').pop().toLowerCase();
    budget.lazy.set(target, file);
    files.push(file);
    const parent = target.slice(0, target.lastIndexOf('/'));
    for (const ref of await references(file, ext, geometryOnly).catch(() => [])) {
      const dep = joinedPath(parent, ref, ext === 'gltf');
      if (geometryOnly && dep && Object.hasOwn(imageMime, dep.split('.').pop().toLowerCase())) continue;
      if (dep && !seen.has(dep)) queue.push(dep);
    }
    if (i === 0 && (['sbsar', 'spsm'].includes(ext) || (ext === 'fbx' && !geometryOnly)))
      queue.push(...await companionPaths(target, signal, budget));
  }
  return files;
}

