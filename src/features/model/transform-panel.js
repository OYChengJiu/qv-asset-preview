import './transform-panel.css';
import { createSceneHierarchy } from './scene-hierarchy.js';

const properties = { position: '位置', rotation: '旋转', scale: '缩放' };
const axes = ['x', 'y', 'z'];

export function createTransformPanel(controls, onToggle) {
  const $ = id => document.getElementById(id);
  const toolbar = $('transform-tools'), buttons = [...toolbar.querySelectorAll('button')];
  const history = $('transform-history'), undo = $('transform-undo'), redo = $('transform-redo');
  const name = $('transform-object-name'), rootButton = $('transform-select-root');
  const hint = $('transform-hint');
  const component = $('transform-component'), fields = $('transform-fields');
  const inputs = [];
  const hierarchy = createSceneHierarchy();
  const [pointer, ...tools] = buttons;
  let viewer = null, unsubscribe, state = null, mode = null, enabled = false, toolsVisible = false;
  let editing = null;

  undo.onclick = () => viewer?.undoTransform();
  redo.onclick = () => viewer?.redoTransform();

  function refreshHistory() {
    const status = viewer?.getTransformHistory();
    undo.disabled = !status?.canUndo;
    redo.disabled = !status?.canRedo;
    history.hidden = toolbar.hidden || (!enabled && undo.disabled && redo.disabled);
  }

  function fieldValue(input) {
    const { transformProperty, axis } = input.dataset;
    const value = state?.[transformProperty][axes.indexOf(axis)];
    return Number.isFinite(value) ? String(Number(value.toPrecision(7))) : '';
  }

  function refresh(selection) {
    state = selection;
    refreshHistory();
    hierarchy.refresh();
    name.textContent = name.title = state ? state.name || '未命名对象' : '未选择物体';
    hint.hidden = Boolean(state);
    rootButton.hidden = !viewer || state?.isRoot === true;
    component.hidden = !state;
    for (const button of tools) button.disabled = !state;
    for (const input of inputs) {
      // 拖轴时跟着更新，正在键入的负号和小数点先留着。
      if (input !== editing) input.value = fieldValue(input);
    }
  }

  for (const [property, title] of Object.entries(properties)) {
    const row = document.createElement('div'), caption = document.createElement('span');
    row.className = 'transform-row';
    caption.textContent = title;
    row.append(caption);
    for (const axis of axes) {
      const label = document.createElement('label'), letter = document.createElement('span');
      const input = document.createElement('input');
      letter.textContent = axis.toUpperCase();
      input.type = 'number';
      input.step = 'any';
      input.dataset.transformProperty = property;
      input.dataset.axis = axis;
      input.setAttribute('aria-label', title + ' ' + letter.textContent + (property === 'rotation' ? '（度）' : ''));
      input.oninput = () => { editing = input; };
      input.onchange = () => {
        editing = null;
        if (state && Number.isFinite(input.valueAsNumber) && input.valueAsNumber !== Number(fieldValue(input)))
          viewer.setTransformValue(property, axis, input.valueAsNumber);
        input.value = fieldValue(input);
      };
      input.onblur = () => { editing = null; input.value = fieldValue(input); };
      input.onkeydown = event => {
        if (event.key !== 'Enter' && event.key !== 'Escape') return;
        event.preventDefault();
        if (event.key === 'Escape') input.value = fieldValue(input);
        input.blur();
      };
      label.append(letter, input);
      row.append(label);
      inputs.push(input);
    }
    fields.append(row);
  }

  function syncTools() {
    toolbar.hidden = !viewer || !toolsVisible;
    refreshHistory();
    pointer.title = enabled ? '关闭选择模式，返回场景通道' : '开启选择模式，显示场景层级';
    pointer.setAttribute('aria-pressed', String(enabled));
    hint.textContent = enabled
      ? '在层级树中选择物体，或点击模型。第一次点选父级，再点同一物体选中它。'
      : '点击视口左上角的箭头开启选择模式，或直接选中整模。';
    for (const button of tools) {
      button.hidden = !enabled;
      button.setAttribute('aria-pressed', String(button.dataset.transformMode === mode));
    }
    viewer?.setSelectionEnabled(enabled);
    viewer?.setTransformMode(toolbar.hidden || !enabled ? null : mode);
    hierarchy.setEnabled(enabled && !toolbar.hidden);
  }
  function toggleSelection() {
    enabled = !enabled;
    mode = null;
    syncTools();
    onToggle(enabled);
  }
  pointer.onclick = toggleSelection;
  for (const button of tools) button.onclick = () => {
    mode = mode === button.dataset.transformMode ? null : button.dataset.transformMode;
    syncTools();
  };
  controls.onTransformVisibilityChange(visible => {
    toolsVisible = visible;
    syncTools();
  });
  rootButton.onclick = () => {
    if (!enabled) toggleSelection();
    viewer?.selectTransformRoot();
  };

  function attach(next) {
    unsubscribe?.();
    viewer?.setSelectionEnabled(false);
    viewer = next;
    enabled = false;
    mode = null;
    hierarchy.setEnabled(false);
    hierarchy.attach(next);
    editing = null;
    unsubscribe = viewer?.onTransformChange(refresh);
    refresh(viewer?.getTransformState() ?? null);
    syncTools();
  }
  return { attach };
}
