import ArchiveWorker from './archive-preview.worker.js?worker';
import PainterWorker from './painter-preview.worker.js?worker';
import engineUrl from '7z-wasm/7zz.es6.js?url';
import wasmUrl from '7z-wasm/7zz.wasm?url';

// 从材质文件读取内嵌预览图。
export async function readEmbeddedPreview(file) {
  const painter = /\.spsm$/i.test(file.name);
  const magic = new Uint8Array(await file.slice(0,8).arrayBuffer());
  const signature = painter ? [137,72,68,70,13,10,26,10] : [55,122,188,175,39,28];
  if (!signature.every((b, i) => b === magic[i])) return null;
  const worker = painter ? new PainterWorker() : new ArchiveWorker();
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = e => resolve(e.data);
      worker.onerror = () => reject(new Error('读取器不可用'));
      timer = setTimeout(() => reject(new Error('材质预览读取超时')), 18000);
      worker.postMessage(painter ? file : {
        file, engineUrl: new URL(engineUrl, document.baseURI).href,
        wasmUrl: new URL(wasmUrl, document.baseURI).href,
      });
    });
  } finally {
    clearTimeout(timer);
    worker.terminate();
  }
}
