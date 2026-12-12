import { decodedImageFormats, extension } from '../../app/preview-formats.js';
import { workerResult } from '../../shared/preview-worker.js';

// 包内贴图和独立图片共用解码器，浏览器原生支持的图片保留原文件。
export async function decodeImageFile(file, signal) {
  const format = extension(file.name);
  if (!decodedImageFormats.has(format)) return file;
  const worker = new Worker(new URL('./image-decode.worker.js', import.meta.url), { type: 'module' });
  const { image } = await workerResult(worker, { file, format }, signal);
  const decoded = new File([image], file.name + '.png', { type: 'image/png' });
  decoded.sourceName = file.name;
  return decoded;
}

// 管理图片预览及其缩放和平移状态。
export function createImagePreview() {
  const $ = id => document.getElementById(id);
  const image = $('preview-image');
  const picture = $('picture');
  let url = '', ready = false, scale = 1, panX = 0, panY = 0, drag = null;
  let decoding;

  // 把缩放和平移应用到图片元素。
  function transform() {
    image.style.transform = 'translate(' + panX + 'px,' + panY + 'px) scale(' + scale + ')';
    const ratio = image.naturalWidth && image.clientWidth ? image.naturalWidth / image.clientWidth : 1;
    $('zoom-label').textContent = Math.round(scale / ratio * 100) + '%';
  }
  // 恢复图片的初始视图。
  function reset() {
    scale = 1;
    panX = panY = 0;
    transform();
  }
  // 清除当前图片并释放对象地址。
  function clear() {
    decoding?.abort();
    decoding = null;
    ready = false;
    drag = null;
    if (!url) return;
    image.removeAttribute('src');
    URL.revokeObjectURL(url);
    url = '';
  }
  // 加载选中的图片并更新预览。
  async function open(file, isCurrent) {
    const format = extension(file.name);
    try {
      if (decodedImageFormats.has(format)) {
        decoding = new AbortController();
        file = await decodeImageFile(file, decoding.signal);
        if (!isCurrent()) return false;
      }
      url = URL.createObjectURL(file);
      image.src = url;
      await image.decode();
    } catch (error) {
      if (!isCurrent()) return false;
      clear();
      throw new Error(decodedImageFormats.has(format)
        ? format.toUpperCase() + ' 预览失败。' + (error.message || '')
        : '浏览器无法解码这张图片。可将贴图导出为 PNG、JPEG 或 WebP 后查看。');
    }
    // 要是刚刚切走了，旧图解码完也别把当前页面切回图片。
    if (!isCurrent()) return false;
    ready = true;
    return true;
  }
  // 围绕鼠标指向的位置缩放。
  function zoom(factor) {
    scale = Math.min(16, Math.max(0.125, scale * factor));
    transform();
  }

  $('zoom-in').onclick = () => zoom(1.25);
  $('zoom-out').onclick = () => zoom(0.8);
  $('image-fit').onclick = reset;
  $('actual-size').onclick = () => {
    if (!image.clientWidth) return;
    scale = image.naturalWidth / image.clientWidth;
    panX = panY = 0;
    transform();
  };
  image.onload = transform;
  picture.onwheel = event => {
    event.preventDefault();
    zoom(event.deltaY < 0 ? 1.12 : 1 / 1.12);
  };
  picture.onpointerdown = event => {
    picture.setPointerCapture(event.pointerId);
    drag = [event.clientX - panX, event.clientY - panY];
  };
  picture.onpointermove = event => {
    if (!drag) return;
    panX = event.clientX - drag[0];
    panY = event.clientY - drag[1];
    transform();
  };
  picture.onlostpointercapture = () => { drag = null; };
  return { open, clear, reset, resize() { if (ready) transform(); } };
}

