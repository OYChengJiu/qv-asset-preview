// 默认只扫描清单。预览时按 GUID 分块保留选中的正文，其他资源仍按流跳过。
const MiB = 1024 * 1024
export const packageLimits = Object.freeze({
  compressed: 4 * 1024 * MiB,
  expanded: 16 * 1024 * MiB,
  extracted: 256 * MiB,
  previewEdge: 512,
  previewBytes: 256 * 1024,
  previews: 512,
  totalPreviewBytes: 8 * MiB,
  members: 500000,
  assets: 120000,
  pathBytes: 16 * 1024,
  totalPathBytes: 32 * MiB,
  extendedHeader: MiB,
  pathDepth: 128,
  directories: 60000,
  directoryCharacters: 32 * MiB,
})

class PackageError extends Error {}
const invalid = message => new PackageError(message)
const decoder = new TextDecoder('utf-8', { fatal: true })
const headerDecoder = new TextDecoder('utf-8')
const ascii = new TextDecoder('latin1')

function requestedGuids(guids) {
  if (guids === undefined) return null
  if (!Array.isArray(guids) || guids.length > packageLimits.assets) throw invalid('待提取的 GUID 列表无效或超过 12 万项。')
  const requested = new Set()
  for (const guid of guids) {
    if (typeof guid !== 'string' || !/^[0-9a-f]{32}$/i.test(guid)) throw invalid('待提取的 Unity 资源 GUID 无效。')
    requested.add(guid.toLowerCase())
  }
  return requested
}

// 将路径字节解码为文本。
function utf8(bytes) {
  try {
    return decoder.decode(bytes)
  } catch {
    throw invalid('包内名称不是有效的 UTF-8 文本。')
  }
}

// 从归档头中截取指定字段。
function field(header, start, length) {
  const bytes = header.subarray(start, start + length)
  const end = bytes.indexOf(0)
  return bytes.subarray(0, end < 0 ? bytes.length : end)
}

// 解析归档头里的数值字段。
function tarNumber(bytes) {
  if (bytes[0] & 0x80) {
    if (bytes[0] & 0x40) throw invalid('TAR 成员长度不能是负数。')
    let value = bytes[0] & 0x7f
    for (const byte of bytes.subarray(1)) {
      value = value * 256 + byte
      if (!Number.isSafeInteger(value)) throw invalid('TAR 成员长度超出支持范围。')
    }
    return value
  }
  const digits = ascii.decode(bytes).replace(/^[\0 ]+|[\0 ]+$/g, '')
  if (!/^[0-7]*$/.test(digits)) throw invalid('TAR 成员头中的数值无效。')
  return parseInt(digits || '0', 8)
}

// 校验并解析归档条目头。
function parseHeader(block) {
  let unsigned = 0
  let signed = 0
  for (let i = 0; i < 512; i++) {
    // 算 TAR 头校验和时，校验和字段的 8 个字节都按空格算。
    const byte = i >= 148 && i < 156 ? 32 : block[i]
    unsigned += byte
    signed += byte > 127 ? byte - 256 : byte
  }
  const expected = tarNumber(block.subarray(148, 156))
  if (expected !== unsigned && expected !== signed) throw invalid('TAR 成员头校验失败，Unity 包可能已损坏。')
  // PAX 扩展路径或 GNU 长文件名可以覆盖按字节截断的固定长度名称。
  // 含替换字符的条目名无法匹配 Unity 的 GUID。
  let name = headerDecoder.decode(field(block, 0, 100))
  if (ascii.decode(block.subarray(257, 263)) === 'ustar\0') {
    const prefix = headerDecoder.decode(field(block, 345, 155))
    if (prefix) name = prefix + '/' + name
  }
  return { name, size: tarNumber(block.subarray(124, 136)), type: block[156] }
}

class TarReader {
  // 为归档流初始化分块读取器。
  constructor(stream) {
    this.reader = stream.getReader()
    this.buffer = new Uint8Array()
    this.offset = 0
    this.total = 0
  }
  // 当前块读完就取下一块，读到流末尾才返回 false。
  async available() {
    while (this.offset === this.buffer.length) {
      const { value, done } = await this.reader.read()
      if (done) return false
      this.total += value.length
      if (this.total > packageLimits.expanded) throw invalid('解压后的包超过 16 GiB 清单预览上限。')
      this.buffer = value
      this.offset = 0
    }
    return true
  }
  // 消耗指定数量的字节。
  async consume(size, visit) {
    if (size > packageLimits.expanded) throw invalid('单个 TAR 成员超过 16 GiB 清单预览上限。')
    while (size > 0) {
      if (!(await this.available())) throw invalid('TAR 成员数据不完整。')
      const count = Math.min(size, this.buffer.length - this.offset)
      if (visit) visit(this.buffer.subarray(this.offset, this.offset + count))
      this.offset += count
      size -= count
    }
  }
  // 从流中读取指定长度的数据。
  async bytes(size) {
    const result = new Uint8Array(size)
    let offset = 0
    await this.consume(size, chunk => {
      result.set(chunk, offset)
      offset += chunk.length
    })
    return result
  }
  // 避免按归档头中声明的长度一次分配整个文件，截断的成员也只占用已读部分。
  async blob(size) {
    const parts = []
    while (size > 0) {
      const length = Math.min(MiB, size)
      parts.push(new Blob([await this.bytes(length)]))
      size -= length
    }
    return parts.length === 1 ? parts[0] : new Blob(parts)
  }
  // 检查归档终止块之后的数据。
  async finish() {
    // 读取到 gzip 尾部，因为截断错误可能在 tar 结束标记之后才出现。
    // 磁带记录中的填充字节全部为零。
    while (await this.available()) {
      if (this.buffer.subarray(this.offset).some(byte => byte !== 0)) {
        throw invalid('TAR 结束标记后包含非填充数据。')
      }
      this.offset = this.buffer.length
    }
  }
}

// 解析归档扩展头的键值记录。
function paxFields(bytes) {
  const result = Object.create(null)
  let offset = 0
  while (offset < bytes.length) {
    const space = bytes.indexOf(32, offset)
    const digits = space < 0 ? '' : ascii.decode(bytes.subarray(offset, space))
    if (!/^\d{1,10}$/.test(digits)) throw invalid('PAX 扩展头的记录长度无效。')
    const end = offset + Number(digits)
    if (end <= space + 1 || end > bytes.length || bytes[end - 1] !== 10) throw invalid('PAX 扩展头不完整。')
    const eq = bytes.indexOf(61, space + 1)
    if (eq <= space + 1 || eq >= end - 1) throw invalid('PAX 扩展头的键值无效。')
    const key = ascii.decode(bytes.subarray(space + 1, eq))
    if (key.startsWith('GNU.sparse.')) throw invalid('暂不支持带稀疏文件的 TAR 包。')
    if (key === 'path' || key === 'size') result[key] = utf8(bytes.subarray(eq + 1, end - 1))
    offset = end
  }
  return result
}

// 规范化 Unity 项目内的资源路径。
function projectPath(bytes) {
  let path
  try {
    path = decoder.decode(bytes).replace(/[\0\r\n]+$/, '').replaceAll('\\', '/')
  } catch {
    return null
  }
  const directory = path.endsWith('/')
  if (directory) path = path.slice(0, -1)
  const parts = path.split('/')
  if (!path || /^[a-z]:/i.test(path) || /[\x00-\x1f\x7f]/.test(path) ||
      parts.length > packageLimits.pathDepth || parts.some(part => !part || part === '.' || part === '..')) return null
  return { path, directory }
}

// 判断资源元数据是否标记为文件夹。
async function isFolderMeta(reader, size) {
  // Unity 的 YAML 把 folderAsset 放在顶层，只需扫描长度受限的各行前缀。
  // 这样可以跳过冗长的导入器数据，也无须解释执行 YAML。
  const prefix = new Uint8Array(128)
  let count = 0
  let truncated = false
  let found = false
  let firstLine = true
  const check = () => {
    const start = firstLine && prefix[0] === 239 && prefix[1] === 187 && prefix[2] === 191 ? 3 : 0
    if (prefix[start] === 102) {
      const line = ascii.decode(prefix.subarray(start, count)).replace(/\r$/, '')
      const match = /^folderAsset[ \t]*:[ \t]*(yes|true|1)(?:[ \t]*#|[ \t]*$)/i.exec(line)
      found ||= !!match && (!truncated || match[0].endsWith('#'))
    }
    firstLine = false
    count = 0
    truncated = false
  }
  await reader.consume(size, chunk => {
    let offset = 0
    while (!found && offset < chunk.length) {
      const lf = chunk.indexOf(10, offset)
      const end = lf < 0 ? chunk.length : lf
      const take = Math.min(end - offset, prefix.length - count)
      truncated ||= take < end - offset
      prefix.set(chunk.subarray(offset, offset + take), count)
      count += take
      if (lf < 0) break
      check()
      offset = lf + 1
    }
  })
  if (!found) check()
  return found
}

const pngCrc = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0)
  return value
})

// 核对 PNG 文件头、像素范围和各数据块的校验码，扫描清单时不解码像素。
function validPreview(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return false
  const width = view.getUint32(16), height = view.getUint32(20)
  if (!width || !height || Math.max(width, height) > packageLimits.previewEdge) return false
  const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }
  if (!depths[bytes[25]]?.includes(bytes[24]) || bytes[26] || bytes[27] || bytes[28] > 1) return false
  let data = false
  for (let start = 8; start + 12 <= bytes.length;) {
    const length = view.getUint32(start)
    const end = start + 8 + length
    if (end + 4 > bytes.length) return false
    let crc = 0xffffffff
    for (let i = start + 4; i < end; i++) crc = pngCrc[(crc ^ bytes[i]) & 255] ^ (crc >>> 8)
    if ((~crc >>> 0) !== view.getUint32(end)) return false
    const type = ascii.decode(bytes.subarray(start + 4, start + 8))
    if ((type === 'IHDR' && start !== 8) || type === 'acTL') return false
    if (type === 'IDAT' && length) data = true
    if (type === 'IEND') return data && !length && end + 4 === bytes.length
    start = end + 4
  }
  return false
}

// preview.png 可能先于 pathname 出现。单独记录，避免孤立缩略图增加资源数量或改变目录顺序。
async function readPreview(reader, previews, guid, size) {
  const { byGuid } = previews
  if (byGuid.has(guid)) {
    byGuid.set(guid, null)
    return reader.consume(size)
  }
  if (byGuid.size >= packageLimits.assets || previews.count >= packageLimits.previews) return reader.consume(size)
  byGuid.set(guid, null)
  if (size < 58 || size > packageLimits.previewBytes || previews.bytes + size > packageLimits.totalPreviewBytes)
    return reader.consume(size)
  // 损坏的图片也计入扫描预算，避免反复分配和校验。
  previews.bytes += size
  const bytes = await reader.bytes(size)
  if (validPreview(bytes)) {
    byGuid.set(guid, new Blob([bytes], { type: 'image/png' }))
    previews.count++
  }
}

// 汇总资源路径并生成浏览器目录。
function manifest(records, recognized, includeGuids, previews) {
  if (!recognized && records.size === 0) throw invalid('未找到 Unity 导出包的 GUID 目录和 pathname 清单。')
  const warnings = []
  const paths = new Set()
  const folders = new Set()
  const entries = []
  let folderCharacters = 0
  let noPath = 0
  let duplicates = 0
  for (const [guid, record] of records) {
    if (!record.path || record.conflictingPath) {
      noPath++
      continue
    }
    if (paths.has(record.path)) duplicates++
    paths.add(record.path)
    const entry = { path: record.path, directory: !!record.directory, size: record.size ?? null }
    if (includeGuids) entry.guid = guid
    const preview = previews?.get(guid)
    if (preview && !entry.directory && entry.size !== null) entry.preview = preview
    entries.push(entry)
    // 交给界面前先统计不重复的上级路径。
    // 遇到已知目录即可停止向上查找，因为它的上级也已经登记。
    let end = record.directory ? record.path.length : record.path.lastIndexOf('/')
    while (end > 0) {
      const folder = record.path.slice(0, end)
      if (folders.has(folder)) break
      folderCharacters += folder.length
      if (folders.size >= packageLimits.directories || folderCharacters > packageLimits.directoryCharacters) {
        throw invalid('包内目录索引超过预览上限（最多 6 万个目录，目录路径累计约 3355 万个字符）。')
      }
      folders.add(folder)
      end = record.path.lastIndexOf('/', end - 1)
    }
  }
  let noAsset = 0
  for (const entry of entries) {
    // 只有路径名的记录也可以推导出上级目录。
    // 与文件夹同路径的实际文件保留为独立列表项，并显示原始大小。
    if (entry.size === null && folders.has(entry.path)) entry.directory = true
    if (entry.directory) entry.size = null
    else if (entry.size === null) noAsset++
  }
  if (noPath) warnings.push(noPath + ' 个 GUID 的项目路径缺失、冲突或无效，已跳过。')
  if (duplicates) warnings.push(duplicates + ' 个额外条目与其他 GUID 路径重名，已保留各条目。')
  if (noAsset) warnings.push(noAsset + ' 个条目缺少 asset 内容，大小未知。')
  return { entries, warnings }
}

// 遍历解压后的归档条目。
async function readTar(reader, includeGuids, requested, includePreviews) {
  const records = new Map()
  const files = requested && new Map()
  const previews = includePreviews && !requested ? { byGuid: new Map(), bytes: 0, count: 0 } : null
  let extracted = 0
  const globalPax = Object.create(null)
  let nextPax = Object.create(null)
  let longName = ''
  let pathBytes = 0
  let members = 0
  let recognized = false
  while (await reader.available()) {
    const header = await reader.bytes(512)
    if (header.every(byte => byte === 0)) {
      const singleEndBlock = !(await reader.available())
      if (!singleEndBlock && (await reader.bytes(512)).some(byte => byte !== 0)) {
        throw invalid('TAR 结束标记不完整。')
      }
      await reader.finish()
      // 若 tar 中确实没有条目，查看器可正常显示空列表。
      const result = manifest(records, recognized || members === 0, includeGuids, previews?.byGuid)
      if (requested) {
        // pathname 和文件夹标记可能排在正文之后，必须读完整个归档才能确认。
        for (const guid of requested) {
          const record = records.get(guid)
          if (!record?.path || record.conflictingPath || record.directory || !files.has(guid)) {
            throw invalid('所选 Unity 资源正文缺失、路径无效或为文件夹，请重新打开资源包。')
          }
        }
        result.files = files
      }
      if (singleEndBlock) result.warnings.push('TAR 仅包含一个结束块，已读取至压缩流末尾。')
      return result
    }
    if (++members > packageLimits.members) throw invalid('包中 TAR 成员超过 50 万个。')
    const { name, size: rawSize, type } = parseHeader(header)
    let size = rawSize
    if ([120, 103, 76, 75].includes(type)) { // PAX 局部或全局扩展头，以及 GNU 长名称或长链接。
      if (size > packageLimits.extendedHeader) throw invalid('TAR 扩展头超过 1 MiB。')
      const content = await reader.bytes(size)
      if (type === 120) Object.assign(nextPax, paxFields(content))
      if (type === 103) Object.assign(globalPax, paxFields(content))
      if (type === 76) longName = utf8(content).replace(/\0+$/, '')
    } else {
      if (type === 83) throw invalid('暂不支持带稀疏文件的 TAR 包。')
      const effective = { ...globalPax, ...nextPax }
      const tarPath = (effective.path || longName || name).replace(/^(?:\.\/)+/, '')
      if (effective.size) {
        if (!/^\d+$/.test(effective.size) || !Number.isSafeInteger(Number(effective.size))) throw invalid('PAX 成员长度无效。')
        size = Number(effective.size)
      }
      nextPax = Object.create(null)
      longName = ''
      const match = /^([0-9a-f]{32})\/(asset\.meta|asset|pathname)\/?$/i.exec(tarPath)
      const regular = type === 0 || type === 48 || type === 55
      const preview = previews && regular && /^([0-9a-f]{32})\/preview\.png$/i.exec(tarPath)
      if (preview) {
        await readPreview(reader, previews, preview[1].toLowerCase(), size)
      } else if (match && (regular || (type === 53 && match[2] === 'asset'))) {
        recognized = true
        const guid = match[1].toLowerCase()
        const selected = requested?.has(guid)
        const record = records.get(guid) || {}
        records.set(guid, record)
        if (records.size > packageLimits.assets) throw invalid('Unity 资产数量超过 12 万个。')
        if (selected && match[2] === 'pathname' && size > packageLimits.pathBytes) {
          throw invalid('所选 Unity 资源的项目路径超过 16 KiB。')
        }
        if (match[2] === 'pathname' && size <= packageLimits.pathBytes) {
          pathBytes += size
          if (pathBytes > packageLimits.totalPathBytes) throw invalid('项目路径总长度超过 32 MiB。')
          const item = projectPath(await reader.bytes(size))
          if (!item && selected) throw invalid('所选 Unity 资源的项目路径无效。')
          if (item) {
            if (record.path && record.path !== item.path) record.conflictingPath = true
            record.path = item.path
            record.directory ||= item.directory
          }
        } else if (match[2] === 'asset.meta') {
          const folder = await isFolderMeta(reader, size)
          record.directory ||= folder
        } else if (match[2] === 'asset' && regular && selected) {
          if (tarPath.endsWith('/')) throw invalid('所选 Unity 资源的 asset 路径无效。')
          if (files.has(guid)) throw invalid('所选 Unity 资源的 GUID 包含重复的 asset 正文。')
          extracted += size
          if (extracted > packageLimits.extracted) throw invalid('所选 Unity 资源正文合计超过 256 MiB 预览上限。')
          record.size = size
          files.set(guid, await reader.blob(size))
        } else {
          if (match[2] === 'asset') {
            if (type === 53) record.directory = true
            else record.size ??= size
          }
          await reader.consume(size)
        }
      } else {
        await reader.consume(size)
      }
    }
    await reader.consume((512 - size % 512) % 512)
  }
  throw invalid('TAR 目录缺少结束标记，Unity 包可能未下载完整。')
}

// 解压并扫描 Unity 资源包。
export async function scanUnityPackage(fileOrStream, { includeGuids = false, includePreviews = false, extractGuids, signal } = {}) {
  signal?.throwIfAborted()
  const requested = requestedGuids(extractGuids)
  if (typeof DecompressionStream !== 'function') throw invalid('此浏览器不支持流式 Gzip 解压，请更新浏览器。')
  let compressed = 0
  const source = typeof fileOrStream?.getReader === 'function' ? fileOrStream : fileOrStream?.stream()
  if (!source) throw invalid('无法读取 Unity 包。')
  if (fileOrStream.size > packageLimits.compressed) throw invalid('Unity 包超过 4 GiB 压缩大小上限。')
  const bounded = source.pipeThrough(new TransformStream({
    // 响应流可能没有文件大小，解压前边读边算压缩包有多大。
    transform(chunk, controller) {
      if (!(chunk instanceof Uint8Array)) throw invalid('Unity 包的数据流不是二进制数据。')
      compressed += chunk.length
      if (compressed > packageLimits.compressed) throw invalid('Unity 包超过 4 GiB 压缩大小上限。')
      controller.enqueue(chunk)
    },
  }))
  const reader = new TarReader(bounded.pipeThrough(new DecompressionStream('gzip'), {signal}))
  try {
    const result = await readTar(reader, includeGuids, requested, includePreviews)
    signal?.throwIfAborted()
    return result
  } catch (error) {
    void reader.reader.cancel().catch(() => {})
    signal?.throwIfAborted()
    if (error instanceof PackageError || error?.name === 'AbortError') throw error
    throw invalid('Unity 包的 Gzip 数据无效、连接中断或下载不完整。')
  } finally {
    reader.reader.releaseLock()
  }
}
