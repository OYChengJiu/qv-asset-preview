import './audio-preview.css';
import { audioTypes, extension } from '../../app/preview-formats.js';
import { fnOSFilePath } from '../../platform/fnos/fnos.js';
import { icon } from '../../shared/icons.js';
import { workerResult } from '../../shared/preview-worker.js';
import { readAudioMetadata } from './audio-metadata.js';
import { clockTime, drawWaveform, readWaveform } from './waveform.js';

const $ = id => document.getElementById(id);

function fileSize(bytes) {
  const unit = bytes < 1024 ? 0 : bytes < 1024 ** 2 ? 1 : bytes < 1024 ** 3 ? 2 : 3;
  return Number((bytes / 1024 ** unit).toFixed(2)) + ' ' + ['B', 'KB', 'MB', 'GB'][unit];
}

function showRows(list, rows) {
  list.replaceChildren();
  for (const [key, value] of rows) {
    if (!value) continue;
    const label = document.createElement('dt'), text = document.createElement('dd');
    label.textContent = key;
    text.textContent = value;
    list.append(label, text);
  }
}

function showDetails(file, format, midi, info, duration) {
  const nas = fnOSFilePath(file);
  const path = nas || file.webkitRelativePath || '';
  const folder = path.slice(0, Math.max(0, path.lastIndexOf('/')));
  $('audio-directory').textContent = folder;
  $('audio-directory').title = folder;
  $('audio-directory').hidden = !folder;
  $('audio-name').textContent = file.name;
  $('audio-format').textContent = format.toUpperCase();
  showRows($('audio-file-info'), [
    ['文件类型', midi ? 'MIDI 序列' : '音频'],
    ['文件大小', fileSize(file.size)],
    ['修改时间', file.lastModified && new Date(file.lastModified).toLocaleString('sv-SE')],
    ['所在目录', folder],
  ]);
  const { sampleRate, channels, codec, bitrate } = info;
  const bps = !midi && (bitrate || (duration && file.size * 8 / duration));
  showRows($('audio-stream-info'), [
    ['文件格式', format.toUpperCase()],
    ['时长', duration && clockTime(duration, true)],
    [midi ? '试听采样率' : '采样率', sampleRate && sampleRate / 1000 + ' kHz'],
    [bitrate ? '码率' : '平均码率', bps && (bps >= 1e6 ? Number((bps / 1e6).toFixed(2)) + ' Mbps' : Math.round(bps / 1000) + ' kbps')],
    [midi ? '试听方式' : '音频编码', midi ? '本地合成' : codec],
    [midi ? '试听声道' : '声道', channels && (channels === 1 ? '单声道' : channels === 2 ? '立体声' : channels + ' 声道')],
  ]);
}

export function createAudioPreview() {
  const audio = $('preview-audio'), wave = $('audio-wave'), play = $('audio-play'), center = $('audio-center');
  const seek = $('audio-seek'), volume = $('audio-volume'), mute = $('audio-mute'), speed = $('audio-speed');
  const details = $('audio-details'), toggle = $('audio-details-toggle'), note = $('audio-wave-note');
  const compact = matchMedia('(max-width: 779px)');
  let url = '', session, peaks, frame, duration = 0;

  function setDetails(visible) {
    details.hidden = !visible;
    toggle.setAttribute('aria-expanded', String(visible));
  }
  setDetails(!compact.matches);
  compact.addEventListener('change', () => setDetails(!compact.matches));
  toggle.onclick = () => setDetails(details.hidden);
  $('audio-details-close').onclick = () => { setDetails(false); toggle.focus(); };

  function draw() {
    if (!url) return;
    drawWaveform($('audio-peaks'), peaks, '#9ca2ac');
    drawWaveform($('audio-played'), peaks, '#78b9ff');
    drawWaveform($('audio-mini'), peaks, '#aeb4be');
    const ruler = $('audio-ruler');
    ruler.replaceChildren();
    if (!duration) return;
    const divisions = Math.min(10, Math.max(1, Math.floor(wave.clientWidth / 108)));
    for (let i = 0; i <= divisions; i++) {
      const mark = document.createElement('span');
      mark.style.left = i / divisions * 100 + '%';
      mark.textContent = clockTime(duration * i / divisions, duration < 60);
      ruler.append(mark);
    }
  }
  const resize = new ResizeObserver(draw);
  resize.observe(wave);
  resize.observe($('audio-mini'));

  function progress() {
    const time = audio.currentTime || 0;
    const percentage = (duration ? Math.min(1, time / duration) : 0) * 100 + '%';
    wave.style.setProperty('--progress', percentage);
    seek.style.setProperty('--level', percentage);
    seek.value = time;
    const stamp = clockTime(time, duration < 60);
    $('audio-elapsed').textContent = stamp;
    seek.setAttribute('aria-valuetext', stamp);
  }
  function animate() {
    progress();
    if (!audio.paused && url) frame = requestAnimationFrame(animate);
  }
  function playback() {
    cancelAnimationFrame(frame);
    const paused = audio.paused || audio.ended;
    center.hidden = !paused;
    play.replaceChildren(icon(paused ? 'play' : 'pause'));
    play.setAttribute('aria-label', paused ? '播放' : '暂停');
    play.title = (paused ? '播放' : '暂停') + '（空格）';
    animate();
  }
  async function togglePlay() {
    if (!audio.paused) return audio.pause();
    const signal = session?.signal;
    try { await audio.play(); }
    catch (error) {
      if (!signal?.aborted && error.name !== 'AbortError') $('status').textContent = '无法播放此音频，请检查文件或浏览器权限';
    }
  }
  play.onclick = center.onclick = togglePlay;
  audio.onplay = audio.onpause = audio.onended = playback;
  audio.onseeked = progress;
  audio.onerror = () => { if (url) $('status').textContent = '音频播放失败，文件可能不完整'; };
  function jump(time) {
    if (!duration) return;
    audio.currentTime = Math.min(duration, Math.max(0, time));
    progress();
  }
  seek.oninput = () => jump(seek.valueAsNumber);
  $('audio-back').onclick = () => jump(audio.currentTime - 3);
  $('audio-forward').onclick = () => jump(audio.currentTime + 3);
  function scrub(event) {
    const box = wave.getBoundingClientRect();
    jump((event.clientX - box.left) / box.width * duration);
  }
  wave.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary || center.contains(event.target)) return;
    if (compact.matches && !details.hidden) return setDetails(false);
    wave.setPointerCapture(event.pointerId);
    scrub(event);
  };
  wave.onpointermove = event => { if (wave.hasPointerCapture(event.pointerId)) scrub(event); };
  document.addEventListener('keydown', event => {
    if ($('audio-pane').hidden || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey ||
        document.querySelector('dialog[open]') || !$('settings').hidden) return;
    if (event.key === 'Escape' && !details.hidden) return setDetails(false);
    if (event.target.closest('select, textarea, input:not(#audio-seek), summary')) return;
    if (event.key === ' ' && !event.target.closest('button')) {
      if (!event.repeat) void togglePlay();
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      jump(audio.currentTime + (event.key === 'ArrowLeft' ? -1 : 1) * (duration < 10 ? .1 : 1));
    } else return;
    event.preventDefault();
  });
  audio.onvolumechange = () => {
    const silent = audio.muted || !audio.volume;
    volume.value = audio.muted ? 0 : audio.volume;
    volume.style.setProperty('--level', volume.value * 100 + '%');
    mute.replaceChildren(icon(silent ? 'muted' : 'volume'));
    mute.title = silent ? '取消静音' : '静音';
    mute.setAttribute('aria-label', mute.title);
  };
  volume.oninput = () => { audio.volume = volume.valueAsNumber; audio.muted = false; };
  mute.onclick = () => {
    if (!audio.volume) { audio.volume = 1; audio.muted = false; }
    else audio.muted = !audio.muted;
  };
  $('audio-loop').onclick = () => {
    audio.loop = !audio.loop;
    $('audio-loop').setAttribute('aria-pressed', String(audio.loop));
  };
  speed.onchange = () => { audio.playbackRate = Number(speed.value); };

  function clear() {
    session?.abort();
    session = undefined;
    cancelAnimationFrame(frame);
    $('audio-directory').hidden = true;
    if (!url) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    URL.revokeObjectURL(url);
    url = '';
    peaks = null;
    duration = 0;
    for (const canvas of $('audio-pane').querySelectorAll('canvas')) canvas.width = 0;
  }

  // 浏览器能播放即可使用控制栏，波形随后独立加载。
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
    url = URL.createObjectURL(source);
    const listeners = new AbortController();
    try {
      const metadata = readAudioMetadata(source);
      await new Promise((resolve, reject) => {
        const options = { once: true, signal: listeners.signal };
        audio.addEventListener('loadedmetadata', resolve, options);
        audio.addEventListener('error', () => reject(new Error('浏览器无法播放此音频编码，或文件不完整。')), options);
        signal.addEventListener('abort', () => reject(signal.reason), options);
        audio.src = url;
        audio.load();
      });
      const info = await metadata;
      signal.throwIfAborted();
      duration = Number.isFinite(audio.duration) ? audio.duration : 0;
      seek.disabled = !duration;
      seek.max = duration || 1;
      $('audio-duration').textContent = duration ? clockTime(duration, duration < 60) : '--:--';
      audio.playbackRate = Number(speed.value);
      showDetails(file, format, midi, info, duration);
      playback();
      note.textContent = '正在生成波形…';
      draw();
      void readWaveform(source, duration, info, signal).catch(() => null).then(result => {
        if (signal.aborted) return;
        peaks = result;
        note.textContent = peaks ? '' : '此文件暂不显示波形，可使用下方进度条试听';
        draw();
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
