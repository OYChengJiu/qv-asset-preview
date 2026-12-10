import * as decoder from 'texture2ddecoder-wasm';

const legacy = { DXT1: 1, DXT2: 2, DXT3: 2, DXT4: 3, DXT5: 3, ATI1: 4, BC4U: 4, ATI2: 5, BC5U: 5 };
const dxgi = { 71: 1, 72: 1, 74: 2, 75: 2, 77: 3, 78: 3, 80: 4, 83: 5, 95: 6, 98: 7, 99: 7 };

// 将未压缩 DDS 的位掩码通道展开为标准 RGBA，保留文件定义的行跨度。
function unpack(bytes, view, width, height, offset, bpp, masks) {
  const packed = bpp * width;
  const stride = view.getUint32(8, true) & 8 ? view.getUint32(20, true) : packed;
  if (stride < packed || offset + stride * height > bytes.length) throw new Error('DDS 像素数据不完整。');
  const channels = masks.map(mask => {
    const span = Math.clz32(mask & -mask);
    const shift = 31 - span;
    return mask ? [mask, shift, mask >>> shift] : null;
  });
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = offset + stride * y + bpp * x;
    let pixel = 0;
    for (let byte = 0; byte < bpp; byte++) pixel |= bytes[p + byte] << (8 * byte);
    for (let c = 0; c < 4; c++) {
      const entry = channels[c];
      data[(y * width + x) * 4 + c] = entry ? ((pixel & entry[0]) >>> entry[1]) * 255 / entry[2] : c === 3 ? 255 : 0;
    }
  }
  return data;
}

// 只解码第一面和最高分辨率层，检查压缩块长度后再交给 WASM。
export async function readDds(buffer, checkSize) {
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  if (bytes.length < 128 || view.getUint32(0, true) !== 0x20534444 || view.getUint32(4, true) !== 124 || view.getUint32(76, true) !== 32)
    throw new Error('DDS 文件头无效。');
  const width = view.getUint32(16, true), height = view.getUint32(12, true);
  checkSize(width, height);
  const flags = view.getUint32(80, true);
  const code = String.fromCharCode(...bytes.subarray(84, 88));
  const extended = (flags & 4) !== 0 && code === 'DX10';
  if (extended && bytes.length < 148) throw new Error('DDS 扩展文件头不完整。');
  const offset = extended ? 148 : 128;
  const format = extended ? view.getUint32(128, true) : 0;
  const bc = extended ? dxgi[format] : Object.hasOwn(legacy, code) ? legacy[code] : 0;
  if (!bc) {
    let bpp = view.getUint32(88, true) / 8;
    let masks = [92, 96, 100, 104].map(i => view.getUint32(i, true));
    if ([28, 29, 87, 88, 91, 93].includes(format)) {
      bpp = 4;
      masks = format < 30 ? [255, 0xff00, 0xff0000, 0xff000000] : [0xff0000, 0xff00, 255, [88, 93].includes(format) ? 0 : 0xff000000];
    } else if (extended || !(flags & 0x40) || ![2, 3, 4].includes(bpp)) {
      throw new Error('此 DDS 的像素压缩格式暂不支持。');
    }
    return { width, height, data: unpack(bytes, view, width, height, offset, bpp, masks) };
  }
  const blocksX = Math.ceil(width / 4);
  const length = blocksX * Math.ceil(height / 4) * ([1, 4].includes(bc) ? 8 : 16);
  if (offset + length > bytes.length) throw new Error('DDS 压缩块不完整。');
  const source = bytes.subarray(offset, offset + length);
  // 借 BC3 解 BC2 的颜色，先把透明度填满，后面再从原块取回每个像素的 4 位透明度。
  let compressed = source;
  if (bc === 2) {
    compressed = source.slice();
    for (let i = 0; i < length; i += 16) compressed.fill(255, i, i + 8);
  }
  const script = new URL('../../../node_modules/texture2ddecoder-wasm/wasm/texture2ddecoder.js', import.meta.url).href;
  const wasm = new URL('../../../node_modules/texture2ddecoder-wasm/wasm/texture2ddecoder.wasm', import.meta.url).href;
  await decoder.initialize({ wasmPath: script, locateFile: () => wasm });
  const pixels = await decoder[bc === 2 ? 'decode_bc3' : 'decode_bc' + bc](compressed, width, height);
  if (pixels?.length !== width * height * 4) throw new Error('无法解码 DDS 纹理。');
  const premultiplied = code === 'DXT2' || code === 'DXT4' || (extended && (view.getUint32(144, true) & 7) === 2);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    let alpha = pixels[i + 3];
    if (bc === 2) {
      const a = (y % 4) * 4 + x % 4;
      const block = (Math.floor(y / 4) * blocksX + Math.floor(x / 4)) * 16;
      alpha = ((source[block + (a >> 1)] >> ((a & 1) * 4)) & 15) * 17;
    }
    // 解码器给的是 BGRA，画布要 RGBA。预乘过的颜色要除以透明度，不然半透明的地方会发暗。
    const scale = premultiplied && alpha ? 255 / alpha : 1;
    const red = pixels[i + 2];
    pixels[i + 2] = Math.min(255, pixels[i] * scale);
    pixels[i + 1] = Math.min(255, pixels[i + 1] * scale);
    pixels[i] = Math.min(255, red * scale);
    pixels[i + 3] = alpha;
  }
  return { width, height, data: pixels };
}
