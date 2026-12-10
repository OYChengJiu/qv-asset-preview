// 通过轻量的 FBX 节点接口修复法线层。二进制 FBX 的属性缓冲区
// 使用零拷贝视图，无法识别的数据按原始字节保留。
// 对于文本 FBX，只将修改过的字段写回原文。
const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();
const child = (node, name) => node.children.find((item) => item.name === name);

// 建立二进制 FBX 节点的读写接口。
export function binaryFbx(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const is64bit = view.getUint32(23, true) >= 7500,
    offsetBytes = is64bit ? 8 : 4,
    headerSize = offsetBytes * 3 + 1;
  const readOffset = (offset) =>
    is64bit ? Number(view.getBigUint64(offset, true)) : view.getUint32(offset, true);
  const root = { children: [] };
  // 按节点边界递归读取子节点。
  function readChildren(parentNode, offset, limit, depth) {
    if (depth > 256) throw new Error('FBX 节点嵌套过深');
    while (offset + headerSize <= limit) {
      const end = readOffset(offset);
      if (!end) {
        parentNode.terminator = true;
        offset += headerSize;
        break;
      }
      const count = readOffset(offset + offsetBytes),
        propertiesLength = readOffset(offset + offsetBytes * 2);
      const nameStart = offset + headerSize,
        propertiesStart = nameStart + bytes[offset + offsetBytes * 3],
        childrenStart = propertiesStart + propertiesLength;
      if (!Number.isSafeInteger(end) || childrenStart > end || end > limit || end <= offset)
        throw new Error('FBX 节点长度无效');
      const node = {
        name: textDecoder.decode(bytes.subarray(nameStart, propertiesStart)),
        nameBytes: bytes.subarray(nameStart, propertiesStart),
        properties: bytes.subarray(propertiesStart, childrenStart),
        count,
        children: []
      };
      parentNode.children.push(node);
      // 常见 FBX 无须修改，先跳过无关的动画和材质子树。
      // 只有重写时才重新处理所有节点的结束偏移。
      if (childrenStart < end)
        Object.defineProperty(node, 'children', {
          configurable: true,
          // 从当前节点查找指定子项。
          get() {
            Object.defineProperty(node, 'children', { value: [] });
            if (readChildren(node, childrenStart, end, depth + 1) !== end)
              throw new Error('FBX 节点边界无效');
            return node.children;
          }
        });
      offset = end;
    }
    return offset;
  }
  const footer = readChildren(root, 27, bytes.length, 0);
  let changed = false;
  const stringProperty = (s) => {
    const name = textEncoder.encode(s),
      propertyBytes = new Uint8Array(5 + name.length);
    propertyBytes[0] = 83;
    new DataView(propertyBytes.buffer).setUint32(1, name.length, true);
    propertyBytes.set(name, 5);
    return propertyBytes;
  };
  const intProperty = (i) => {
    const propertyBytes = new Uint8Array(5);
    propertyBytes[0] = 73;
    new DataView(propertyBytes.buffer).setInt32(1, i, true);
    return propertyBytes;
  };
  const numberArrayProperty = (arr) => {
    const propertyBytes = new Uint8Array(13 + arr.byteLength),
      v = new DataView(propertyBytes.buffer);
    propertyBytes[0] = 100;
    v.setUint32(1, arr.length, true);
    v.setUint32(9, arr.byteLength, true);
    propertyBytes.set(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), 13);
    return propertyBytes;
  };
  const make = (name, properties, children = []) => ({
    name,
    nameBytes: textEncoder.encode(name),
    properties: properties || new Uint8Array(),
    count: properties ? 1 : 0,
    children,
    terminator: children.length > 0
  });
  return {
    root,
    // FBX 对象和连接都用 64 位 ID。按字符串保留，避免转成 Number 后两个 ID 撞在一起。
    fields(node) {
      if (!node) return [];
      const bytes = node.properties;
      const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const values = [];
      let pos = 0;
      while (pos < bytes.length && values.length < node.count) {
        const type = String.fromCharCode(bytes[pos++]);
        if (type === 'S') {
          const length = data.getUint32(pos, true);
          pos += 4;
          if (length > bytes.length - pos) throw new Error('FBX 字段长度无效');
          values.push(textDecoder.decode(bytes.subarray(pos, pos + length)).split('\0')[0]);
          pos += length;
        } else if (type === 'L') {
          values.push(String(data.getBigInt64(pos, true)));
          pos += 8;
        } else if (type === 'I' || type === 'F') {
          values.push(type === 'I' ? String(data.getInt32(pos, true)) : data.getFloat32(pos, true));
          pos += 4;
        } else if (type === 'D') {
          values.push(data.getFloat64(pos, true));
          pos += 8;
        } else break;
      }
      return values;
    },
    // 取得二进制数组元素数。
    arrayLength(node) {
      const p = node?.properties;
      if (!p || p.length < 13 || !'dfilbc'.includes(String.fromCharCode(p[0]))) return null;
      return new DataView(p.buffer, p.byteOffset, p.byteLength).getUint32(1, true);
    },
    // 读取节点中的整数属性。
    integer(node) {
      const p = node?.properties;
      if (!p?.length) return null;
      const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
      if (p[0] === 73 && p.length >= 5) return v.getInt32(1, true);
      if (p[0] === 89 && p.length >= 3) return v.getInt16(1, true);
      if (p[0] === 76 && p.length >= 9) return Number(v.getBigInt64(1, true));
      return null;
    },
    // 读取节点中的字符串属性。
    string(node) {
      return node?.properties[0] === 83 ? textDecoder.decode(node.properties.subarray(5)) : '';
    },
    // 读取节点中的数组属性。
    async array(node) {
      if (!node || node.properties.length < 13) return null;
      const propertyBytes = node.properties,
        v = new DataView(propertyBytes.buffer, propertyBytes.byteOffset, propertyBytes.byteLength),
        type = String.fromCharCode(propertyBytes[0]);
      const ArrayType = {
        d: Float64Array,
        f: Float32Array,
        i: Int32Array,
        b: Uint8Array,
        c: Uint8Array
      }[type];
      if (!ArrayType) return null;
      const count = v.getUint32(1, true),
        decodedSize = count * ArrayType.BYTES_PER_ELEMENT,
        encodedSize = v.getUint32(9, true);
      if (decodedSize > 512 * 1024 * 1024 || encodedSize > propertyBytes.length - 13)
        throw new Error('FBX 图层长度超限');
      const data = propertyBytes.subarray(13, 13 + encodedSize),
        encoding = v.getUint32(5, true);
      if (!encoding) {
        if (decodedSize !== data.length) throw new Error('FBX 图层长度不符');
        return new ArrayType(Uint8Array.from(data).buffer);
      }
      if (encoding !== 1) throw new Error('未知的 FBX 图层压缩方式');
      const reader = new Blob([data])
        .stream()
        .pipeThrough(new DecompressionStream('deflate'))
        .getReader();
      const out = new Uint8Array(decodedSize);
      let written = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value.length > decodedSize - written) throw new Error('FBX 图层解压尺寸不符');
          out.set(value, written);
          written += value.length;
        }
      } finally {
        await reader.cancel();
      }
      if (written !== decodedSize) throw new Error('FBX 图层解压不完整');
      return new ArrayType(out.buffer);
    },
    // 替换节点中的字符串数据。
    setString(node, value) {
      node.properties = stringProperty(value);
      changed = true;
    },
    // 替换节点中的数组数据。
    setArray(node, arr) {
      node.properties = numberArrayProperty(arr);
      changed = true;
    },
    // 写入逐面角点的法线。
    writeCornerNormals(layer, vectors) {
      for (const [name, properties] of [
        ['MappingInformationType', stringProperty('ByPolygonVertex')],
        ['ReferenceInformationType', stringProperty('Direct')],
        ['Normals', numberArrayProperty(vectors)]
      ]) {
        const node = child(layer, name);
        if (node) {
          node.properties = properties;
          node.count = 1;
        } else layer.children.push(make(name, properties));
      }
      changed = true;
    },
    // 追加默认法线层。
    addNormals(g, layer, arr) {
      g.children.push(
        make('LayerElementNormal', intProperty(0), [
          make('Version', intProperty(101)),
          make('Name', stringProperty('')),
          make('MappingInformationType', stringProperty('ByPolygonVertex')),
          make('ReferenceInformationType', stringProperty('Direct')),
          make('Normals', numberArrayProperty(arr))
        ])
      );
      layer.children.push(
        make('LayerElement', null, [
          make('Type', stringProperty('LayerElementNormal')),
          make('TypedIndex', intProperty(0))
        ])
      );
      changed = true;
    },
    // 输出修改后的二进制文件。
    finish() {
      if (!changed) return bytes;
      // 计算重写节点所占的字节数。
      function size(node) {
        return (node.size =
          headerSize +
          node.nameBytes.length +
          node.properties.length +
          node.children.reduce((s, k) => s + size(k), 0) +
          (node.terminator ? headerSize : 0));
      }
      const end = 27 + root.children.reduce((s, k) => s + size(k), 0) + headerSize;
      const out = new Uint8Array(end + bytes.length - footer),
        writer = new DataView(out.buffer);
      const write = (offset, value) =>
        is64bit
          ? writer.setBigUint64(offset, BigInt(value), true)
          : writer.setUint32(offset, value, true);
      // 写出节点及其子节点并更新结束偏移。
      function emit(node, offset) {
        write(offset, offset + node.size);
        write(offset + offsetBytes, node.count);
        write(offset + offsetBytes * 2, node.properties.length);
        out[offset + offsetBytes * 3] = node.nameBytes.length;
        let cursor = offset + headerSize;
        out.set(node.nameBytes, cursor);
        cursor += node.nameBytes.length;
        out.set(node.properties, cursor);
        cursor += node.properties.length;
        for (const c of node.children) {
          emit(c, cursor);
          cursor += c.size;
        }
      }
      out.set(bytes.subarray(0, 27));
      let offset = 27;
      for (const node of root.children) {
        emit(node, offset);
        offset += node.size;
      }
      out.set(bytes.subarray(footer), end);
      return out;
    }
  };
}

// 建立文本 FBX 的字段读写接口。
export function asciiFbx(bytes) {
  const source = textDecoder.decode(bytes),
    root = { children: [] },
    stack = [root],
    edits = [];
  // 仅识别 FBX 字段名、括号、带引号的内容和注释。
  // 数值数组和内嵌图像在实际用到之前留在原始文本中。
  const token = /;[^\r\n]*|"(?:\\.|[^"\\])*"|([\w]+)\s*:|[{}]/g;
  for (const match of source.matchAll(token)) {
    const owner = stack.at(-1),
      position = match.index;
    if (match[1]) {
      if (owner.last) owner.last.valueEnd = position;
      const node = {
        name: match[1],
        start: position,
        valueStart: position + match[0].length,
        children: []
      };
      owner.children.push(node);
      owner.last = node;
    } else if (match[0] === '{') {
      const node = owner.last;
      if (!node) throw new Error('FBX 文本层级无效');
      node.valueEnd = position;
      owner.last = null;
      stack.push(node);
    } else if (match[0] === '}') {
      if (stack.length < 2) throw new Error('FBX 文本括号无效');
      if (owner.last) owner.last.valueEnd = position;
      owner.close = position;
      stack.pop();
    }
  }
  if (stack.length !== 1) throw new Error('FBX 文本未结束');
  if (root.last) root.last.valueEnd = source.length;
  const valueText = (node) =>
    node
      ? source
          .slice(node.valueStart, node.valueEnd)
          .replace(/;[^\r\n]*/g, '')
          .trim()
      : '';
  return {
    root,
    // 识别文本节点中的属性字段。
    fields(node) {
      const values = [];
      for (const part of valueText(node).matchAll(/"((?:\\.|[^"\\])*)"|([^,\s]+)/g)) {
        values.push(part[1]?.replace(/\\(["\\])/g, '$1') ?? part[2]);
      }
      return values;
    },
    // 取得文本数组元素数。
    arrayLength(node) {
      const count = /^\*\s*(\d+)/.exec(valueText(node));
      return count ? Number(count[1]) : null;
    },
    // 读取文本节点的整数值。
    integer(node) {
      const first = /^[+-]?\d+/.exec(valueText(node));
      return first ? Number(first[0]) : null;
    },
    // 读取文本节点的字符串值。
    string(node) {
      return valueText(node).replace(/^"|"$/g, '');
    },
    // 读取文本节点的数值数组。
    async array(node) {
      if (!node) return null;
      const tokens = valueText(child(node, 'a') || node).match(
        /[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+-]?\d+)?/g
      );
      return tokens ? Float64Array.from(tokens, Number) : null;
    },
    // 登记字符串字段的替换内容。
    setString(node, value) {
      edits.push([node.valueStart, node.valueEnd, ' "' + value + '"\n']);
    },
    // 登记数组字段的替换内容。
    setArray(node, arr) {
      edits.push([
        node.start,
        node.close === undefined ? node.valueEnd : node.close + 1,
        node.name + ': *' + arr.length + ' { a: ' + arr.join(',') + ' }\n'
      ]);
    },
    // 写入文本格式的逐角点法线。
    writeCornerNormals(layer, vectors) {
      for (const [name, value] of [
        ['MappingInformationType', '"ByPolygonVertex"'],
        ['ReferenceInformationType', '"Direct"'],
        ['Normals', '*' + vectors.length + ' { a: ' + vectors.join(',') + ' }']
      ]) {
        const node = child(layer, name);
        if (node)
          edits.push([
            node.start,
            node.close === undefined ? node.valueEnd : node.close + 1,
            name + ': ' + value + '\n'
          ]);
        else edits.push([layer.close, layer.close, '\n' + name + ': ' + value + '\n']);
      }
    },
    // 为文本几何节点追加法线层。
    addNormals(geometry, layer, arr) {
      edits.push([
        geometry.close,
        geometry.close,
        '\nLayerElementNormal: 0 {\nVersion: 101\nName: ""\nMappingInformationType: "ByPolygonVertex"\nReferenceInformationType: "Direct"\nNormals: *' +
          arr.length +
          ' { a: ' +
          arr.join(',') +
          ' }\n}\n'
      ]);
      edits.push([
        layer.close,
        layer.close,
        '\nLayerElement: {\nType: "LayerElementNormal"\nTypedIndex: 0\n}\n'
      ]);
    },
    // 合并字段修改并返回 FBX 文本。
    finish() {
      if (!edits.length) return bytes;
      let at = 0;
      const pieces = [];
      for (const [start, end, value] of edits.sort((a, b) => a[0] - b[0])) {
        pieces.push(source.slice(at, start), value);
        at = end;
      }
      pieces.push(source.slice(at));
      return textEncoder.encode(pieces.join(''));
    }
  };
}
