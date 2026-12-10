export const extraModelFormats = new Set(['3dm', '3ds', '3mf', 'amf', 'stl', 'step', 'stp']);
export const modelFormats = new Set(['fbx', 'obj', 'glb', 'gltf', ...extraModelFormats]);
export const decodedImageFormats = new Set(['tga', 'dds', 'psd', 'hdr', 'exr']);
export const audioTypes = Object.freeze({
  wav: 'audio/wav', ogg: 'audio/ogg', mp3: 'audio/mpeg', flac: 'audio/flac',
  midi: 'audio/midi', mid: 'audio/midi',
});

// 统一处理本机和飞牛文件名中大小写不同的扩展名。
export function extension(name = '') {
  const dot = name.lastIndexOf('.');
  return dot > Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) ? name.slice(dot + 1).toLowerCase() : '';
}

// 识别可交给预览器的音频文件。
export function isAudio(name) {
  return Object.hasOwn(audioTypes, extension(name));
}

// 校验飞牛入口的扩展名。具体读取权限仍由飞牛服务核验。
export function supportsPreview(name) {
  const ext = extension(name);
  return modelFormats.has(ext) || decodedImageFormats.has(ext) || isAudio(name) ||
    /^(unitypackage|sbsar|spsm|png|jpe?g|webp|avif|gif|bmp)$/.test(ext);
}
