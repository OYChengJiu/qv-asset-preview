import occtScript from 'occt-import-js/dist/occt-import-js.js?url';
import occtWasm from 'occt-import-js/dist/occt-import-js.wasm?url';
import rhinoScript from 'rhino3dm/rhino3dm.js?url';
import rhinoWasm from 'rhino3dm/rhino3dm.wasm?url';
import { workerResult } from '../../shared/preview-worker.js';

const localUrl = url => new URL(url, document.baseURI).href;

// Rhino3dmLoader 保留模型的原始坐标和单位名。页面单位只适用于图纸。
const rhinoCentimeters = {
  Angstroms: 1e-8, Nanometers: 1e-7, Microns: 1e-4, Millimeters: .1, Centimeters: 1,
  Decimeters: 10, Meters: 100, Dekameters: 1000, Hectometers: 1e4, Kilometers: 1e5,
  Megameters: 1e8, Gigameters: 1e11, Microinches: 2.54e-6, Mils: .00254,
  Inches: 2.54, Feet: 30.48, Yards: 91.44, Miles: 160934.4,
  PrinterPoints: 2.54 / 72, PrinterPicas: 2.54 / 6, NauticalMiles: 185200,
  AstronomicalUnits: 1.495978707e13, LightYears: 9.4607304725808e17, Parsecs: 3.085677581491367e18,
};

// 在独立线程离散化 STEP 曲面，切换预览时回收建模内核。
function convertStep(file, signal) {
  signal.throwIfAborted();
  const worker = new Worker(localUrl(import.meta.env.BASE_URL + 'engine/step.js'));
  return workerResult(worker, { file, script: localUrl(occtScript), wasm: localUrl(occtWasm) }, signal);
}

// 使用本地 Rhino 解码器读取三角网格、曲线和点；仅加载文件内嵌图片。
async function readRhino(buffer, signal) {
  const [{ Rhino3dmLoader }, { LoadingManager }] = await Promise.all([
    import('three/addons/loaders/3DMLoader.js'), import('three'),
  ]);
  signal.throwIfAborted();
  const manager = new LoadingManager();
  manager.setURLModifier(url => {
    if (url === 'rhino3dm.js') return localUrl(rhinoScript);
    if (url === 'rhino3dm.wasm') return localUrl(rhinoWasm);
    if (/^(data:|blob:)/.test(url)) return url;
    return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3WQAAAAASUVORK5CYII=';
  });
  const loader = new Rhino3dmLoader(manager).setWorkerLimit(1);
  let abort;
  try {
    return await Promise.race([loader.parseAsync(buffer), new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    })]);
  } finally {
    signal.removeEventListener('abort', abort);
    // 初次下载内核时取消，仍要等加载器释放稍后才创建的临时工作线程地址。
    const release = () => {
      loader.dispose();
      if (loader.workerSourceURL) URL.revokeObjectURL(loader.workerSourceURL);
    };
    if (loader.workerSourceURL) release();
    else void loader.libraryPending?.then(release, release);
  }
}

// 让带内嵌贴图的模型完成图片解码，再写入供原查看器加载的 GLB。
async function prepareTextures(root) {
  const ready = [];
  root.traverse(object => {
    if (object.isCamera || object.isLight) object.visible = false;
    for (const material of [object.material].flat().filter(Boolean)) {
      for (const key of ['map', 'alphaMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap']) {
        const image = material[key]?.image;
        if (image instanceof HTMLImageElement) ready.push(image.decode().catch(() => { material[key] = null; }));
      }
    }
  });
  await Promise.all(ready);
}

// 读取打印包主模型声明的长度单位，将几何尺寸换算成米。
async function read3mf(buffer) {
  const [{ ThreeMFLoader }, { unzipSync }] = await Promise.all([
    import('three/addons/loaders/3MFLoader.js'), import('three/addons/libs/fflate.module.js'),
  ]);
  const bytes = new Uint8Array(buffer);
  const rels = unzipSync(bytes, { filter: entry => entry.name === '_rels/.rels' })['_rels/.rels'];
  const decode = new TextDecoder();
  const xml = new DOMParser();
  const relationship = [...xml.parseFromString(decode.decode(rels), 'application/xml').querySelectorAll('Relationship')]
    .find(item => item.getAttribute('Type')?.endsWith('/3dmodel'));
  const target = relationship?.getAttribute('Target')?.replace(/^\//, '');
  const model = target && unzipSync(bytes, { filter: entry => entry.name === target })[target];
  const unit = model && /<model\b[^>]*\bunit\s*=\s*["']([a-z]+)["']/i.exec(decode.decode(model.subarray(0, 65536)))?.[1];
  const scales = { micron: 1e-6, millimeter: .001, centimeter: .01, inch: .0254, foot: .3048, meter: 1 };
  const root = new ThreeMFLoader().parse(buffer);
  root.scale.multiplyScalar(Object.hasOwn(scales, unit) ? scales[unit] : scales.millimeter);
  return root;
}

// STL 有时不写有效面法线，按三角形绕序重建法线后再预览。
async function readStl(buffer) {
  const [{ STLLoader }, { DoubleSide, Mesh, MeshStandardMaterial }] = await Promise.all([
    import('three/addons/loaders/STLLoader.js'), import('three'),
  ]);
  const geometry = new STLLoader().parse(buffer);
  geometry.computeVertexNormals();
  const opacity = geometry.alpha ?? 1;
  const material = new MeshStandardMaterial({
    color: geometry.hasColors ? 0xffffff : 0xc7cace,
    vertexColors: Boolean(geometry.hasColors), roughness: .72, side: DoubleSide,
    opacity, transparent: opacity < 1,
  });
  return new Mesh(geometry, material);
}

// 将打印模型或 Rhino 模型转入已有的 GLB 预览管线。
export async function convertExtraModel(file, format, signal) {
  if (format === 'step' || format === 'stp') return convertStep(file, signal);
  const buffer = await file.arrayBuffer();
  signal.throwIfAborted();
  let root;
  if (format === '3dm') root = await readRhino(buffer, signal);
  else if (format === '3mf') root = await read3mf(buffer);
  else if (format === 'stl') root = await readStl(buffer);
  else {
    const { AMFLoader } = await import('three/addons/loaders/AMFLoader.js');
    root = new AMFLoader().parse(buffer);
    // AMF 加载器以毫米输出，转换为 GLB 约定的米。
    root.scale.multiplyScalar(.001);
  }
  let hasGeometry = false;
  root?.traverse(object => { hasGeometry ||= Boolean(object.geometry?.attributes.position?.count); });
  if (!hasGeometry) throw new Error(format === '3dm'
    ? '此 3DM 文件没有可预览的几何。请在 Rhino 中生成渲染网格后保存，或将曲面转换成网格。'
    : '打印模型中没有可预览的网格。');
  root.rotateX(-Math.PI / 2);
  await prepareTextures(root);
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  signal.throwIfAborted();
  const glb = await new GLTFExporter().parseAsync(root, { binary: true });
  const unit = root.userData.settings?.modelUnitSystem?.name?.replace(/^UnitSystem_/, '');
  const centimetersPerUnit = format === '3dm' ? rhinoCentimeters[unit] : undefined;
  return { glb, centimetersPerUnit, warnings: format === '3dm' && root.userData.warnings?.length
    ? ['部分 Rhino 对象无法转换，已显示文件中可读取的几何。'] : [] };
}
