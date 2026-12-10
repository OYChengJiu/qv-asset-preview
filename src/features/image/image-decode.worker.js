// 限制离线解码的像素数，避免损坏文件头申请完整显卡或系统内存。
function checkSize(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > 16384 || height > 16384 || width * height > 36_000_000)
    throw new Error('图片尺寸无效或超过 3600 万像素的离线解码上限。');
}

// 在读取 EXR 像素前校验首个图层的数据窗口。
function checkExrSize(buffer) {
  const view = new DataView(buffer), bytes = new Uint8Array(buffer);
  if (view.byteLength < 9 || view.getUint32(0, true) !== 20000630) throw new Error('EXR 文件头无效。');
  let offset = 8;
  const limit = Math.min(bytes.length, 1024 * 1024);
  while (offset < limit && bytes[offset]) {
    const keyEnd = bytes.indexOf(0, offset);
    if (keyEnd < 0 || keyEnd - offset > 255) break;
    const typeEnd = bytes.indexOf(0, keyEnd + 1);
    if (typeEnd < 0 || typeEnd - keyEnd > 255 || typeEnd + 5 > limit) break;
    const length = view.getUint32(typeEnd + 1, true), start = typeEnd + 5;
    if (start + length > limit) break;
    const key = new TextDecoder().decode(bytes.subarray(offset, keyEnd));
    if (key === 'dataWindow' && length === 16) {
      checkSize(view.getInt32(start + 8, true) - view.getInt32(start, true) + 1,
        view.getInt32(start + 12, true) - view.getInt32(start + 4, true) + 1);
      return;
    }
    offset = start + length;
  }
  throw new Error('EXR 文件缺少有效的数据窗口。');
}

// 将线性高动态范围像素映射到标准屏幕颜色，保留 Alpha。
function toneMap({ width, height, data }, bottomUp) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    let src = (bottomUp ? height - y - 1 : y) * width * 4;
    let dst = y * width * 4;
    for (let x = 0; x < width; x++, src += 4, dst += 4) {
      for (let c = 0; c < 3; c++) {
        const linear = Math.max(0, data[src + c]);
        const mapped = linear === Infinity ? 1 : linear / (1 + linear);
        pixels[dst + c] = (mapped <= .0031308 ? 12.92 * mapped : 1.055 * mapped ** (1 / 2.4) - .055) * 255;
      }
      pixels[dst + 3] = data[src + 3] * 255;
    }
  }
  return { width, height, data: pixels };
}

// 按格式调用离线解码器，统一返回可绘制的 RGBA 像素。
async function decode(buffer, format) {
  const view = new DataView(buffer);
  if (format === 'dds') return (await import('./dds-preview.js')).readDds(buffer, checkSize);
  if (format === 'tga') {
    checkSize(view.getUint16(12, true), view.getUint16(14, true));
    const { TGALoader } = await import('three/addons/loaders/TGALoader.js');
    return new TGALoader().parse(buffer);
  }
  if (format === 'psd') {
    checkSize(view.getUint32(18), view.getUint32(14));
    const { initializeCanvas, readPsd } = await import('ag-psd');
    initializeCanvas((width, height) => new OffscreenCanvas(width, height));
    const psd = readPsd(buffer, { skipLayerImageData: true, skipThumbnail: true, useImageData: true });
    if (!psd.imageData) throw new Error('PSD 中没有保存合成预览图。');
    const { width, height, data } = psd.imageData;
    // 十六位合成图按颜色通道下采样，三十二位合成图使用和 EXR 相同的色调映射。
    if (data instanceof Uint16Array) return { width, height, data: Uint8ClampedArray.from(data, value => value / 257) };
    if (data instanceof Float32Array) return toneMap(psd.imageData, false);
    return { width, height, data };
  }
  const { FloatType } = await import('three');
  if (format === 'hdr') {
    const header = new TextDecoder().decode(buffer.slice(0, 65536));
    const size = /^-Y\s+(\d+)\s+\+X\s+(\d+)\s*$/m.exec(header);
    if (!size) throw new Error('Radiance HDR 文件头或像素排列不受支持。');
    checkSize(Number(size[2]), Number(size[1]));
    const { HDRLoader } = await import('three/addons/loaders/HDRLoader.js');
    return toneMap(new HDRLoader().setDataType(FloatType).parse(buffer), false);
  }
  checkExrSize(buffer);
  const { EXRLoader } = await import('three/addons/loaders/EXRLoader.js');
  return toneMap(new EXRLoader().setDataType(FloatType).parse(buffer), true);
}

// 返回带透明度的 PNG Blob，让主界面继续使用现有缩放与平移功能。
self.onmessage = async ({ data: { file, format } }) => {
  try {
    const { data, width, height } = await decode(await file.arrayBuffer(), format);
    checkSize(width, height);
    const canvas = new OffscreenCanvas(width, height);
    const pixels = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
    canvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
    self.postMessage({ image: await canvas.convertToBlob() });
  } catch (error) {
    self.postMessage({ error: error.message || '无法读取图片像素。' });
  }
};
