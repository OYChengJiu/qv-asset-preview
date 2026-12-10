import { File as HdfFile } from 'jsfive';

// 定位 Painter 预设内嵌的预览图。
function readPreview(bytes) {
  const view = new DataView(bytes.buffer);
  const decoder = new TextDecoder('utf-16be');
  for (let pos = 4; pos + 52 < bytes.length; pos++) {
    if (bytes[pos] !== 0 || (bytes[pos+1] !== 95 && bytes[pos+1] !== 99)) continue;
    const keyLength = view.getUint32(pos-4);
    if (keyLength !== 28 && keyLength !== 38) continue;
    const key = decoder.decode(bytes.subarray(pos, pos+keyLength));
    const value = pos + keyLength;
    if (key === '__DEFAULT_PREVIEW__') {
      const length = view.getUint32(value);
      const start = value + 4;
      if (length < 12 || length > bytes.length - start) continue;
      const img = bytes.subarray(start, start+length);
      const head = String.fromCharCode(...img.subarray(0,12));
      let type;
      if (head.startsWith('RIFF') && head.endsWith('WEBP')) type = 'image/webp';
      if (head.startsWith('\x89PNG\r\n\x1a\n')) type = 'image/png';
      if (head.startsWith('\xff\xd8\xff')) type = 'image/jpeg';
      if (type) return new Blob([img], {type});
    }
    if (key === 'custom-preview' && view.getUint32(value) === 70 && view.getUint32(value+5) === 1) {
      // Qt 将 QImage 序列化为一组 PNG 数据块，外层没有记录字节数。
      const start = value+9;
      if (String.fromCharCode(...bytes.subarray(start,start+8)) !== '\x89PNG\r\n\x1a\n') continue;
      for (let i = start+8; i+12 <= bytes.length;) {
        const length = view.getUint32(i);
        const end = i+12+length;
        if (end > bytes.length) break;
        if (!length && view.getUint32(i+4) === 0x49454e44) {
          return new Blob([bytes.subarray(start,end)], {type:'image/png'});
        }
        i = end;
      }
    }
  }
  return null;
}

// Painter 也会内嵌各组成资源的预览。
// 只有这一层的预设元数据才描述完整的智能材质。
self.onmessage = async ({data: file}) => {
  try {
    const hdf = new HdfFile(await file.arrayBuffer(), file.name);
    const dataset = hdf.get('.alg_meta/preset.bin');
    if (dataset.shape.length !== 1 || dataset.shape[0] > 16 * 1024 * 1024 ||
        !/u1$/.test(dataset.dtype)) throw new Error();
    self.postMessage(readPreview(Uint8Array.from(dataset.value)));
  } catch {
    self.postMessage(null);
  }
};
