import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker as NodeWorker } from 'node:worker_threads'
import { crc32, deflateSync, gzipSync } from 'node:zlib'
import { inspectUnityPackage } from '../src/features/unity-package/unity-package.js'
import { packageLimits, scanUnityPackage } from '../src/features/unity-package/unity-package-reader.js'

const id = n => n.toString(16).padStart(32, '0')
const text = value => Buffer.from(value, 'utf8')
const padding = size => Buffer.alloc((512 - size % 512) % 512)

// 构造单个归档条目。
function member(name, payload = '', options = {}) {
  const content = Buffer.from(payload)
  const { type = '0', size = content.length, prefix, binarySize } = options
  const header = Buffer.alloc(512)
  header.write(name, 0, 100)
  header.write('0000755\0', 100)
  if (binarySize) {
    header[124] = 128
    header.writeBigUInt64BE(BigInt(size), 128)
  } else {
    header.write(size.toString(8).padStart(11, '0') + '\0', 124)
  }
  header.fill(32, 148, 156)
  header.write(type, 156, 1)
  header.write('ustar\0', 257)
  if (prefix) header.write(prefix, 345, 155)
  const sum = header.reduce((a, byte) => a + byte, 0)
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
  return [header, content, padding(content.length)]
}

// 拼出可供扫描的归档数据。
function archive(members, end = Buffer.alloc(1024)) {
  return gzipSync(Buffer.concat([...members.flat(), end]))
}

// 生成 Unity 资源需要的归档记录。
function records(entries) {
  return entries.map(([path, directory, size]) => ({ path, directory, size }))
}

// 生成灰度 PNG，用可选的私有辅助块精确控制文件大小。
function png(width = 1, height = 1, size = 0) {
  function chunk(type, data) {
    const bytes = Buffer.alloc(data.length + 12)
    bytes.writeUInt32BE(data.length)
    bytes.write(type, 4)
    bytes.set(data, 8)
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
    return bytes
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  const parts = [Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width + 1) * height))), chunk('IEND', Buffer.alloc(0))]
  if (size) parts.splice(2, 0, chunk('paDd', Buffer.alloc(size - Buffer.concat(parts).length - 12)))
  return Buffer.concat(parts)
}

// 构造扩展头属性记录。
function pax(key, value) {
  const pair = ' ' + key + '=' + value + '\n'
  let size = Buffer.byteLength(pair) + 1
  for (;;) {
    const entry = text(size + pair)
    if (entry.length === size) return entry
    size = entry.length
  }
}

test('real Unity layout, arbitrary member order, UTF-8 and folder metadata', async () => {
  const zip = archive([
    member('./' + id(1) + '/asset', [3, 6, 9]),
    member(id(1) + '/preview.png', [9]),
    member(id(2) + '/asset.meta', '\ufefffileFormatVersion: 2\r\nfolderAsset: yes\r\n'),
    member(id(3) + '/pathname', 'Assets/零字节'),
    member(id(1) + '/asset.meta', 'Importer:\n  folderAsset: yes\n'),
    member('./' + id(1) + '/pathname', '\ufeffAssets/纹理 (1)/红 🎨.asset\r\n'),
    member(id(3) + '/asset', ''),
    member(id(2) + '/pathname', 'Assets/空文件夹'),
    member(id(4) + '/pathname', 'Assets/纹理 (1)'),
  ])
  const { entries, warnings } = await scanUnityPackage(new File([zip], '测试.unitypackage'))
  assert.deepEqual(warnings, [])
  assert.deepEqual(entries, records([
    ['Assets/纹理 (1)/红 🎨.asset', false, 3],
    ['Assets/空文件夹', true, null],
    ['Assets/零字节', false, 0],
    ['Assets/纹理 (1)', true, null],
  ]))
})

test('optional PNG previews match by GUID in any order without changing the manifest or extraction', async () => {
  const first = png(512, 2), second = png(3, 4)
  const zip = new Blob([archive([
    member('./' + id(255).toUpperCase() + '/preview.png', second),
    member(id(4) + '/preview.png', first),
    member(id(1) + '/asset', 'model'),
    member(id(2) + '/pathname', 'Assets/空目录'),
    member(id(2) + '/preview.png', first),
    member(id(2) + '/asset.meta', 'folderAsset: yes'),
    member(id(255) + '/pathname', 'Assets/2.png'),
    member(id(1) + '/pathname', 'Assets/1.fbx'),
    member(id(255) + '/asset', 'data'),
    member(id(1) + '/preview.png', first),
  ])])
  const base = await scanUnityPackage(zip)
  assert.deepEqual(base, { entries: records([
    ['Assets/1.fbx', false, 5], ['Assets/空目录', true, null], ['Assets/2.png', false, 4],
  ]), warnings: [] })
  const { entries, warnings } = await scanUnityPackage(zip.stream(), { includePreviews: true })
  assert.deepEqual(warnings, [])
  assert.deepEqual(entries.map(({ preview, ...item }) => item), base.entries)
  assert.equal('preview' in entries[1], false)
  for (const [position, source] of [[0, first], [2, second]]) {
    const preview = entries[position].preview
    assert.ok(preview instanceof Blob)
    assert.equal(preview.type, 'image/png')
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), source)
  }
  for (const extractGuids of [[], [id(1)]]) {
    const result = await scanUnityPackage(zip, { includePreviews: true, extractGuids })
    assert.deepEqual(result.entries, base.entries)
    if (extractGuids.length) assert.equal(await result.files.get(id(1)).text(), 'model')
  }
})

test('corrupt, duplicate, oversized and linked previews are ignored without hiding their assets', async () => {
  const good = png()
  const badSignature = Buffer.from(good), badData = Buffer.from(good), badHeader = Buffer.from(good)
  badSignature[0] ^= 1
  badHeader.write('IDAT', 12)
  badData[42] ^= 1
  const invalid = [badSignature, badHeader, badData, good.subarray(0, -1), good.subarray(0, 10),
    png(0, 1), png(1, 513), png(513, 1), png(1, 1, 256 * 1024 + 1)]
  const members = invalid.map((bytes, i) => member(id(i) + '/preview.png', bytes))
  members.push(member(id(10) + '/preview.png', good), member(id(10).toUpperCase() + '/preview.png', good),
    member(id(11) + '/preview.png', good, { type: '2' }),
    member(id(12) + '/preview.png', badData), member(id(12) + '/preview.png', good))
  for (let i = 0; i <= 12; i++)
    members.push(member(id(i) + '/pathname', 'Assets/' + i + '.png'), member(id(i) + '/asset', 'ok'))
  const zip = new Blob([archive(members)])
  const result = await scanUnityPackage(zip, { includePreviews: true, includeGuids: true })
  assert.deepEqual(result, await scanUnityPackage(zip, { includeGuids: true }))
  assert.equal(result.entries.length, 13)
  assert.deepEqual(result.warnings, [])
})

test('PNG previews are bounded by both image count and cumulative bytes', async () => {
  for (const [count, bytes] of [[512, png()], [32, png(1, 1, 256 * 1024)]]) {
    const members = []
    for (let i = 0; i <= count; i++) {
      members.push(member(id(i) + '/pathname', 'Assets/' + i), member(id(i) + '/asset', 'a'),
        member(id(i) + '/preview.png', bytes))
    }
    const { entries } = await scanUnityPackage(new Blob([archive(members)]), { includePreviews: true })
    assert.equal(entries.length, count + 1)
    assert.equal(entries.filter(entry => entry.preview?.size === bytes.length).length, count)
    assert.equal('preview' in entries.at(-1), false)
  }
})

test('missing assets, bad or conflicting paths, duplicates and links', async () => {
  const zip = archive([
    member(id(1) + '/asset', 'orphan'),
    member(id(2) + '/pathname', 'Assets/unknown'),
    member(id(3) + '/pathname', '../bad'),
    member(id(4) + '/pathname', 'Assets/first'),
    member(id(4) + '/pathname', 'Assets/conflict'),
    member(id(5) + '/pathname', 'Assets/known'),
    member(id(5) + '/asset', '12'),
    member(id(6) + '/asset', 'data'),
    member(id(6) + '/pathname', 'Assets/known'),
    member(id(7) + '/asset', '', { type: '2' }),
    member(id(7) + '/pathname', 'Assets/linked'),
    member(id(8) + '/pathname', new Uint8Array([255])),
    member(id(9) + '/pathname', 'Assets/emptyfolder'),
    member(id(9) + '/asset/', '', { type: '5' }),
  ])
  const { entries, warnings } = await scanUnityPackage(new Blob([zip]))
  assert.deepEqual(entries, records([
    ['Assets/unknown', false, null],
    ['Assets/known', false, 2],
    ['Assets/known', false, 4],
    ['Assets/linked', false, null],
    ['Assets/emptyfolder', true, null],
  ]))
  assert.deepEqual(warnings.map(line => line[0]), ['4', '1', '2'])
})

test('GUID selection keeps only requested binary assets and distinguishes duplicate paths', async () => {
  const model = id(255), texture = id(12)
  const data = Buffer.alloc(1024 * 1024 + 3, 0xfa)
  data.set([0, 14, 227], data.length - 3)
  const zip = new Blob([archive([
    member(model.toUpperCase() + '/asset', data),
    member(id(1) + '/asset', 'unrelated'),
    member(id(1) + '/pathname', 'Assets/mesh.fbx'),
    member(model + '/pathname', 'Assets/mesh.fbx'),
    member(texture + '/pathname', 'Assets/a.png'),
    member(texture + '/asset', ''),
    member(id(2) + '/pathname', 'Assets/'),
  ])])
  const index = await scanUnityPackage(zip, {includeGuids: true})
  assert.deepEqual(index.entries.map(entry => entry.guid), [model, id(1), texture, id(2)])
  assert.equal('files' in index, false)
  const result = await scanUnityPackage(zip.stream(), {
    includeGuids: true, extractGuids: [texture, model, model.toUpperCase()],
  })
  assert.deepEqual(result.entries, index.entries)
  assert.deepEqual(result.warnings, index.warnings)
  assert.equal(result.files.size, 2)
  assert.ok(result.files.get(model) instanceof Blob)
  assert.deepEqual(Buffer.from(await result.files.get(model).arrayBuffer()), data)
  assert.equal(result.files.get(texture).size, 0)
  assert.deepEqual((await scanUnityPackage(zip, {extractGuids: []})).files, new Map())
})

test('extraction rejects invalid selection, missing, ambiguous or non-file members and late corruption', async () => {
  const guid = id(15), path = member(guid + '/pathname', 'Assets/unit.fbx')
  const body = member(guid + '/asset', 'model')
  const extract = (members, extractGuids = [guid]) => scanUnityPackage(new Blob([archive(members)]), {extractGuids})
  for (const invalid of ['bad', [null], ['../' + guid], [guid + 'x']])
    await assert.rejects(extract([path, body], invalid), /GUID/)
  await assert.rejects(extract([path, body, member(guid.toUpperCase() + '/asset', 'different')]), /重复/)
  for (const parts of [
    [body], [path], [path, member(guid + '/asset', '', {type: '2'})],
    [path, body, member(guid + '/asset.meta', 'folderAsset: yes')],
    [path, body, member(guid + '/pathname', 'Assets/other.fbx')],
    [path, body, member(guid + '/pathname', '../unsafe')],
    [path, member(guid + '/asset/', 'invalid')],
  ]) await assert.rejects(extract(parts), /正文缺失|路径无效/)
  const zip = archive([path, body])
  await assert.rejects(scanUnityPackage(new Blob([zip.subarray(0, -5)]), {extractGuids: [guid]}), /Gzip/)
})

test('extraction checks the cumulative budget before buffering and supports direct stream cancellation', async () => {
  assert.equal(packageLimits.extracted, 256 * 1024 ** 2)
  const zip = archive([
    member(id(1) + '/asset', [0]),
    member(id(2) + '/asset', '', {size: packageLimits.extracted}),
  ])
  await assert.rejects(scanUnityPackage(new Blob([zip]), {extractGuids: [id(1), id(2)]}), /256 MiB/)
  const controller = new AbortController()
  let canceled = false
  const waiting = new ReadableStream({cancel() { canceled = true }})
  const pending = scanUnityPackage(waiting, {extractGuids: [id(1)], signal: controller.signal})
  controller.abort()
  await assert.rejects(pending, {name: 'AbortError'})
  assert.equal(canceled, true)
})

test('inferred distinct directories are bounded before the UI builds its tree', async () => {
  const data = []
  const suffix = '/d'.repeat(120) + '/asset.png'
  for (let n = 0; n < 500; n++) {
    data.push(member(id(n) + '/pathname', 'Assets/f' + n + suffix))
  }
  await assert.rejects(scanUnityPackage(new Blob([archive(data)])), /目录索引超过预览上限/)
})

test('GNU longname, POSIX prefix, PAX UTF-8/size and base-256 numeric fields', async () => {
  const zip = archive([
    member('ignored', id(1) + '/pathname\0', { type: 'L' }),
    member('placeholder', 'Packages/com.example/文件.txt'),
    member('ExtendedHeader', Buffer.concat([pax('comment', '作品 🎯'), pax('path', id(1) + '/asset'), pax('size', '513')]), { type: 'x' }),
    member('placeholder', Buffer.alloc(513), { size: 0 }),
    member('pathname', 'Assets/normal.bin', { prefix: id(2) }),
    member(id(2) + '/asset', [7, 5], { binarySize: true }),
  ])
  const result = await scanUnityPackage(new Blob([zip]).stream())
  assert.deepEqual(result.entries, records([['Packages/com.example/文件.txt', false, 513], ['Assets/normal.bin', false, 2]]))
  assert.deepEqual(result.warnings, [])
})

test('large asset bodies and long importer metadata are never read as complete buffers', async () => {
  const payload = Buffer.alloc(16 * 1024 * 1024, 90)
  const zip = archive([
    member(id(1) + '/asset', payload),
    member(id(1) + '/pathname', 'Assets/large.bin'),
    member(id(2) + '/asset.meta', 'importerData: ' + 'a'.repeat(360000) + '\nfolderAsset: true\n'),
    member(id(2) + '/pathname', 'Assets/空目录'),
  ])
  let offset = 0
  const source = new ReadableStream({
    // 逐块喂入测试归档数据。
    pull(controller) {
      if (offset >= zip.length) return controller.close()
      const end = Math.min(offset + 311, zip.length)
      controller.enqueue(zip.subarray(offset, end))
      offset = end
    },
  })
  assert.deepEqual((await scanUnityPackage(source)).entries, records([
    ['Assets/large.bin', false, payload.length],
    ['Assets/空目录', true, null],
  ]))
})

test('damaged gzip and tar, sparse format and oversized declarations are readable errors', async () => {
  const wrap = value => scanUnityPackage(new Blob([value]))
  const header = member(id(1) + '/asset')
  header[0][0] ^= 1
  await assert.rejects(wrap(archive([header])), /校验失败/)
  await assert.rejects(wrap(text('not gzip')), /Gzip/)
  const good = archive([member(id(1) + '/pathname', 'Assets/file')])
  await assert.rejects(wrap(good.subarray(0, good.length - 5)), /Gzip/)
  await assert.rejects(wrap(archive([member(id(1) + '/pathname', 'Assets/file')], Buffer.alloc(0))), /结束标记/)
  await assert.rejects(wrap(archive([member('header', '', { type: 'S' })])), /稀疏文件/)
  await assert.rejects(wrap(archive([member(id(1) + '/asset', '', { size: 17 * 1024 ** 3, binarySize: true })])), /16 GiB/)
  await assert.rejects(wrap(archive([member('header', '888 x=y\n', { type: 'x' })])), /PAX/)
  await assert.rejects(wrap(archive([member('readme.md', 'unrelated')])), /GUID/)
  assert.deepEqual(await wrap(archive([])), { entries: [], warnings: [] })
})

// 经实际工作线程调用浏览器公开接口。Node.js
// 使用相同的克隆和传输约定传递 Blob 与可读流，
// 适配层只补上浏览器中的工作线程接口和事件。
function workerAdapter(noTransfer) {
  return class {
    // 准备模拟工作线程的通信状态。
    constructor(url) {
      const code = `
        import { parentPort } from 'node:worker_threads'
        globalThis.self = {postMessage: message => parentPort.postMessage(message)}
        await import(${JSON.stringify(url.href)})
        parentPort.on('message', data => self.onmessage({ data }))
      `
      this.worker = new NodeWorker(new URL('data:text/javascript,' + encodeURIComponent(code)), { execArgv: [] })
      this.worker.on('message', data => this.onmessage?.({ data }))
      this.worker.on('error', error => this.onerror?.(error))
    }
    // 转发模拟线程的消息。
    postMessage(message, transfer) {
      if (noTransfer && message.source instanceof ReadableStream) throw new DOMException('Unsupported', 'DataCloneError')
      this.worker.postMessage(message, transfer)
    }
    // 关闭模拟线程并停止投递消息。
    terminate() { void this.worker.terminate() }
  }
}

test('worker supports Blob, transferable stream, chunk fallback and cancellation', async t => {
  const zip = new Blob([archive([member(id(1) + '/pathname', 'Assets/ok'), member(id(1) + '/asset', '1234'),
    member(id(1) + '/preview.png', png())])])
  for (const fallback of [false, true]) {
    await t.test(fallback ? 'fallback transport' : 'transferable stream', async t => {
      const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
      globalThis.Worker = workerAdapter(fallback)
      t.after(() => {
        if (original) Object.defineProperty(globalThis, 'Worker', original)
        else delete globalThis.Worker
      })
      for (const source of [zip, zip.stream()]) {
        assert.deepEqual(await inspectUnityPackage(source), { entries: records([['Assets/ok', false, 4]]), warnings: [] })
      }
      const previews = await inspectUnityPackage(zip.stream(), undefined, { includePreviews: true, includeGuids: true })
      assert.equal(previews.entries[0].guid, id(1))
      assert.deepEqual(Buffer.from(await previews.entries[0].preview.arrayBuffer()), png())
      for (const source of [zip, zip.stream()]) {
        const {entries, files} = await inspectUnityPackage(source, undefined, {includeGuids: true, extractGuids: [id(1)]})
        assert.equal(entries[0].guid, id(1))
        assert.equal(await files.get(id(1)).text(), '1234')
      }
      await assert.rejects(inspectUnityPackage(zip.stream(), undefined, {extractGuids: [id(2)]}), /正文缺失/)
      const controller = new AbortController()
      let canceled = false
      const waiting = new ReadableStream({ cancel() { canceled = true } })
      const pending = inspectUnityPackage(waiting, controller.signal, {extractGuids: [id(1)]})
      controller.abort()
      await assert.rejects(pending, { name: 'AbortError' })
      assert.equal(canceled, true)
      assert.equal(waiting.locked, false)
      await assert.rejects(inspectUnityPackage(zip, controller.signal), { name: 'AbortError' })
    })
  }
})
