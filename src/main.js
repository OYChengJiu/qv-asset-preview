import './style.css';
import { version } from '../package.json';
import { icon } from './shared/icons.js';
import { createViewSettings } from './app/view-settings.js';
import { createWorkspace } from './app/workspace.js';
import { catalogFiles } from './app/asset-catalog.js';
import { createModelPreview } from './features/model/model-preview.js';
import { createSceneControls } from './features/model/scene-controls.js';
import { createMaterialPanel } from './features/material/material-panel.js';
import { prepareMaterial } from './features/material/material-preview.js';
import { createImagePreview } from './features/image/image-preview.js';
import { createAudioPreview } from './features/audio/audio-preview.js';
import { createPackagePreview } from './features/unity-package/package-preview.js';
import { createFnOSLaunch } from './platform/fnos/launch.js';
import { fnOSWarning, isFnOS } from './platform/fnos/fnos.js';

const $ = (id) => document.getElementById(id);
document.querySelector('.brand').hidden = isFnOS();
$('app-version').textContent = `QV素材预览 · ${version}`;
$('version-number').textContent = version;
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
const stem = (name) => name.replace(/\.[^.]+$/, '');

let assets = [],
  selected,
  shape = 'sphere',
  channel = '';
let epoch = 0, queue = Promise.resolve();
const { getViewer, load: loadViewer } = createModelPreview($('viewport'));
const image = createImagePreview();
const audio = createAudioPreview();

// 同步切换按钮的按下状态。
function pressed(selector, value, field) {
  for (const b of all(selector)) b.setAttribute('aria-pressed', String(b.dataset[field] === value));
}
// 为当前预览生成标题。
function titleText(asset) {
  return asset.title || stem(asset.filename);
}
// 按当前状态重新绘制界面。
function redraw() {
  const picker = $('asset-select');
  picker.replaceChildren(
    ...assets.map((a, i) => new Option(a.filename, String(i), false, a === selected)),
  );
  picker.hidden = assets.length <= 1 || Boolean(selected?.parentPackage);
  $('package-back').hidden = !selected?.parentPackage;
  $('package-back').title = selected?.parentPackage?.filename || '';
  $('asset-name').hidden = !picker.hidden;
  $('asset-name').textContent = selected?.filename || '素材预览';
  $('asset-name').title = picker.title = selected?.packagePath || selected?.filename || '';
  $('sample-badge').hidden = !selected?.sample;
  const glyphs = { model: 'cube', texture: 'texture', material: 'matcap', audio: 'wave', package: 'folder' };
  $('asset-icon').replaceChildren(icon(glyphs[selected?.kind] || 'layers'));
}
$('asset-select').onchange = () => select(assets[Number($('asset-select').value)]);
$('package-back').onclick = () => { if (selected?.parentPackage) select(selected.parentPackage); };
function audioTracks() { return assets.filter(asset => asset.kind === 'audio'); }
function stepAudio(delta) {
  const tracks = audioTracks();
  const next = tracks[tracks.indexOf(selected) + delta];
  if (next) select(next);
}
$('audio-previous').onclick = () => stepAudio(-1);
$('audio-next').onclick = () => stepAudio(1);
// 更新舞台上的提示内容。
function note(msg = '') {
  $('notes').hidden = !msg;
  $('notes').textContent = msg;
}
// 显示预览操作的反馈信息。
function feedback(msg = '', detail = '') {
  $('feedback').textContent = msg;
  $('stage-message').hidden = !msg;
  $('failure-detail').textContent = detail;
  $('failure-detail').hidden = !detail;
}
// 总数还没拿到时，让进度条先动起来。
function modelProgress(label = '', completed, total) {
  const box = $('model-loading'), bar = $('model-loading-progress');
  box.hidden = !label;
  $('model-loading-label').textContent = total ? label + ' ' + completed + ' / ' + total : label;
  box.title = $('model-loading-label').textContent;
  if (total) { bar.max = total; bar.value = completed; }
  else bar.removeAttribute('value');
}
// 切换当前预览所占用的舞台。
function surface(mode) {
  $('stage').dataset.surface = mode;
  settings.setSurface(mode);
  $('panes').hidden = mode !== '3d';
  $('picture').hidden = mode !== 'image';
  $('audio-pane').hidden = mode !== 'audio';
  $('audio-actions').hidden = mode !== 'audio';
  $('settings-toggle').hidden = mode === 'audio';
  $('package-pane').hidden = mode !== 'package';
  $('scene-toggle').hidden = mode !== '3d';
  $('image-settings').hidden = mode !== 'image';
  $('model-settings').hidden = mode !== '3d';
  if (mode !== '3d') {
    materialPanel.detach();
    controls.asset(null);
    getViewer()?.setAnimation(false);
  }
}
// 同步帮助中心与检查器中的动画播放按钮。
function updateAnimationControls() {
  const viewer = getViewer();
  const state = viewer?.getAnimationState();
  $('animation').hidden = !viewer?.listAnimations().length;
  const playing = state?.playing;
  $('animation').textContent = playing ? '暂停动画' : '播放动画';
  if (state) materialPanel.refreshAnimation(state);
}
// 点击当前动画时暂停或继续，点击其他动画时直接切换播放。
function toggleAnimation(index) {
  if ($('animation').hidden) return;
  const viewer = getViewer();
  if (!viewer) return;
  const current = viewer.getAnimationState();
  const next = index ?? current.index;
  viewer.setAnimation(current.index !== next || !current.playing, next);
  updateAnimationControls();
}
// 更新通道相关按钮的状态。
function channelButtons(maps, preview) {
  const items = Object.entries(maps).filter(([, f]) => f instanceof Blob);
  $('layers-section').hidden = !items.length;
  const list = [
    ['', '三维材质'],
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
// 展示当前预览结果。
async function display(a, token) {
  if (token !== epoch) return;
  if (a.kind === 'package') return packages.show(a, () => token === epoch);
  const { maps, preview, details } = a.kind === 'material'
    ? await prepareMaterial(a) : { maps: {}, preview: null, details: '' };
  if (token !== epoch) return;
  note(details);
  channelButtons(maps, preview);
  const hasMaps = Object.keys(maps).length > 0;
  $('shape-section').hidden = !hasMaps || Boolean(channel);
  pressed('[data-shape]', shape, 'shape');
  if (a.kind === 'audio') {
    await audio.open(a.file);
    if (token !== epoch) return;
    surface('audio');
    const tracks = audioTracks(), index = tracks.indexOf(a);
    $('audio-navigation').hidden = tracks.length < 2;
    $('audio-previous').disabled = index <= 0;
    $('audio-next').disabled = index >= tracks.length - 1;
    $('audio-index').textContent = (index + 1) + ' / ' + tracks.length;
    if (document.activeElement.closest('.file-actions')) $('audio-play').focus({ preventScroll: true });
  } else if (
    a.kind === 'texture' ||
    (channel && maps[channel]) ||
    (preview && (!hasMaps || channel === 'preview'))
  ) {
    const file = maps[channel] || preview || a.file;
    if (!await image.open(file, () => token === epoch) || token !== epoch) return;
    surface('image');
    image.reset();
    const picture = $('preview-image');
    $('asset-stats').textContent = picture.naturalWidth + ' × ' + picture.naturalHeight + ' px';
    if (preview && file === preview)
      note(a.inspection.source === 'embedded' ? '文件内嵌预览图' : '同目录预览图');
  } else if (hasMaps || a.kind === 'model') {
    surface('3d');
    const v = await loadViewer();
    if (token !== epoch) return;
    const result = hasMaps ? await v.showMaterial(maps, shape) : await v.showModel(a.file, a.companions);
    if (token !== epoch) {
      await result.finishMaterials?.(() => {});
      return;
    }
    controls.asset(v);
    settings.applyTo(v);
    materialPanel.attachModel(v, a);
    workspace.attach();
    // 在两侧面板就位后按实际视口宽度取景。
    v.resize();
    v.resetCamera();
    updateAnimationControls();
    // 在白模显示后继续绑定模型贴图。
    async function finishModel() {
      await materialPanel.attach(v, a);
      if (token !== epoch) return;
      const accessWarning = fnOSWarning(a.file);
      const modelWarnings = [...(result.warnings || []), accessWarning].filter(Boolean);
      const relatedTextures =
        /\.fbx$/i.test(a.filename) &&
        fnos.isSourceFile(a.file) &&
        modelWarnings.some((w) => /贴图|纹理|Textures/i.test(w));
      $('grant-textures').hidden = !relatedTextures;
      if (relatedTextures && !accessWarning)
        modelWarnings.push('外置贴图可放在原来的 Textures 文件夹，再选择并授权素材目录。');
      note([details, ...modelWarnings].filter(Boolean).join('\n'));
    }
    if (result.finishMaterials) {
      modelProgress('正在准备贴图…');
      void (async () => {
        // 连等两帧，让浏览器先画出白模，再开始绑贴图。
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
  if (token !== epoch) return;
  feedback();
  $('status').textContent = '预览就绪';
}
// 加载并显示当前选中的素材。
function renderSelected() {
  const token = ++epoch,
    a = selected;
  // 切得再快，也只认最新那次打开。旧的图片、贴图和包目录都别回头改界面。
  packages.clear(a);
  image.clear();
  audio.clear();
  modelProgress();
  getViewer()?.cancel();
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
// 更新选中项并启动对应预览。
function select(a) {
  fnos.cancel();
  $('nas-actions').hidden = true;
  $('grant-textures').hidden = true;
  $('welcome').hidden = true;
  selected = a;
  channel = '';
  document.title = titleText(a) + ' · QV素材预览';
  redraw();
  return renderSelected();
}
// 导入文件并建立新的素材目录。
function importFiles(collection, preferred = null) {
  if (!collection.length) return;
  const incoming = catalogFiles(collection, preferred);
  if (!incoming.selected) {
    $('status').textContent = '所选文件中没有支持的资产';
    return;
  }
  assets = incoming.assets;
  if ($('help-center').open) $('help-center').close();
  select(incoming.selected);
}
const files = $('files'),
  folder = $('folder');
$('open').onclick = () => files.click();
$('welcome-open').onclick = () => files.click();
$('welcome-nas').hidden = !isFnOS();
$('welcome-nas').onclick = () => $('open-nas').click();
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
      getViewer()?.setEnvironment(b.dataset.env);
      materialPanel.refreshLighting();
    }),
);
all('[data-shape]').forEach(
  (b) =>
    (b.onclick = () => {
      if (shape === b.dataset.shape) return;
      shape = b.dataset.shape;
      renderSelected();
    }),
);
$('animation').onclick = () => toggleAnimation();
const materialPanel = createMaterialPanel(controls, () => pressed('[data-env]', '', 'env'), toggleAnimation, updateAnimationControls);
const workspace = createWorkspace(controls, materialPanel);
$('open-lighting').onclick = () => {
  const help = $('help-center');
  help.addEventListener('close', workspace.openLighting, { once: true });
  help.close();
};
const settings = createViewSettings({
  getViewer, controls, resetImage: image.reset,
  // 反馈全屏操作失败。
  onFullscreenError() {
    $('status').textContent = '当前窗口不支持全屏';
    if ($('stage').dataset.surface === 'none') return;
    const message = '当前飞牛窗口不允许浏览器全屏，可使用窗口右上角的最大化。';
    feedback(message);
    setTimeout(() => { if ($('feedback').textContent === message) feedback(); }, 2800);
  },
});

const fnos = createFnOSLaunch({
  surface, feedback, note, modelProgress, importFiles,
  // 通过指定输入打开 Unity 资源包。
  openPackage(asset) {
    assets = [asset];
    return select(asset);
  },
});
const packages = createPackagePreview({
  surface, feedback, onOpen: select, onNasFailure: fnos.showReadFailure,
  // 重新打开当前选中的素材。
  onRetry() { if (selected?.kind === 'package') renderSelected(); },
});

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
  getViewer()?.resize();
  image.resize();
}).observe($('stage'));
redraw();
// 仅在独立预览页没有指定文件时使用项目自带的示例。飞牛文件入口依旧优先。
async function openSample() {
  const token = epoch;
  $('open-sample').disabled = true;
  try {
    const response = await fetch('./samples/reflex_66.glb');
    if (!response.ok) throw new Error();
    const file = new File([await response.blob()], 'reflex_66.glb');
    if (epoch !== token) return;
    assets = [{ kind: 'model', filename: file.name, file, companions: [file], sample: true }];
    select(assets[0]);
  } catch {
    if (epoch === token) {
      $('welcome').hidden = false;
      $('status').textContent = '示例无法打开，请选择本机文件';
    }
  } finally {
    $('open-sample').disabled = false;
  }
}
$('open-sample').onclick = openSample;
if (!fnos.start()) {
  surface('none');
  if (!isFnOS() && !location.search) void openSample();
  else {
    $('welcome').hidden = false;
    $('status').textContent = '等待打开素材';
  }
}
