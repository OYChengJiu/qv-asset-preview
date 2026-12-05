import './style.css';
import { icon } from './icons.js';
import { createSceneControls } from './scene-controls.js';
import { createMaterialPanel } from './material-panel.js';
import { createViewSettings } from './view-settings.js';
import { isTextureFile, isSubstanceFile, findTextureSets, inspectSubstance } from './materials.js';
import { grantAccess, readLaunch } from './fnos-auth.js';
import { fileGrantCodes, fnOSWarning, isFnOS, FnOSFailure, loadFnOSSelection, openFnOSPackageStream } from './fnos.js';

const $ = (id) => document.getElementById(id);
const all = (selector) => [...document.querySelectorAll(selector)];
all('[data-i]').forEach((el) => el.replaceWith(icon(el.dataset.i)));
const controls = createSceneControls();
const channelName = {
  comeMask: 'ComeMask',
  baseColor: '基础色',
  normal: '法线',
  roughness: '粗糙度',
  metallic: '金属度',
  ao: '环境光遮蔽',
  height: '高度',
  emissive: '自发光',
  orm: 'ORM',
  opacity: '不透明度',
};
const ext = (name) => name.split('.').pop().toLowerCase();
const stem = (name) => name.replace(/\.[^.]+$/, '');

let assets = [],
  selected,
  shape = 'sphere',
  channel = '',
  autoRotate = false,
  playing = false;
let viewer,
  epoch = 0,
  queue = Promise.resolve(),
  imageURL = '',
  imageScale = 1,
  panX = 0,
  panY = 0;
let packageView, packageRead;
let nasRead;
let maps = {},
  currentImage,
  startupSelection = 0;

function pressed(selector, value, field) {
  for (const b of all(selector)) b.setAttribute('aria-pressed', String(b.dataset[field] === value));
}
function titleText(asset) {
  return asset.title || stem(asset.filename);
}
function redraw() {
  const picker = $('asset-select');
  picker.replaceChildren(
    ...assets.map((a, i) => new Option(titleText(a), String(i), false, a === selected)),
  );
  $('asset-choice').hidden = assets.length <= 1;
}
$('asset-select').onchange = () => select(assets[Number($('asset-select').value)]);
async function geometry() {
  if (!viewer) {
    try {
      const { createViewer } = await import('./renderer.js');
      viewer = createViewer($('viewport'));
    } catch (error) {
      throw new Error(
        '浏览器无法初始化三维视图。请检查浏览器的 WebGL 与图形加速设置。二维贴图和内嵌预览仍可查看。' +
          '\n' +
          error.message,
      );
    }
  }
  viewer.resize();
  return viewer;
}
function note(msg = '') {
  $('notes').hidden = !msg;
  $('notes').textContent = msg;
}
function feedback(msg = '', detail = '') {
  $('feedback').textContent = msg;
  $('stage-message').hidden = !msg;
  $('failure-detail').textContent = detail;
  $('failure-detail').hidden = !detail;
}
function modelProgress(label = '', completed, total) {
  const box = $('model-loading'), bar = $('model-loading-progress');
  box.hidden = !label;
  $('model-loading-label').textContent = total ? label + ' ' + completed + ' / ' + total : label;
  box.title = $('model-loading-label').textContent;
  if (total) { bar.max = total; bar.value = completed; }
  else bar.removeAttribute('value');
}
function surface(mode) {
  $('stage').dataset.surface = mode;
  settings.setSurface(mode);
  $('panes').hidden = mode !== '3d';
  $('picture').hidden = mode !== 'image';
  $('package-pane').hidden = mode !== 'package';
  $('scene-toggle').hidden = mode === 'package';
  $('image-settings').hidden = mode !== 'image';
  $('model-settings').hidden = mode !== '3d';
  if (mode !== '3d') {
    materialPanel.detach();
    controls.asset(null);
    viewer?.setAutoRotate(false);
    viewer?.setAnimation(false);
  }
}
function imageTransform() {
  $('preview-image').style.transform = 'translate(' + panX + 'px,' + panY + 'px) scale(' + imageScale + ')';
  const im = $('preview-image');
  const ratio = im.naturalWidth && im.clientWidth ? im.clientWidth / im.naturalWidth : 1;
  $('zoom-label').textContent = Math.round(imageScale * ratio * 100) + '%';
}
function resetImage() {
  imageScale = 1;
  panX = panY = 0;
  imageTransform();
}
async function picture(file, token) {
  const im = $('preview-image');
  imageURL = URL.createObjectURL(file);
  im.src = imageURL;
  try {
    await im.decode();
    if (token !== epoch) return;
  } catch {
    if (token !== epoch) return;
    im.removeAttribute('src');
    URL.revokeObjectURL(imageURL);
    imageURL = '';
    throw new Error('浏览器无法解码这张图片。可将贴图导出为 PNG、JPEG 或 WebP 后查看。');
  }
  currentImage = file;
  surface('image');
  resetImage();
}
function updateToolbar() {
  $('turn').setAttribute('aria-pressed', String(autoRotate));
  $('animation').textContent = playing ? '暂停动画' : '播放动画';
}
function channelButtons(preview) {
  const items = Object.entries(maps).filter(([, f]) => f instanceof Blob);
  $('layers-section').hidden = !items.length;
  const list = [
    ['', '材质球'],
    ...items.map(([key]) => [key, channelName[key] || key]),
    ...(preview ? [['preview', '预览图']] : []),
  ];
  $('material-channel').replaceChildren(
    ...list.map(([key, name]) => new Option(name, key, false, key === channel)),
  );
}
$('material-channel').onchange = () => {
  channel = $('material-channel').value;
  renderSelected();
};
async function showPackage(asset, token) {
  const controller = new AbortController();
  const { signal } = controller;
  packageRead = controller;
  feedback('正在读取 Unity 资源包目录…');
  $('status').textContent = '正在读取资源包';
  $('package-actions').hidden = false;
  $('cancel-package').hidden = false;
  $('retry-package').hidden = true;
  try {
    const [{ inspectUnityPackage }, { createPackageBrowser }] = await Promise.all([
      import('./unity-package.js'), import('./package-browser.js'),
    ]);
    signal.throwIfAborted();
    const source = asset.nasPath ? await openFnOSPackageStream(asset.nasPath, signal) : asset.file;
    const result = await inspectUnityPackage(source, signal);
    if (token !== epoch) return;
    signal.throwIfAborted();
    packageView ??= createPackageBrowser($('package-pane'));
    packageView.show(asset.filename, result);
    surface('package');
    feedback();
    $('status').textContent = '资源包目录已就绪';
  } catch (error) {
    if (token !== epoch) return;
    if (asset.nasPath && error instanceof FnOSFailure && !signal.aborted) {
      showReadFailure(error.code, error.message);
      return;
    }
    feedback(signal.aborted ? '已取消读取资源包' : '无法显示资源包目录', signal.aborted ? '' : error.message);
    $('status').textContent = signal.aborted ? '已取消读取' : '打开失败';
    $('retry-package').hidden = false;
  } finally {
    controller.abort();
    if (controller === packageRead) {
      packageRead = null;
      $('cancel-package').hidden = true;
      $('package-actions').hidden = $('retry-package').hidden;
    }
  }
}
$('cancel-package').onclick = () => packageRead?.abort();
$('retry-package').onclick = () => {
  if (selected?.kind === 'package') renderSelected();
};

async function display(a, token) {
  if (token !== epoch) return;
  maps = {};
  if (a.kind === 'package') return showPackage(a, token);
  let preview = null,
    details = '';
  if (a.set) maps = a.set.maps;
  else if (isSubstanceFile(a.file)) {
    a.inspection ??= await inspectSubstance(a.file, a.companions);
    if (token !== epoch) return;
    maps = a.inspection.textureSet?.maps || {};
    preview = a.inspection.preview;
    details = a.inspection.message;
    if (Object.keys(maps).length) details = '使用同名 PBR 贴图渲染材质。';
  }
  note(details);
  channelButtons(preview);
  const hasMaps = Object.keys(maps).length > 0;
  $('shape-section').hidden = !hasMaps || Boolean(channel);
  pressed('[data-shape]', shape, 'shape');
  if (
    a.kind === 'texture' ||
    (channel && maps[channel]) ||
    (preview && (!hasMaps || channel === 'preview'))
  ) {
    const file = maps[channel] || preview || a.file;
    await picture(file, token);
    if (token !== epoch) return;

    if (preview && file === preview)
      note(a.inspection.source === 'embedded' ? '文件内嵌预览图' : '同目录预览图');
  } else if (hasMaps || a.kind === 'model') {
    surface('3d');
    const v = await geometry();
    if (token !== epoch) return;
    const result = hasMaps ? await v.showMaterial(maps, shape) : await v.showModel(a.file, a.companions);
    if (token !== epoch) {
      await result.finishMaterials?.(() => {});
      return;
    }
    v.setEnvironment(document.querySelector('[data-env][aria-pressed=true]').dataset.env);
    v.setExposure(Number($('exposure').value));
    v.setLightRotation(Number($('rotation').value));
    controls.asset(v);
    settings.applyTo(v);
    v.setAutoRotate(autoRotate);
    v.setAnimation(playing);
    $('animation').hidden = !result.animations;
    async function finishModel() {
      await materialPanel.attach(v, a);
      if (token !== epoch) return;
      const modelWarnings = [...(result.warnings || []), fnOSWarning(a.file)].filter(Boolean);
      const relatedTextures =
        isFnOS() &&
        ext(a.filename) === 'fbx' &&
        a.file === nasFile &&
        modelWarnings.some((w) => /贴图|纹理|Textures/i.test(w));
      $('grant-textures').hidden = !relatedTextures;
      if (relatedTextures && !fnOSWarning(a.file))
        modelWarnings.push('外置贴图可放在原来的 Textures 文件夹，再选择并授权素材目录。');
      note([details, ...modelWarnings].filter(Boolean).join('\n'));
    }
    if (result.finishMaterials) {
      modelProgress('正在准备贴图…');
      void (async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await result.finishMaterials(
          (...progress) => { if (token === epoch) modelProgress(...progress); },
          () => { if (token === epoch) controls.refreshAssetMaterials(); },
        );
        if (token !== epoch) return;
        controls.refreshAssetMaterials();
        await finishModel();
      })().catch(error => { if (token === epoch) note(error.message); })
        .finally(() => { if (token === epoch) modelProgress(); });
    } else {
      await finishModel();
      if (token === epoch) modelProgress();
    }
  } else {
    surface('none');
    feedback('此材质未找到可显示的预览', details);
    $('status').textContent = '需要预览图或配套贴图';
    return;
  }
  feedback();
  $('status').textContent = '预览就绪';
}
function renderSelected() {
  const token = ++epoch,
    a = selected;
  packageRead?.abort();
  packageRead = null;
  packageView?.clear();
  modelProgress();
  $('package-actions').hidden = true;
  viewer?.cancel();
  maps = {};
  currentImage = null;
  if (imageURL) {
    $('preview-image').removeAttribute('src');
    URL.revokeObjectURL(imageURL);
    imageURL = '';
  }
  $('animation').hidden = true;
  $('layers-section').hidden = true;
  $('shape-section').hidden = true;
  surface('none');
  feedback(a?.kind === 'model' ? '' : '正在读取资产…');
  if (a?.kind === 'model') modelProgress('正在打开模型…');
  note();
  $('status').textContent = '正在读取资产';
  queue = queue
    .catch(() => {})
    .then(() => display(a, token))
    .catch((err) => {
      if (token !== epoch) return;
      modelProgress();
      surface('none');
      feedback('无法显示预览', err.message || String(err));
      note(err.message || String(err));
      $('status').textContent = '打开失败';
    });
  return queue;
}
function select(a) {
  nasRead?.abort();
  $('nas-actions').hidden = true;
  $('grant-textures').hidden = true;
  $('stage').removeAttribute('data-waiting-file');
  selected = a;
  startupSelection++;
  channel = '';
  playing = false;
  document.title = titleText(a) + ' · QV素材预览';
  redraw();
  updateToolbar();
  return renderSelected();
}
function importFiles(collection, preferred = null) {
  const files = Array.from(collection);
  if (!files.length) return;
  const incoming = [],
    sets = findTextureSets(files);
  for (const f of files) {
    let kind;
    if (ext(f.name) === 'unitypackage') kind = 'package';
    else if (['fbx', 'gltf', 'glb', 'obj'].includes(ext(f.name))) kind = 'model';
    else if (isSubstanceFile(f)) kind = 'material';
    else if (isTextureFile(f)) kind = 'texture';
    if (kind) incoming.push({ kind, file: f, filename: f.name, companions: files });
  }
  for (const set of sets) {
    const members = Object.values(set.maps).filter((f) => f instanceof Blob);
    if (!members.length) continue;
    incoming.push({
      kind: 'material',
      file: members[0],
      filename: set.name,
      title: set.name,
      companions: files,
      set,
    });
  }
  if (!incoming.length) {
    $('status').textContent = '所选文件中没有支持的资产';
    return;
  }
  assets = preferred ? incoming.filter((a) => a.file === preferred && !a.set).slice(0, 1) : incoming;
  if (!assets.length) assets = incoming;
  if ($('help-center').open) $('help-center').close();
  select(
    (preferred && incoming.find((a) => a.file === preferred)) ||
      (files.length === 1 && incoming.find((a) => a.kind === 'texture')) ||
      incoming.find((a) => a.kind === 'model' || isSubstanceFile(a.file)) ||
      incoming.find((a) => a.set) ||
      incoming[0],
  );
}
const files = $('files'),
  folder = $('folder');
$('open').onclick = () => files.click();
$('open-folder').onclick = () => folder.click();
for (const input of [files, folder])
  input.onchange = () => {
    importFiles(input.files);
    input.value = '';
  };

all('[data-env]').forEach(
  (b) =>
    (b.onclick = () => {
      pressed('[data-env]', b.dataset.env, 'env');
      viewer?.setEnvironment(b.dataset.env);
      viewer?.setExposure(+$('exposure').value);
      viewer?.setLightRotation(+$('rotation').value);
    }),
);
all('[data-shape]').forEach(
  (b) =>
    (b.onclick = () => {
      shape = b.dataset.shape;
      renderSelected();
    }),
);
$('exposure').oninput = () => {
  $('ev').textContent = (+$('exposure').value).toFixed(2);
  viewer?.setExposure(+$('exposure').value);
};
$('rotation').oninput = () => {
  $('deg').textContent = $('rotation').value + '°';
  viewer?.setLightRotation(+$('rotation').value);
};
$('turn').onclick = () => {
  autoRotate = !autoRotate;
  viewer?.setAutoRotate(autoRotate);
  updateToolbar();
};
$('animation').onclick = () => {
  playing = !playing;
  viewer?.setAnimation(playing);
  updateToolbar();
};
const materialPanel = createMaterialPanel(controls);
const settings = createViewSettings({
  getViewer: () => viewer, controls, resetImage,
  onFullscreenError() {
    $('status').textContent = '当前窗口不支持全屏';
    if ($('stage').dataset.surface === 'none') return;
    const message = '当前飞牛窗口不允许浏览器全屏，可使用窗口右上角的最大化。';
    feedback(message);
    setTimeout(() => { if ($('feedback').textContent === message) feedback(); }, 2800);
  },
});

function zoom(factor) {
  imageScale = Math.min(16, Math.max(0.125, imageScale * factor));
  imageTransform();
}
$('zoom-in').onclick = () => zoom(1.25);
$('zoom-out').onclick = () => zoom(0.8);
$('image-fit').onclick = resetImage;
$('actual-size').onclick = () => {
  const im = $('preview-image');
  if (im.clientWidth) {
    imageScale = im.naturalWidth / im.clientWidth;
    panX = panY = 0;
    imageTransform();
  }
};
$('preview-image').onload = imageTransform;
const pic = $('picture');
pic.onwheel = (e) => {
  e.preventDefault();
  zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12);
};
let drag = null;
pic.onpointerdown = (e) => {
  pic.setPointerCapture(e.pointerId);
  drag = [e.clientX - panX, e.clientY - panY];
};
pic.onpointermove = (e) => {
  if (drag) {
    panX = e.clientX - drag[0];
    panY = e.clientY - drag[1];
    imageTransform();
  }
};
pic.onlostpointercapture = () => (drag = null);
window.addEventListener('dragover', (e) => {
  if (e.dataTransfer.types.includes('Files')) {
    e.preventDefault();
    $('stage').classList.add('dragging');
  }
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) $('stage').classList.remove('dragging');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  $('stage').classList.remove('dragging');
  importFiles(e.dataTransfer.files);
});
new ResizeObserver(() => {
  viewer?.resize();
  if (currentImage) imageTransform();
}).observe($('stage'));
let launch,
  nasFile,
  lastFailure = '',
  grantDirectory = false;
const nasHint = {
  GATEWAY_IDENTITY: '请从已登录的飞牛桌面重新打开当前文件。',
  USER_ACL: '请让文件所有者或管理员为当前账号开通读取权限，然后重试。',
  PACKAGE_DENIED: '请点击「授权此文件」，在飞牛确认窗口允许QV素材预览读取它。',
  ACCESS_DENIED: '请确认文件可读，再向飞牛申请当前文件的读取权限。',
  GRANT_REQUIRED: '此位置需要素材目录授权。请选择包含此资产的目录，然后重新读取。',
  PLATFORM_API: '无法查询飞牛权限服务，请检查系统版本及应用权限。',
  PATH: '此路径无法通过文件入口访问，请从文件管理重新打开。',
  NOT_FOUND: '请确认文件仍在原位置，或从本机选择一份副本。',
  TOO_LARGE: '模型或贴图超出本次预览的读取上限。',
  NETWORK: '请检查与飞牛的连接，然后重新读取。',
  AUTH_CANCELLED: '本次授权未完成，可以重新申请或从本机选择文件。',
};
function launchHeader() {
  const name = launch.path?.split('/').pop() || '飞牛文件';
  document.title = name + ' · QV素材预览';
}
function showReadFailure(code, message, route = false) {
  modelProgress();
  lastFailure = code;
  surface('none');
  launchHeader();
  note();
  feedback('无法打开飞牛文件');
  $('nas-actions').hidden = false;
  $('grant-file').hidden = !launch.valid || !fileGrantCodes.has(code);
  $('grant-dir').hidden = !launch.valid || !(fileGrantCodes.has(code) || code === 'GRANT_REQUIRED');
  $('retry-nas').hidden = !launch.valid;
  $('grant-route').hidden = !route;
  const hint = code === 'TOO_LARGE' && ext(launch.path || '') === 'unitypackage'
    ? 'Unity 资源包的压缩文件大小上限为 4 GiB。' : nasHint[code];
  const explanations = [...new Set([message, hint].filter(Boolean))];
  if (launch.valid && /\.fbx$/i.test(launch.path) && !$('grant-dir').hidden)
    explanations.push('FBX 使用外置贴图时，可单独选择包含模型与 Textures 的素材目录。');
  $('nas-detail').textContent =
    (launch.path?.split('/').pop() || '') + '\n' + explanations.join('\n') + '（' + code + '）';
  $('status').textContent = '飞牛文件读取失败';
}
async function readCurrentNAS() {
  const id = ++startupSelection;
  nasRead?.abort();
  const request = new AbortController();
  nasRead = request;
  $('nas-actions').hidden = true;
  $('grant-textures').hidden = true;
  surface('none');
  launchHeader();
  const openingModel = /\.(fbx|obj|glb|gltf)$/i.test(launch.path);
  modelProgress(openingModel ? '正在从飞牛读取模型…' : '');
  feedback(openingModel ? '' : '正在从飞牛读取资产…');
  $('status').textContent = '正在读取飞牛文件';
  note();
  try {
    if (ext(launch.path) === 'unitypackage') {
      const filename = launch.path.split('/').pop();
      const item = { kind: 'package', filename, nasPath: launch.path };
      assets = [item];
      return select(item);
    }
    const found = await loadFnOSSelection(launch.path, request.signal, (path, primary) => {
      if (openingModel) modelProgress((primary ? '正在读取模型 · ' : '正在读取几何依赖 · ') + path.split('/').pop());
      else feedback(primary ? '正在从飞牛读取资产…' : '正在读取关联文件…', path.split('/').pop());
    }, openingModel);
    if (id !== startupSelection || !found.length) return;

    nasFile = found[0];
    nasRead = null;
    importFiles(found, nasFile);
  } catch (err) {
    if (id === startupSelection) showReadFailure(err.code || 'NETWORK', err.message);
  } finally {
    if (nasRead === request) nasRead = null;
  }
}
async function requestGrant(directory, route = false) {
  const id = ++startupSelection;
  const textureAction = !$('grant-textures').hidden;
  grantDirectory = directory;
  const buttons = ['grant-file', 'grant-dir', 'grant-route', 'grant-textures'].map($);
  buttons.forEach((b) => (b.disabled = true));
  try {
    $('status').textContent = '等待飞牛授权确认';
    const result = await grantAccess(launch.path, directory, route);
    if (id !== startupSelection || result === 'navigating') return;
    if (result === 'granted') return await readCurrentNAS();
    if (textureAction) $('status').textContent = '已取消贴图目录授权';
    else showReadFailure('AUTH_CANCELLED', '');
  } catch (err) {
    if (id !== startupSelection) return;
    if (textureAction) {
      $('status').textContent = '贴图目录授权未完成';
      note(err.message + '\n可使用「导入文件夹」打开模型和 Textures。');
    } else showReadFailure(lastFailure || 'PACKAGE_DENIED', err.message, err.allowRoute);
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
}
$('grant-file').onclick = () => requestGrant(false);
$('grant-dir').onclick = $('grant-textures').onclick = () => requestGrant(true);
$('grant-route').onclick = () => requestGrant(grantDirectory, true);
$('retry-nas').onclick = readCurrentNAS;
$('recover-local').onclick = () => $('same-file').click();
$('same-file').onchange = (e) => {
  const picked = e.target.files[0];
  if (picked) {
    if (launch?.valid && picked.name !== launch.path.split('/').pop())
      $('nas-detail').textContent = '请选择同名文件，或在帮助中心的「预览工具」中打开其他文件。';
    else importFiles([picked], picked);
  }
  e.target.value = '';
};

async function start() {
  if (isFnOS() && location.search) {
    launch = readLaunch();
    if (launch) {
      redraw();
      if (!launch.valid) return showReadFailure('PATH', launch.error || '文件入口参数无效。');
      if (launch.cancelled) return showReadFailure('AUTH_CANCELLED', '');
      return readCurrentNAS();
    }
  }
  surface('none');
  $('stage').setAttribute('data-waiting-file', '');
  const hint = '请从飞牛文件管理打开要预览的文件';
  feedback(hint);
  $('status').textContent = hint;
}
start();
