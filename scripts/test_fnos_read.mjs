import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadFnOSSelection } from '../src/platform/fnos/fnos.js';

test('飞牛音频详情使用原文件修改时间，缺失时不显示下载时间', async t => {
  globalThis.location = new URL('http://localhost/app/prismstudio/preview.html');
  t.after(() => { delete globalThis.location; });
  const modified = 'Mon, 25 Sep 2023 04:05:05 GMT';
  t.mock.method(globalThis, 'fetch', async () => new Response('audio', { headers: { 'Last-Modified': modified } }))
    .mock.mockImplementationOnce(async () => new Response('audio'));
  assert.equal((await loadFnOSSelection('/vol1/a.wav'))[0].lastModified, 0);
  assert.equal((await loadFnOSSelection('/vol1/b.wav'))[0].lastModified, Date.parse(modified));
});

test('stalled fnOS reads finish without cutting off a progressing download', async (t) => {
  globalThis.location = new URL('http://localhost/app/prismstudio/preview.html');
  const stall = ms => new Promise(resolve => setTimeout(resolve, ms));
  const realTimer = globalThis.setTimeout;
  const realDeadline = AbortSignal.timeout;
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) =>
    realTimer(callback, ms >= 8000 ? 120 : ms, ...args));
  t.mock.method(AbortSignal, 'timeout', ms => realDeadline(ms === 5000 ? 40 : ms));
  const aborts = signal => new Promise((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  let stallCompanions = true;
  t.mock.method(globalThis, 'fetch', (input, { signal }) => {
    const url = new URL(input, location);
    const path = url.searchParams.get('path');
    if (url.pathname.endsWith('/companions'))
      return stallCompanions ? aborts(signal) : Promise.resolve(Response.json(['a.png', 'b.png']));
    if (path === '/silent.obj' || path === '/a.png') return aborts(signal);
    if (path === '/denied.obj') return Promise.resolve(Response.json({ code: 'USER_ACL' }, { status: 403 }));
    if (path === '/interrupted.obj' || path === '/slow.obj') {
      const body = new ReadableStream({
        // 启动测试文件读取所用的本地服务。
        async start(controller) {
          controller.enqueue(Uint8Array.of(1));
          if (path === '/interrupted.obj') return;
          for (let i = 0; i < 4; i++) {
            await stall(50);
            controller.enqueue(Uint8Array.of(2));
          }
          controller.close();
        },
      });
      return Promise.resolve(new Response(body));
    }
    return Promise.resolve(new Response('test'));
  });
  try {
    await assert.rejects(loadFnOSSelection('/silent.obj'), { code: 'TIMEOUT' });
    await assert.rejects(loadFnOSSelection('/interrupted.obj'), { code: 'TIMEOUT' });
    await assert.rejects(loadFnOSSelection('/denied.obj'), { code: 'USER_ACL' });
    assert.equal((await loadFnOSSelection('/slow.obj'))[0].size, 5);
    assert.equal((await loadFnOSSelection('/model.fbx'))[0].name, 'model.fbx');
    stallCompanions = false;
    const seen = [];
    const files = await loadFnOSSelection('/model.fbx', undefined, path => seen.push(path));
    assert.deepEqual(files.map(file => file.name), ['model.fbx']);
    assert.deepEqual(seen, ['/model.fbx', '/a.png']);
    const caller = new AbortController();
    const read = loadFnOSSelection('/silent.obj', caller.signal);
    caller.abort();
    await assert.rejects(read, { name: 'AbortError' });
  } finally {
    delete globalThis.location;
  }
});
