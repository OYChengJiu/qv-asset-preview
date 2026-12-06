import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker as NodeWorker } from 'node:worker_threads'
import { gzipSync } from 'node:zlib'
import { inspectUnityPackage } from '../src/features/unity-package/unity-package.js'
import { scanUnityPackage } from '../src/features/unity-package/unity-package-reader.js'

const id = n => n.toString(16).padStart(32, '0')
const text = value => Buffer.from(value, 'utf8')
const padding = size => Buffer.alloc((512 - size % 512) % 512)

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

function archive(members, end = Buffer.alloc(1024)) {
  return gzipSync(Buffer.concat([...members.flat(), end]))
}

function records(entries) {
  return entries.map(([path, directory, size]) => ({ path, directory, size }))
}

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

// Exercise the public browser API across an actual worker boundary. Node's
// Worker transports both Blob and ReadableStream via the same clone/transfer
// contracts. The adapter only supplies browser-shaped Worker and self events.
function workerAdapter(noTransfer) {
  return class {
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
    postMessage(message, transfer) {
      if (noTransfer && message.source instanceof ReadableStream) throw new DOMException('Unsupported', 'DataCloneError')
      this.worker.postMessage(message, transfer)
    }
    terminate() { void this.worker.terminate() }
  }
}

test('worker supports Blob, transferable stream, chunk fallback and cancellation', async t => {
  const zip = new Blob([archive([member(id(1) + '/pathname', 'Assets/ok'), member(id(1) + '/asset', '1234')])])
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
      const controller = new AbortController()
      let canceled = false
      const waiting = new ReadableStream({ cancel() { canceled = true } })
      const pending = inspectUnityPackage(waiting, controller.signal)
      controller.abort()
      await assert.rejects(pending, { name: 'AbortError' })
      assert.equal(canceled, true)
      assert.equal(waiting.locked, false)
      await assert.rejects(inspectUnityPackage(zip, controller.signal), { name: 'AbortError' })
    })
  }
})
