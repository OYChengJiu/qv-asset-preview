import assert from 'node:assert/strict';
import { test } from 'node:test';

test('飞牛素材选择复用预览入口，保留取消、单选和路径校验', async t => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, {});
    return elements.get(id);
  };
  const navigations = [];
  globalThis.location = new URL('https://localhost/app/prismstudio/unity-package');
  location.assign = url => navigations.push(url);
  globalThis.document = { getElementById: get };
  globalThis.window = Object.assign(new EventTarget(), {location, navigator});
  window.top = window.self = window.parent = window;
  t.after(() => { delete globalThis.window; delete globalThis.document; delete globalThis.location; });

  const {fnOSClient, readLaunch} = await import('../src/platform/fnos/fnos-auth.js');
  const client = fnOSClient();
  await client.ready();
  client.isStandaloneWeb = false;
  let selection;
  const pick = t.mock.method(client, 'pickUserFile', async () => selection);
  const {createFnOSLaunch} = await import('../src/platform/fnos/launch.js');
  let packageAsset;
  const launch = createFnOSLaunch({
    surface() {}, feedback() {}, modelProgress() {}, note() {},
    openPackage(asset) { packageAsset = asset; },
  });
  t.after(launch.cancel);
  const open = get('open-nas');
  assert.equal(open.hidden, false);
  const path = '/vol1/素材/风景 + #1&2.UNITYPACKAGE';
  await open.onclick();
  for (const data of [['/vol1/other.txt'], ['/vol1/../model.glb'], [path, '/vol1/test.png']]) {
    get('status').textContent = '';
    selection = {code: 0, data};
    await open.onclick();
    assert.ok(get('status').textContent);
  }
  selection = {code: 0, data: [path]};
  const pending = open.onclick();
  launch.cancel();
  await pending;
  assert.equal(open.disabled, false);
  assert.deepEqual(navigations, []);

  await open.onclick();
  const [{directory, multiple, accept}] = pick.mock.calls.at(-1).arguments;
  assert.equal(directory, false);
  assert.equal(multiple, false);
  assert.equal(accept, undefined);
  assert.equal(navigations.length, 1);
  location.href = new URL(navigations[0], location).href;
  assert.equal(location.pathname, '/app/prismstudio/preview.html');
  assert.deepEqual(readLaunch(), {path, valid: true});
  launch.start();
  assert.equal(packageAsset.nasPath, path);

  // 桌面桥接失败后，第二次点击走系统授权弹窗。
  pick.mock.mockImplementationOnce(async () => { throw new Error('bridge unavailable'); });
  await open.onclick();
  let authURL;
  const popup = {close() { this.closed = true; }, location: {replace(url) { authURL = new URL(url); }}};
  window.open = () => popup;
  const choose = open.onclick();
  await new Promise(resolve => setImmediate(resolve));
  const params = authURL.searchParams;
  assert.equal(params.get('redirectUri'), '/app/prismstudio/pick_texture.html');
  assert.equal(params.has('accept'), false);
  const reply = state => window.dispatchEvent(Object.assign(new Event('message'), {
    source: popup, origin: location.origin, data: { type: 'prismstudio:texture-result',
      query: new URLSearchParams({state, status: 'success', path: JSON.stringify([path])}).toString() },
  }));
  reply('wrong-state');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(navigations.length, 1);
  reply(params.get('state'));
  await choose;
  assert.deepEqual(navigations, [navigations[0], navigations[0]]);
  assert.equal(popup.closed, true);
  location.pathname = '/';
  createFnOSLaunch({});
  assert.equal(open.hidden, true);
});
