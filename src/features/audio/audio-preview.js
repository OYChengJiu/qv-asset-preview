import { audioTypes, extension } from '../../app/preview-formats.js';
import { workerResult } from '../../shared/preview-worker.js';

// 复用浏览器音频控件，并将 MIDI 交给本地合成线程。
export function createAudioPreview(audio, name, detail) {
  let url = '', session;

  // 暂停播放、取消合成并释放上一首的临时地址。
  function clear() {
    session?.abort();
    session = undefined;
    if (!url) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    URL.revokeObjectURL(url);
    url = '';
  }

  // 等待音频元数据读取成功，避免损坏或不受支持的编码显示为就绪。
  async function open(file) {
    session = new AbortController();
    const { signal } = session;
    const format = extension(file.name), midi = format === 'mid' || format === 'midi';
    let source = new Blob([file], { type: audioTypes[format] });
    if (midi) {
      const worker = new Worker(new URL('./midi-preview.worker.js', import.meta.url), { type: 'module' });
      source = (await workerResult(worker, file, signal)).audio;
    }
    signal.throwIfAborted();
    name.textContent = file.name;
    detail.textContent = midi ? 'MIDI · 合成音色试听' : format.toUpperCase();
    url = URL.createObjectURL(source);
    const listeners = new AbortController();
    try {
      await new Promise((resolve, reject) => {
        const options = { once: true, signal: listeners.signal };
        audio.addEventListener('loadedmetadata', resolve, options);
        audio.addEventListener('error', () => reject(new Error('浏览器无法播放此音频编码，或文件不完整。')), options);
        signal.addEventListener('abort', () => reject(signal.reason), options);
        audio.src = url;
        audio.load();
      });
    } catch (error) {
      if (!signal.aborted) clear();
      throw error;
    } finally {
      listeners.abort();
    }
  }

  return { clear, open };
}
