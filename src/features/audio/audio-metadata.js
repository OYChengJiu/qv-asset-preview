// 只读源文件头。浏览器解码后可能已经按输出设备的采样率重采样。
function matches(view, offset, text) {
  if (offset + text.length > view.byteLength) return false;
  for (let i = 0; i < text.length; i++)
    if (view.getUint8(offset + i) !== text.charCodeAt(i)) return false;
  return true;
}

function wave(view) {
  // fmt 前可能有附加块。RIFF 中每个块的起始位置按偶数字节对齐。
  let offset = 12;
  while (offset + 8 <= view.byteLength) {
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (!matches(view, offset, 'fmt ')) {
      offset = start + size + (size & 1);
      continue;
    }
    if (size < 16 || start + size > view.byteLength) break;
    let format = view.getUint16(start, true), bits = view.getUint16(start + 14, true);
    const channels = view.getUint16(start + 2, true), sampleRate = view.getUint32(start + 4, true);
    if (!channels || !sampleRate) break;
    if (format === 0xfffe && size >= 40) {
      // WAVEFORMATEXTENSIBLE 可将有效位数与实际存储宽度分开。
      format = view.getUint32(start + 24, true);
      bits = view.getUint16(start + 18, true) || bits;
    }
    const result = { sampleRate, channels };
    if ((format === 1 || format === 3) && bits) {
      result.codec = `${format === 1 ? 'PCM' : 'Float'} ${bits}-bit${bits > 8 ? ' LE' : ''}`;
      const bytesPerSecond = view.getUint32(start + 8, true);
      if (bytesPerSecond) result.bitrate = bytesPerSecond * 8;
    }
    return result;
  }
  return {};
}

function ogg(view) {
  if (view.byteLength < 28 || view.getUint8(4) !== 0 || !view.getUint8(26)) return {};
  const start = 27 + view.getUint8(26), size = view.getUint8(27);
  if (start + size > view.byteLength) return {};
  if (size >= 30 && matches(view, start, '\x01vorbis')) {
    const channels = view.getUint8(start + 11), sampleRate = view.getUint32(start + 12, true);
    if (channels && sampleRate) return { channels, sampleRate, codec: 'Vorbis' };
  }
  if (size >= 19 && matches(view, start, 'OpusHead')) {
    const channels = view.getUint8(start + 9), sampleRate = view.getUint32(start + 12, true);
    // OpusHead 记录编码前的输入采样率。0 表示未知，不能用播放时钟 48 kHz 代替。
    if (channels) return { channels, codec: 'Opus', ...(sampleRate && { sampleRate }) };
  }
  return {};
}

function parseHeader(view) {
  if (matches(view, 0, 'RIFF') && matches(view, 8, 'WAVE')) return wave(view);
  if (matches(view, 0, 'OggS')) return ogg(view);
  if (matches(view, 0, 'fLaC')) {
    // 首块为 34 字节的 STREAMINFO。采样率、声道数和位深分别占 20、3、5 位。
    if (view.byteLength < 42 || (view.getUint32(4) & 0x7fffffff) !== 34) return {};
    const flags = view.getUint32(18), sampleRate = flags >>> 12;
    const channels = ((flags >>> 9) & 7) + 1, bits = ((flags >>> 4) & 31) + 1;
    if (!sampleRate || bits < 4) return {};
    return { sampleRate, channels, codec: `FLAC ${bits}-bit` };
  }
  // MPEG 帧同步字及 Layer III 标记。首帧的码率不能代表整段变码率音频。
  if (view.byteLength < 4 || (view.getUint16(0) & 0xffe6) !== 0xffe2) return {};
  const version = (view.getUint8(1) >> 3) & 3, rate = (view.getUint8(2) >> 2) & 3;
  if (version === 1 || rate === 3 || (view.getUint8(2) >> 4) === 15) return {};
  const sampleRate = [44100, 48000, 32000][rate] / [4, 0, 2, 1][version];
  const channels = view.getUint8(3) >> 6 === 3 ? 1 : 2;
  return { sampleRate, channels, codec: `MPEG-${['2.5', '', '2', '1'][version]} Layer III` };
}

export async function readAudioMetadata(file) {
  try {
    let view = new DataView(await file.slice(0, 64 * 1024).arrayBuffer());
    if (view.byteLength >= 10 && matches(view, 0, 'ID3')) {
      // 跳过 ID3v2 封面等标签。长度的每个字节只有低 7 位有效。
      let size = 0;
      for (let i = 6; i < 10; i++) {
        const byte = view.getUint8(i);
        if (byte > 127) return {};
        size = size * 128 + byte;
      }
      const start = size + (view.getUint8(3) === 4 && (view.getUint8(5) & 16) ? 20 : 10);
      view = new DataView(await file.slice(start, start + 42).arrayBuffer());
    }
    return parseHeader(view);
  } catch {
    // 元数据读取失败时仍让播放器尝试打开文件。
    return {};
  }
}
