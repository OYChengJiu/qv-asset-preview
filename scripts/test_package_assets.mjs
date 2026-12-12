import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPackageAssets, packageKind } from '../src/features/unity-package/package-assets.js';
import { packageLimits } from '../src/features/unity-package/unity-package-reader.js';
import { FnOSFailure, openFnOSPackageSource } from '../src/platform/fnos/fnos.js';

function entry(n, path, size = 1) {
  return { guid: n.toString(16).padStart(32, '0'), path, size, directory: false };
}

test('包内仅有效模型和贴图可直接预览，扩展名不区分大小写', async () => {
  for (const ext of ['FBX', 'obj', 'GLB', 'gltf', 'stp', '3dm'])
    assert.equal(packageKind(entry(1, 'Assets/模型.' + ext)), 'model');
  for (const ext of ['JpG', 'png', 'webp', 'tga', 'PSD', 'dds', 'exr', 'hdr'])
    assert.equal(packageKind(entry(1, 'Assets/贴图.' + ext)), 'texture');
  const valid = entry(1, 'Assets/model.fbx');
  const assets = createPackageAssets([], assert.fail);
  for (const item of [null, { ...valid, guid: '' }, { ...valid, directory: true }, { ...valid, size: null },
    { ...valid, size: 0 }, entry(2, 'Assets/empty.fbx/file'), entry(3, 'a.mat'), entry(4, 'audio.wav')]) {
    assert.equal(packageKind(item), '');
    await assert.rejects(assets.open(item, new AbortController().signal), /不支持/);
  }
});

test('同名和同路径按 GUID 分开，模型只预取引用，手动选择的贴图按需读取', async () => {
  const doc = JSON.stringify({ images: [{ uri: '../T/a.png' }] });
  const model = entry(1, 'Assets/模型/房屋 甲.gltf', Buffer.byteLength(doc));
  const first = entry(2, 'Assets/组一/a.PNG'), second = entry(3, first.path);
  const related = entry(4, 'Assets/T/a.png'), other = entry(5, 'Assets/组二/a.PNG');
  const twin = entry(6, model.path, model.size);
  const entries = [model, first, second, related, other, twin, entry(7, 'a.mat'), entry(8, 'b.png', 0)];
  const calls = [], signal = new AbortController().signal;
  const assets = createPackageAssets(entries, async (ids, received) => {
    assert.equal(received, signal);
    calls.push(ids);
    const files = new Map(ids.map(id => [id, new Blob([id === model.guid || id === twin.guid ? doc : id.at(-1)])]));
    return { entries: entries.slice().reverse(), files };
  });
  const scene = await assets.open(model, signal);
  assert.equal(scene.kind, 'model');
  assert.equal(scene.filename, '房屋 甲.gltf');
  assert.equal(scene.packagePath, model.path);
  assert.deepEqual(scene.companions.map(file => file.webkitRelativePath), [model.path, related.path]);
  assert.deepEqual(scene.packageTextures, [first, second, related, other]);
  assert.deepEqual(calls, [[model.guid], [related.guid]]);
  const file = await scene.readPackageTexture(second, signal);
  assert.equal(file.name, 'a.PNG');
  assert.equal(file.type, 'image/png');
  assert.equal(file.webkitRelativePath, second.path);
  assert.equal(await file.text(), '3');
  const image = await assets.open(first, signal);
  assert.equal(image.kind, 'texture');
  assert.equal(await image.file.text(), '2');
  assert.deepEqual(calls.slice(2), [[second.guid], [first.guid]]);
  // 材质设置依赖最近模型的对象标识。同路径的另一个模型不能继承这些设置。
  assert.equal(await assets.open(model, signal), scene);
  assert.notEqual(await assets.open(twin, signal), scene);
});

test('重扫后 GUID 缺失、路径或长度改变、正文缺失均拒绝旧条目', async () => {
  const original = entry(1, 'Assets/a.png');
  for (const [entries, payload] of [
    [[entry(2, original.path)], 'a'], [[entry(1, 'Assets/b.png')], 'a'], [[original], 'ab'], [[original], null],
  ]) {
    const files = payload ? new Map([[original.guid, new Blob([payload])]]) : new Map();
    const assets = createPackageAssets([original], async () => ({ entries, files }));
    await assert.rejects(assets.open(original, new AbortController().signal), /资源包内容已变化/);
  }
});

test('超限和预先取消都不提取正文，提取途中取消不交付晚到的结果', async () => {
  const item = entry(1, 'Assets/a.png');
  const large = entry(2, 'Assets/b.fbx', packageLimits.extracted + 1);
  const assets = createPackageAssets([item, large], assert.fail);
  await assert.rejects(assets.open(large, new AbortController().signal), /256 MiB/);
  await assert.rejects(assets.open(item, AbortSignal.abort()), { name: 'AbortError' });
  const controller = new AbortController();
  const delayed = createPackageAssets([item], async () => {
    controller.abort();
    return { entries: [item], files: new Map([[item.guid, new Blob(['x'])]]) };
  });
  await assert.rejects(delayed.open(item, controller.signal), { name: 'AbortError' });
});

const path = '/vol1/素材/树木 + 花草#1&2.unitypackage';
const etag = '"revision-1"';
const small = () => new Response('zip', { headers: { etag, 'content-length': '3' } });

test('飞牛小包重新请求时附带 ETag，仅在服务端返回 304 后复用压缩数据', async t => {
  const cache = {}, signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 304 }));
  fetch.mock.mockImplementationOnce(small);
  const blob = await openFnOSPackageSource(path, signal, cache);
  assert.ok(blob instanceof Blob);
  assert.equal(await blob.text(), 'zip');
  assert.equal(await openFnOSPackageSource(path, signal, cache), blob);
  assert.equal(fetch.mock.callCount(), 2);
  for (const [index, call] of fetch.mock.calls.entries()) {
    const [url, options] = call.arguments;
    const target = new URL(url, 'https://localhost');
    assert.equal(target.pathname, '/app/prismstudio/api/file');
    assert.equal(target.searchParams.get('path'), path);
    assert.equal(options.signal, signal);
    assert.equal(options.cache, 'no-store');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(new Headers(options.headers).get('If-None-Match'), index ? etag : null);
  }
});

test('权限撤销、登录页和网络错误均不能回退到缓存包', async t => {
  const signal = new AbortController().signal, cache = {};
  const fetch = t.mock.method(globalThis, 'fetch', small);
  await openFnOSPackageSource(path, signal, cache);
  for (const [code, response] of [
    ['USER_ACL', () => Response.json({ code: 'USER_ACL' }, { status: 403 })],
    ['ACCESS_DENIED', () => new Response(null, { status: 403 })],
    ['GATEWAY_IDENTITY', () => new Response('<html>', { headers: { 'content-type': 'text/html' } })],
    ['NETWORK', () => { throw new TypeError('network'); }],
  ]) {
    fetch.mock.mockImplementation(response);
    await assert.rejects(openFnOSPackageSource(path, signal, cache), error => error instanceof FnOSFailure && error.code === code);
  }
});

test('超出缓存上限、长度未知、无 ETag 或带传输编码时直接交付流，下一次完整读取', async t => {
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const headers of [
    { etag, 'content-length': String(64 * 1024 ** 2 + 1) }, { etag }, { 'content-length': '3' },
    { etag, 'content-length': '3', 'content-encoding': 'gzip' },
  ]) {
    const cache = {};
    fetch.mock.mockImplementation(() => new Response('zip', { headers }));
    for (let i = 0; i < 2; i++) {
      const stream = await openFnOSPackageSource(path, signal, cache);
      assert.ok(stream instanceof ReadableStream);
      assert.equal(await new Response(stream).text(), 'zip');
      assert.equal(cache.blob, undefined);
      assert.equal(new Headers(fetch.mock.calls.at(-1).arguments[1].headers).has('If-None-Match'), false);
    }
  }
});

test('重读时 ETag 改变或丢失会取消新数据流，避免将旧清单用于新包', async t => {
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const headers of [{ etag: '"revision-2"' }, {}]) {
    const cache = {};
    fetch.mock.mockImplementation(small);
    await openFnOSPackageSource(path, signal, cache);
    let canceled = false;
    fetch.mock.mockImplementation(() => new Response(new ReadableStream({
      cancel() { canceled = true; },
    }), { headers }));
    await assert.rejects(openFnOSPackageSource(path, signal, cache), { code: 'CHANGED' });
    assert.equal(canceled, true);
  }
});

test('取消飞牛读取时保留原始取消原因', async t => {
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', (_, { signal }) => {
    controller.abort();
    signal.throwIfAborted();
  });
  await assert.rejects(openFnOSPackageSource(path, controller.signal, {}), { name: 'AbortError' });
});
