const imageExtension = /\.(?:png|jpe?g|webp|avif|bmp|gif)$/i;
export const isTextureFile = file => imageExtension.test(file?.name ?? '');
export const isSubstanceFile = file => /\.(?:sbsar|spsm)$/i.test(file?.name ?? '');
export const materialStrengthLimits = { metallic: 1, roughness: 1, normal: 10, ao: 1 };

const pathOf = file => (file.webkitRelativePath || file.name).replace(/\\/g, '/');
const parentOf = file => pathOf(file).split('/').slice(0, -1).join('/');
const stemOf = file => file.name.replace(/\.[^.]+$/, '');
const normalize = value => value.normalize('NFC').toLowerCase();

const channels = [
  ['comeMask', /(?:come|comp)[ _.-]?mask$/i],
  ['orm', /(?:occlusion[ _.-]?roughness[ _.-]?metallic|orm|arm)$/i],
  ['baseColor', /(?:base[ _.-]?colou?r|albedo|diffuse|colou?r|diff|bc)$/i],
  ['normal', /(?:normal|nrm|nor)(?:[ _.-]?(?:dx|gl|opengl|directx))?$/i],
  ['roughness', /(?:roughness|rough)$/i],
  ['metallic', /(?:metallic|metalness|metal)$/i],
  ['ao', /(?:ambient[ _.-]?occlusion|occlusion|ao)$/i],
  ['emissive', /(?:emissive|emission)$/i],
];

function textureParts(file) {
  const full = stemOf(file);
  const variant = full.match(/[ _.-]+(\d+k|1\d{3}|v\d+)$/i);
  const stem = variant ? full.slice(0, variant.index) : full;
  // Check longer packed-map names before suffixes such as "metallic".
  for (const [channel, pattern] of channels) {
    const match = pattern.exec(stem);
    if (!match) continue;
    const before = stem.slice(0, match.index);
    if (before && !/[ _.-]$/.test(before) && !/^[A-Z]/.test(match[0])) continue;
    return {prefix: before.replace(/[ _.-]+$/, ''), channel, variant: variant?.[1] || ''};
  }
  return null;
}

export function findTextureSets(files) {
  const sets = new Map();
  for (const file of files) {
    if (!isTextureFile(file)) continue;
    const part = textureParts(file);
    if (!part) continue;
    const dir = parentOf(file);
    const name = part.prefix || dir.split('/').pop() || '材质贴图';
    const key = JSON.stringify([dir, normalize(part.prefix), normalize(part.variant)]);
    if (!sets.has(key)) sets.set(key, {
      key, name: [name, part.variant].filter(Boolean).join(' '), maps: {}, dir, prefix: part.prefix,
    });
    const maps = sets.get(key).maps;
    // Prefer PBR base color over legacy diffuse when both were exported.
    if (!maps[part.channel] || (part.channel === 'baseColor' && /base[ _.-]?colou?r/i.test(file.name))) {
      maps[part.channel] = file;
    }
  }
  return [...sets.values()];
}

export async function inspectSubstance(file, files = []) {
  const stem = normalize(stemOf(file));
  const dir = parentOf(file);
  const nearby = Array.from(files).filter(f => parentOf(f) === dir);
  const sets = findTextureSets(nearby).filter(s => normalize(s.prefix) === stem);
  const textureSet = sets[0] || null;
  const candidates = nearby.filter(isTextureFile);
  const previewNames = [stem + '_preview', stem + '.preview', stem + '_thumbnail', stem];
  const sidecar = previewNames.map(name => candidates.find(f => normalize(stemOf(f)) === name)).find(Boolean);
  if (sidecar) return {preview: sidecar, source: 'sidecar', textureSet, message: '同目录预览图'};
  let preview = null;
  let detail = '';
  if (file.size > 128 * 1024 * 1024) {
    detail = '材质包超过 128 MiB 的内嵌图读取上限。';
  } else {
    try {
      const { readEmbeddedPreview } = await import('./substance-reader.js');
      preview = await readEmbeddedPreview(file);
    } catch {
      detail = '无法读取该版本的内嵌预览。';
    }
  }
  const format = file.name.toLowerCase().endsWith('.spsm') ? 'SPSM' : 'SBSAR';
  const guide = format === 'SPSM'
    ? '可在 Painter 中应用智能材质并导出贴图。'
    : '可使用随附的 bake_sbsar_v01.ps1 或 Substance Player 导出贴图。';
  const message = preview ? '文件内嵌预览图' : textureSet ? '已匹配同名 PBR 贴图。' :
    (detail || '文件中未找到可读取的预览图。') + guide + '也可一并打开同目录的“文件名_preview.png”。';
  return {preview, source: preview ? 'embedded' : null, textureSet, message};
}

