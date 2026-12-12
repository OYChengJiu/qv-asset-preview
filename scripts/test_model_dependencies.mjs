import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelDependencies } from '../src/features/unity-package/model-dependencies.js';
import { packageLimits } from '../src/features/unity-package/unity-package-reader.js';

// 保留不同 GUID 指向同一路径的情况，记录每次扫描实际提取的资源。
function fixture(path, content, companions) {
  const entries = [], files = new Map(), calls = [];
  const controller = new AbortController();
  function add(name, data) {
    const file = new File([data], name.split('/').pop());
    Object.defineProperty(file, 'webkitRelativePath', { value: name });
    const entry = { path: name, guid: entries.length.toString(16).padStart(32, '0'), size: file.size };
    entries.push(entry);
    files.set(entry.guid, file);
    return entry;
  }
  const primary = add(path, content);
  for (const [name, data = ''] of companions) add(name, data);
  async function read(selected, signal) {
    assert.equal(signal, controller.signal);
    calls.push(selected.map(item => item.path));
    return selected.map(item => files.get(item.guid));
  }
  return {
    entries, calls, controller,
    run: (reader = read) => modelDependencies(primary, files.get(primary.guid), entries, reader, controller.signal),
  };
}

function glb(doc) {
  const json = new TextEncoder().encode(JSON.stringify(doc));
  const length = Math.ceil(json.length / 4) * 4;
  const bytes = new Uint8Array(20 + length + 12).fill(0x20);
  const header = new DataView(bytes.buffer);
  [0x46546c67, 2, bytes.length, length, 0x4e4f534a].forEach((n, i) => header.setUint32(i * 4, n, true));
  bytes.set(json, 20);
  header.setUint32(20 + length, 4, true);
  header.setUint32(24 + length, 0x004e4942, true);
  return bytes;
}

for (const ext of ['gltf', 'glb']) {
  test(ext + ' 合并外置 BIN 和贴图，保留真实路径，跳过内嵌资源和无关文件', async () => {
    const doc = {
      buffers: [{ uri: './data.bin' }, { byteLength: 4 }, { uri: 'data:application/octet-stream;base64,AQ==' }],
      images: [{ uri: '../T/%E7%BA%A2%20A.png' }, { uri: '../t/红 A.PNG' }, { bufferView: 0 },
        { uri: 'Assets/Shared/Logo.jpg' }, { uri: 'data:image/png;base64,AQ==' }],
    };
    const f = fixture('Assets/M/car.' + ext, ext === 'glb' ? glb(doc) : JSON.stringify(doc), [
      ['Assets/M/Data.BIN'], ['Assets/T/红 A.png'], ['Assets/Shared/Logo.jpg'], ['Assets/T/unrelated.jpg'],
      ['Assets/M/红 A.png'], ['Assets/other/data.bin'],
    ]);
    f.entries[4].size = packageLimits.extracted;
    const result = await f.run();
    assert.deepEqual(f.calls, [['Assets/M/Data.BIN', 'Assets/T/红 A.png', 'Assets/Shared/Logo.jpg']]);
    assert.deepEqual(result.map(file => file.webkitRelativePath), f.calls[0]);
  });
}

test('只允许唯一的包内路径，无效或越界 URI 不回退到全包同名文件', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('不能访问网络'));
  const uris = ['https://host/a.png', 'file:///a.png', '//host/a.png', 'C:\\a.png', '/a.png', '%5ca.png',
    '..%2F../Assets/a.png', '%ZZ.png', 'bad%00.png', 'sub/a.png', 'repeat.png', 'missing.png', 'directory.png',
    'script.js', 'material.mtl'];
  const f = fixture('Assets/car.gltf', JSON.stringify({ images: uris.map(uri => ({ uri })) }), [
    ['Assets/a.png'], ['a.png'], ['Assets/repeat.PNG'], ['Assets/repeat.png'], ['Assets/script.js'],
    ['Assets/material.mtl'], ['Assets/missing.png'], ['Assets/directory.png'],
  ]);
  f.entries.at(-2).size = null;
  f.entries.at(-1).directory = true;
  assert.deepEqual(await f.run(), []);
  assert.deepEqual(f.calls, []);
  assert.equal(fetch.mock.callCount(), 0);
});

test('OBJ 按两批读取材质库和贴图，处理路径空格、选项、反斜杠和跨库重复引用', async () => {
  const f = fixture('Assets/M/car.obj', 'mtllib "Lib/Car Red.mtl"\nmtllib glass.mtl\nmtllib glass.mtl\n', [
    ['Assets/M/Lib/Car Red.mtl', 'map_Kd -s 1 1 1 "..\\..\\Tex\\Red car.png"\nmap_Bump -bm 0.5 normal.png'],
    ['Assets/M/glass.mtl', 'map_Kd ../Tex/Red car.png\nmap_d opacity.png # alpha\nnorm file:///bad.jpg'],
    ['Assets/Tex/Red car.png'], ['Assets/M/normal.png'], ['Assets/M/opacity.png'], ['Assets/M/unused.mtl'],
    ['Assets/M/bad.jpg'], ['Assets/Else/Car Red.mtl'],
  ]);
  const result = await f.run();
  assert.deepEqual(f.calls, [['Assets/M/Lib/Car Red.mtl', 'Assets/M/glass.mtl'],
    ['Assets/Tex/Red car.png', 'Assets/M/normal.png', 'Assets/M/opacity.png']]);
  assert.deepEqual(result.map(file => file.webkitRelativePath), f.calls.flat());
});

test('FBX 仅自动匹配当前目录及 Textures 下的模型名、材质名和通道', async () => {
  const f = fixture('Assets/Car.FBX', '', [
    ['Assets/Car_Body_BaseMap.png'], ['Assets/Textures/car_Metal_A_normalDX.jpg'], ['Assets/car_Trim_AO.bmp'],
    ['Assets/Boat_Body_BaseMap.png'], ['Assets/i/car_Body_BaseMap.png'], ['Assets/car_Other_MetallicSmoothness.jpg'],
    ['Assets/car_Trim_Mask.png'], ['Assets/car_Albedo.png'], ['Assets/Textures/car_Trim_BaseMap.gif'],
  ]);
  assert.deepEqual((await f.run()).map(file => file.name),
    ['Car_Body_BaseMap.png', 'car_Metal_A_normalDX.jpg', 'car_Trim_AO.bmp']);
});

test('同名 MTL 和 FBX 同一材质通道的多张候选图由加载器忽略，无需提取', async () => {
  const obj = fixture('a.obj', 'mtllib A/name.mtl B/NAME.mtl', [['A/name.mtl'], ['B/NAME.mtl']]);
  assert.deepEqual(await obj.run(assert.fail), []);
  const fbx = fixture('a.fbx', '', [['a_Trim_BaseMap.jpg'], ['Textures/a_Trim_Albedo.png']]);
  assert.deepEqual(await fbx.run(assert.fail), []);
});

test('256 MiB 限额累计计算模型、材质库和贴图，在读取超限批次前停止', async () => {
  const f = fixture('a.obj', 'mtllib a.mtl', [['a.mtl', 'map_Kd a.png'], ['a.png']]);
  f.entries[2].size = packageLimits.extracted - f.entries[0].size - f.entries[1].size + 1;
  await assert.rejects(f.run(), /256 MiB/);
  assert.deepEqual(f.calls, [['a.mtl']]);
  await assert.rejects(modelDependencies(f.entries[0], { size: packageLimits.extracted + 1 }, [], assert.fail), /256 MiB/);
});

test('取消时停止后续的材质和贴图读取，损坏的 GLB 不触发提取', async () => {
  const f = fixture('a.obj', 'mtllib a.mtl', [['a.mtl', 'map_Kd a.png'], ['a.png']]);
  await assert.rejects(f.run(async () => { f.controller.abort(); return []; }), { name: 'AbortError' });
  await assert.rejects(f.run(assert.fail), { name: 'AbortError' });
  await assert.rejects(fixture('a.glb', 'bad', []).run(assert.fail), /GLB/);
  await assert.rejects(fixture('a.glb', glb({}).slice(0, 21), []).run(assert.fail), /GLB/);
});
