export function createImagePreview() {
  const $ = id => document.getElementById(id);
  const image = $('preview-image');
  const picture = $('picture');
  let url = '', ready = false, scale = 1, panX = 0, panY = 0, drag = null;

  function transform() {
    image.style.transform = 'translate(' + panX + 'px,' + panY + 'px) scale(' + scale + ')';
    const ratio = image.naturalWidth && image.clientWidth ? image.naturalWidth / image.clientWidth : 1;
    $('zoom-label').textContent = Math.round(scale * ratio * 100) + '%';
  }
  function reset() {
    scale = 1;
    panX = panY = 0;
    transform();
  }
  function clear() {
    ready = false;
    drag = null;
    if (!url) return;
    image.removeAttribute('src');
    URL.revokeObjectURL(url);
    url = '';
  }
  async function open(file, isCurrent) {
    url = URL.createObjectURL(file);
    image.src = url;
    try {
      await image.decode();
    } catch {
      if (!isCurrent()) return false;
      clear();
      throw new Error('浏览器无法解码这张图片。可将贴图导出为 PNG、JPEG 或 WebP 后查看。');
    }
    // 要是刚刚切走了，旧图解码完也别把当前页面切回图片。
    if (!isCurrent()) return false;
    ready = true;
    return true;
  }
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
