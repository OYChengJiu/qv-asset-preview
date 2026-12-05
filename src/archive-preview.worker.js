async function getIcon({file, engineUrl, wasmUrl}) {
  const {default: SevenZip} = await import(/* @vite-ignore */ engineUrl);
  const lines = [];
  const archive = await SevenZip({locateFile: () => wasmUrl, print: line => lines.push(line), printErr: () => {}});
  const {FS} = archive;
  FS.mkdir('/input');
  FS.mount(archive.WORKERFS, {blobs: [{name: 'asset.7z', data: file}]}, '/input');
  const source = '/input/asset.7z';
  if (archive.callMain(['l', '-slt', '-ba', '--', source]) !== 0) return null;
  const entries = lines.join('\n').split(/\n\s*\n/).map(block => ({
    path: /^Path = (.+)$/m.exec(block)?.[1]?.replace(/\\/g, '/'),
    size: Number(/^Size = (\d+)$/m.exec(block)?.[1]),
  }));
  // Read only the published graph description and the image it explicitly names.
  const metadata = entries.find(e => e.size > 0 && e.size < 2e6 &&
    /^assemblies\/content\/\d+\/[\w .-]+\.xml$/i.test(e.path));
  if (!metadata) return null;
  function extract(entry) {
    if (archive.callMain(['e', '-y', '-bd', '-spd', '--', source, entry.path]) !== 0) throw new Error();
    return FS.readFile(entry.path.split('/').pop());
  }
  const xml = new TextDecoder().decode(extract(metadata));
  const icon = /<graph\s[^>]*?\sicon\s*=\s*["']([\w .-]+\.(?:png|jpe?g|webp))["']/i.exec(xml)?.[1];
  if (!icon) return null;
  const path = metadata.path.replace(/[^/]+$/, '') + icon;
  const entry = entries.find(e => e.path === path && e.size > 0 && e.size <= 16 * 1024 * 1024);
  if (!entry) return null;
  const ext = icon.split('.').pop().toLowerCase();
  return new Blob([extract(entry)], {type: 'image/' + (ext === 'jpg' ? 'jpeg' : ext)});
}

self.onmessage = async event => {
  try { self.postMessage(await getIcon(event.data)); }
  catch { self.postMessage(null); }
};
