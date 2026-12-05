import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';

const scenes = new WeakMap();
const transform = ['coordinatesIndex','uScale','vScale','uOffset','vOffset','uAng','vAng','wAng',
  'uRotationCenter','vRotationCenter','wRotationCenter','wrapU','wrapV'];

// Browsers create a new File every time an OS file picker opens. Compare the
// compressed source bytes so aliases can share an upload and edits cannot go stale.
async function equalBytes(a, b) {
  const chunk = 2 * 1024 * 1024;
  for (let pos = 0; pos < a.size; pos += chunk) {
    const [ab, bb] = await Promise.all([a, b].map(f => f.slice(pos, pos + chunk).arrayBuffer()));
    const length = Math.floor(ab.byteLength / 4);
    const x = new Uint32Array(ab, 0, length), y = new Uint32Array(bb, 0, length);
    for (let i = 0; i < length; i++) if (x[i] !== y[i]) return false;
    const tail = new Uint8Array(ab, length * 4), other = new Uint8Array(bb, length * 4);
    for (let i = 0; i < tail.length; i++) if (tail[i] !== other[i]) return false;
  }
  return true;
}

async function upload(record, scene) {
  const { file, invertY, color, url } = record;
  const invalid = () => new Error('无法解码 ' + (file.name || '贴图') + '，请使用浏览器支持的图像。');
  const cancelled = () => new DOMException('场景已关闭', 'AbortError');
  if (!color && typeof createImageBitmap === 'function') {
    // Alpha-zero texels can contain independent metallic and occlusion values.
    try {
      record.bitmap = await createImageBitmap(file, {premultiplyAlpha: 'none', colorSpaceConversion: 'none',
        imageOrientation: invertY ? 'flipY' : 'from-image'});
    } catch { throw invalid(); }
  }
  if (scene.isDisposed) throw cancelled();
  let observer;
  try {
    await new Promise((resolve, reject) => {
      observer = scene.onDisposeObservable.addOnce(() => reject(cancelled()));
      record.first = new Texture(url, scene, {invertY, gammaSpace: color, buffer: record.bitmap || null,
        onLoad: resolve, onError: () => reject(invalid())});
    });
    record.storage = record.first.getInternalTexture();
  } finally { scene.onDisposeObservable.remove(observer); }
}

export async function loadImageTexture(file, scene, invertY, color = false, reference = null) {
  if (!(file instanceof Blob) || !file.size) throw new Error('请选择有效的贴图文件。');
  if (!scenes.has(scene)) scenes.set(scene, new Set());
  const live = scenes.get(scene);
  let record;
  for (const candidate of live) {
    if (candidate.invertY !== invertY || candidate.color !== color) continue;
    if (candidate.file === file) { record = candidate; break; }
    if (candidate.file.size !== file.size) continue;
    // A previously selected disk file can become unreadable after it is replaced.
    // The new selection can still be decoded independently.
    if (await equalBytes(candidate.file, file).catch(() => false) && live.has(candidate)) {
      record = candidate;
      break;
    }
  }
  if (!record) {
    record = {file, invertY, color, references: 0, url: URL.createObjectURL(file), first: null};
    live.add(record);
    record.ready = upload(record, scene);
  }
  record.references++;
  function release() {
    if (--record.references) return;
    live.delete(record);
    record.first?.dispose();
    record.bitmap?.close();
    URL.revokeObjectURL(record.url);
  }
  let texture;
  try {
    await record.ready;
    if (scene.isDisposed) throw new DOMException('场景已关闭', 'AbortError');
    if (record.first) {
      texture = record.first;
      record.first = null;
    } else {
      // Each slot owns its UV transform and sampler wrapper; all share one GPU image.
      record.storage.incrementReferences();
      try { texture = new Texture(null, scene, {internalTexture: record.storage, invertY, gammaSpace: color}); }
      catch (error) { record.storage.dispose(); throw error; }
    }
    texture.name = file.name || '手动贴图';
    texture.anisotropicFilteringLevel = 8;
    if (reference) for (const key of transform) {
      if (reference[key] !== undefined) texture[key] = reference[key];
    }
    texture.onDisposeObservable.addOnce(release);
    return texture;
  } catch (error) {
    texture?.dispose();
    release();
    throw error;
  }
}
