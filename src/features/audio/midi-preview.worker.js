import { Midi } from '@tonejs/midi';

const sampleRate = 24000;
const release = .09;

// 将标准 MIDI 音符混成单声道试听音频，让浏览器提供播放、暂停和进度控制。
function synthesize(buffer) {
  const midi = new Midi(buffer);
  const notes = midi.tracks.flatMap(track => track.notes.map(note => ({ note, drums: track.channel === 9 })));
  if (!notes.length) throw new Error('MIDI 文件中没有可播放的音符。');
  const length = Math.ceil((midi.duration + release) * sampleRate);
  // 总时长一样，叠在一起的音符越多，合成要算的采样点就越多。
  const work = notes.reduce((sum, { note, drums }) => sum + (drums ? .18 : note.duration + release) * sampleRate, 0);
  if (!Number.isSafeInteger(length) || length <= 0 || length > 720 * sampleRate || !Number.isFinite(work) || work > 120_000_000)
    throw new Error('MIDI 时长或音符密度超过试听上限。');
  const output = new Float32Array(length);
  for (const { note, drums } of notes) {
    const start = Math.max(0, Math.round(note.time * sampleRate));
    const sustain = drums ? .06 : note.duration;
    const end = Math.min(length, start + Math.ceil((sustain + release) * sampleRate));
    const pitch = drums ? 50 + note.midi * 2 : 440 * 2 ** ((note.midi - 69) / 12);
    const increment = 2 * Math.PI * pitch / sampleRate;
    for (let i = start; i < end; i++) {
      const t = (i - start) / sampleRate;
      const envelope = Math.min(1, t / .006) * Math.min(1, (sustain + release - t) / release) / (1 + 2 * t);
      const phase = (i - start) * increment;
      const wave = Math.sin(phase) + .22 * Math.sin(phase * (drums ? 5.7 : 2)) + .09 * Math.sin(phase * 3);
      output[i] += wave * envelope * note.velocity;
    }
  }
  let peak = 1;
  for (const sample of output) peak = Math.max(peak, Math.abs(sample));
  const pcm = Int16Array.from(output, sample => sample * 29000 / peak);
  const header = new ArrayBuffer(44), view = new DataView(header);
  new Uint8Array(header).set(new TextEncoder().encode('RIFF\0\0\0\0WAVEfmt '));
  view.setUint32(4, 36 + pcm.byteLength, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, 0x64617461);
  view.setUint32(40, pcm.byteLength, true);
  return new Blob([header, pcm], { type: 'audio/wav' });
}

// 生成可离线播放的临时音频，切换文件时由主界面回收工作线程。
self.onmessage = async ({ data: file }) => {
  try {
    self.postMessage({ audio: synthesize(await file.arrayBuffer()) });
  } catch (error) {
    self.postMessage({ error: error.message || '无法解析 MIDI 音符。' });
  }
};
