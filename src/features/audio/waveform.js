// 把各声道的峰值合并到同一条时间轴。保留瞬态，左右声道反相也不会相互抵消。
export function extractPeaks(buffer) {
  const count = Math.min(8192, buffer.length);
  const peaks = new Float32Array(count);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel);
    let start = 0;
    for (let i = 0; i < count; i++) {
      const end = Math.floor((i + 1) * buffer.length / count);
      let value = peaks[i];
      for (; start < end; start++) value = Math.max(value, Math.abs(samples[start]));
      peaks[i] = value;
    }
  }
  const maximum = Math.max(...peaks);
  if (maximum > 0) for (let i = 0; i < count; i++) peaks[i] /= maximum;
  return peaks;
}

// 波形解码和媒体播放分开。限制额外的内存开销，切换文件时丢弃过期结果。
export async function readWaveform(source, duration, info, signal) {
  const rate = Math.min(48000, info.sampleRate || 44100, Math.floor(20_000_000 / (duration * (info.channels || 2))));
  if (!Number.isFinite(rate) || rate < 8000 || source.size > 96 * 1024 * 1024) return null;
  const data = await source.arrayBuffer();
  signal.throwIfAborted();
  const context = new OfflineAudioContext(1, 1, rate);
  const buffer = await context.decodeAudioData(data);
  signal.throwIfAborted();
  return extractPeaks(buffer);
}

// 仅在尺寸或音源变化时绘制。播放过程中用裁剪显示已播放部分。
export function drawWaveform(canvas, peaks, color) {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const density = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  if (!peaks) return;
  const ctx = canvas.getContext('2d');
  ctx.scale(density, density);
  ctx.fillStyle = color;
  for (let x = 0; x < width; x++) {
    const start = Math.floor(x * peaks.length / width);
    const end = Math.floor((x + 1) * peaks.length / width);
    let peak = peaks[start];
    for (let i = start + 1; i < end; i++) peak = Math.max(peak, peaks[i]);
    const radius = Math.max(.5, peak * height * .47);
    ctx.fillRect(x, height / 2 - radius, 1, radius * 2);
  }
}

export function clockTime(seconds, precise = false) {
  const ticks = precise ? Math.round(Math.max(0, seconds) * 100) : Math.floor(Math.max(0, seconds));
  const whole = precise ? Math.floor(ticks / 100) : ticks;
  const two = value => String(value).padStart(2, '0');
  const prefix = whole >= 3600 ? two(Math.floor(whole / 3600)) + ':' : '';
  return prefix + two(Math.floor(whole / 60) % 60) + ':' + two(whole % 60) + (precise ? '.' + two(ticks % 100) : '');
}
