import { icon } from '../../shared/icons.js';

// 使用 Unity 随包保存的缩略图，浏览清单和选择贴图时无需再读取资源正文。
export function packageIcon(entry, fallback) {
  if (!entry?.preview) return icon(fallback);
  const img = document.createElement('img');
  const url = URL.createObjectURL(entry.preview);
  img.alt = '';
  img.className = 'pkg-thumbnail';
  img.onload = () => URL.revokeObjectURL(url);
  img.onerror = () => {
    URL.revokeObjectURL(url);
    img.replaceWith(icon(fallback));
  };
  img.src = url;
  return img;
}
