// Only archive headers, pathnames and folder flags are retained. Asset payloads
// can be much larger than the browser's memory and never become JS strings.
const MiB = 1024 * 1024
export const packageLimits = Object.freeze({
  compressed: 4 * 1024 * MiB,
  expanded: 16 * 1024 * MiB,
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

function utf8(bytes) {
  try {
    return decoder.decode(bytes)
  } catch {
    throw invalid('包内名称不是有效的 UTF-8 文本。')
  }
}

function field(header, start, length) {
  const bytes = header.subarray(start, start + length)
  const end = bytes.indexOf(0)
  return bytes.subarray(0, end < 0 ? bytes.length : end)
}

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

function parseHeader(block) {
  let unsigned = 0
  let signed = 0
  for (let i = 0; i < 512; i++) {
    const byte = i >= 148 && i < 156 ? 32 : block[i]
    unsigned += byte
    signed += byte > 127 ? byte - 256 : byte
  }
  const expected = tarNumber(block.subarray(148, 156))
  if (expected !== unsigned && expected !== signed) throw invalid('TAR 成员头校验失败，Unity 包可能已损坏。')
  // A PAX or GNU longname may supersede a fixed, byte-truncated name.
  // Replacement characters cannot match a Unity GUID member.
  let name = headerDecoder.decode(field(block, 0, 100))
  if (ascii.decode(block.subarray(257, 263)) === 'ustar\0') {
    const prefix = headerDecoder.decode(field(block, 345, 155))
    if (prefix) name = prefix + '/' + name
  }
  return { name, size: tarNumber(block.subarray(124, 136)), type: block[156] }
}

class TarReader {
  constructor(stream) {
    this.reader = stream.getReader()
    this.buffer = new Uint8Array()
    this.offset = 0
    this.total = 0
  }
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
  async bytes(size) {
    const result = new Uint8Array(size)
    let offset = 0
    await this.consume(size, chunk => {
      result.set(chunk, offset)
      offset += chunk.length
    })
    return result
  }
  async finish() {
    // Read through the gzip trailer; truncated streams can fail after the
    // tar terminator. Tape record padding consists exclusively of zero bytes.
    while (await this.available()) {
      if (this.buffer.subarray(this.offset).some(byte => byte !== 0)) {
        throw invalid('TAR 结束标记后包含非填充数据。')
      }
      this.offset = this.buffer.length
    }
  }
}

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

async function isFolderMeta(reader, size) {
  // Unity YAML places folderAsset at the top level. Scan bounded line prefixes
  // without accumulating long importer data or evaluating any YAML.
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

function manifest(records, recognized) {
  if (!recognized && records.size === 0) throw invalid('未找到 Unity 导出包的 GUID 目录和 pathname 清单。')
  const warnings = []
  const paths = new Set()
  const folders = new Set()
  const entries = []
  let folderCharacters = 0
  let noPath = 0
  let duplicates = 0
  for (const record of records.values()) {
    if (!record.path || record.conflictingPath) {
      noPath++
      continue
    }
    if (paths.has(record.path)) duplicates++
    paths.add(record.path)
    entries.push({ path: record.path, directory: !!record.directory, size: record.size ?? null })
    // Count unique parent paths before handing a manifest to the UI. Walking
    // up stops at the first known folder because its ancestors are known too.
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
    // A pathname-only ancestor can be inferred. An actual file with the same
    // path as a folder remains a separate list item with its original size.
    if (entry.size === null && folders.has(entry.path)) entry.directory = true
    if (entry.directory) entry.size = null
    else if (entry.size === null) noAsset++
  }
  if (noPath) warnings.push(noPath + ' 个 GUID 的项目路径缺失、冲突或无效，已跳过。')
  if (duplicates) warnings.push(duplicates + ' 个额外条目与其他 GUID 路径重名，已保留各条目。')
  if (noAsset) warnings.push(noAsset + ' 个条目缺少 asset 内容，大小未知。')
  return { entries, warnings }
}

async function readTar(reader) {
  const records = new Map()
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
      // A genuinely empty tar is also a valid empty selection for the viewer.
      const result = manifest(records, recognized || members === 0)
      if (singleEndBlock) result.warnings.push('TAR 仅包含一个结束块，已读取至压缩流末尾。')
      return result
    }
    if (++members > packageLimits.members) throw invalid('包中 TAR 成员超过 50 万个。')
    const { name, size: rawSize, type } = parseHeader(header)
    let size = rawSize
    if ([120, 103, 76, 75].includes(type)) { // PAX local/global, GNU long name/link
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
      if (match && (regular || (type === 53 && match[2] === 'asset'))) {
        recognized = true
        const guid = match[1].toLowerCase()
        const record = records.get(guid) || {}
        records.set(guid, record)
        if (records.size > packageLimits.assets) throw invalid('Unity 资产数量超过 12 万个。')
        if (match[2] === 'pathname' && size <= packageLimits.pathBytes) {
          pathBytes += size
          if (pathBytes > packageLimits.totalPathBytes) throw invalid('项目路径总长度超过 32 MiB。')
          const item = projectPath(await reader.bytes(size))
          if (item) {
            if (record.path && record.path !== item.path) record.conflictingPath = true
            record.path = item.path
            record.directory ||= item.directory
          }
        } else if (match[2] === 'asset.meta') {
          const folder = await isFolderMeta(reader, size)
          record.directory ||= folder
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

export async function scanUnityPackage(fileOrStream) {
  if (typeof DecompressionStream !== 'function') throw invalid('此浏览器不支持流式 Gzip 解压，请更新浏览器。')
  let compressed = 0
  const source = typeof fileOrStream?.getReader === 'function' ? fileOrStream : fileOrStream?.stream()
  if (!source) throw invalid('无法读取 Unity 包。')
  if (fileOrStream.size > packageLimits.compressed) throw invalid('Unity 包超过 4 GiB 压缩大小上限。')
  const bounded = source.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      if (!(chunk instanceof Uint8Array)) throw invalid('Unity 包的数据流不是二进制数据。')
      compressed += chunk.length
      if (compressed > packageLimits.compressed) throw invalid('Unity 包超过 4 GiB 压缩大小上限。')
      controller.enqueue(chunk)
    },
  }))
  const reader = new TarReader(bounded.pipeThrough(new DecompressionStream('gzip')))
  try {
    return await readTar(reader)
  } catch (error) {
    void reader.reader.cancel().catch(() => {})
    if (error instanceof PackageError || error?.name === 'AbortError') throw error
    throw invalid('Unity 包的 Gzip 数据无效、连接中断或下载不完整。')
  } finally {
    reader.reader.releaseLock()
  }
}
