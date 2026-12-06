import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadFnOSModelTextures, loadFnOSSelection } from '../src/platform/fnos/fnos.js';

test('geometry phase skips glTF images and FBX companion scans', async t => {
  globalThis.location = new URL('http://localhost/app/prismstudio/preview_v20.html');
  const requests = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input, location);
    const path = url.searchParams.get('path');
    const endpoint = url.pathname.split('/').pop();
    requests.push([endpoint, path]);
    if (endpoint === 'companions') return Response.json(['Textures/coat.png']);
    if (path.endsWith('.gltf'))
      return Response.json({ buffers: [{ uri: 'shape.bin' }], images: [{ uri: 'coat.png' }] });
    return new Response('test');
  });
  try {
    const signal = new AbortController().signal;
    const gltf = await loadFnOSSelection('/data/model.gltf', signal, undefined, true);
    assert.deepEqual(gltf.map(file => file.name), ['model.gltf', 'shape.bin']);
    const fbx = await loadFnOSSelection('/data/model.fbx', signal, undefined, true);
    assert.deepEqual(fbx.map(file => file.name), ['model.fbx']);
    assert.deepEqual(requests, [
      ['file', '/data/model.gltf'], ['file', '/data/shape.bin'], ['file', '/data/model.fbx'],
    ]);
    const [texture] = await loadFnOSModelTextures(fbx[0], signal);
    assert.equal(texture.name, 'coat.png');
    assert.deepEqual(requests.slice(3), [
      ['companions', '/data/model.fbx'], ['file', '/data/Textures/coat.png'],
    ]);
  } finally {
    delete globalThis.location;
  }
});
