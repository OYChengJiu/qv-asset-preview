const $ = id => document.getElementById(id);

// 创建材质底色和透明属性的编辑控件。
export function createSurfaceControls({ changeColor, changeAlpha, changeSurface }) {
  const type = $('maps-surface-type'), blend = $('maps-blending-mode'), clip = $('maps-alpha-clipping');
  const cutoff = $('maps-alpha-cutoff'), cutoffRange = $('maps-alpha-cutoff-range');
  const alphaHint = $('maps-alpha-hint');
  const colorField = document.createElement('div');
  colorField.className = 'map-color';
  const caption = document.createElement('label');
  caption.textContent = '颜色';
  const values = document.createElement('div');
  const color = document.createElement('input');
  color.type = 'color';
  color.id = 'map-base-color';
  color.setAttribute('aria-label', '底色颜色');
  caption.htmlFor = color.id;

  const fields = document.createElement('div');
  fields.className = 'map-rgba';
  const [red, green, blue, alpha] = ['red', 'green', 'blue', 'alpha'].map((name, index) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    label.textContent = 'RGBA'[index];
    input.type = 'number';
    input.id = 'map-base-' + name;
    input.min = '0';
    input.max = index === 3 ? '1' : '255';
    input.step = index === 3 ? 'any' : '1';
    input.inputMode = index === 3 ? 'decimal' : 'numeric';
    label.append(input);
    fields.append(label);
    return input;
  });
  const rgb = [red, green, blue];
  values.append(color, fields);
  colorField.append(caption, values);
  let currentColor = '#ffffff', currentAlpha = 1, currentSurface, disabled = true;

  // 更新颜色控件的底色及透明度提示。
  function displayColor() {
    color.style.setProperty('--base-alpha', currentAlpha);
    color.title = currentColor.toUpperCase() + ' · A ' + currentAlpha;
  }
  // 将底色同步到三个颜色数值框。
  function syncRgb() {
    for (const [index, input] of rgb.entries())
      input.value = String(parseInt(currentColor.slice(1 + index * 2, 3 + index * 2), 16));
  }
  // 把有效的颜色输入应用到材质。
  function applyRgb(hex) {
    if (disabled || currentColor === hex) return;
    changeColor(hex);
    currentColor = hex;
    color.value = hex;
    displayColor();
  }
  color.oninput = color.onchange = () => {
    applyRgb(color.value);
    syncRgb();
  };
  for (const input of rgb) {
    input.oninput = () => {
      if (!rgb.every(field => field.value && field.validity.valid)) return;
      applyRgb('#' + rgb.map(field => field.valueAsNumber.toString(16).padStart(2, '0')).join(''));
    };
    input.onblur = syncRgb;
  }
  alpha.oninput = () => {
    const value = alpha.valueAsNumber;
    if (disabled || !Number.isFinite(value) || !alpha.validity.valid || value === currentAlpha) return;
    changeAlpha(value);
    currentAlpha = value;
    displayColor();
    displayAlphaHint();
  };
  alpha.onblur = () => { alpha.value = String(currentAlpha); };

  // 根据裁切阈值更新透明提示。
  function displayAlphaHint() {
    const clipping = currentSurface?.alphaClipping ?? false;
    const completelyClipped = clipping && currentAlpha < currentSurface.alphaCutoff;
    const message = !clipping ? '' : completelyClipped
      ? '底色 A 低于裁切阈值，整个材质会被裁掉。要连续调透明度，关闭 Alpha Clipping。'
      : '底色 A × 贴图 Alpha 低于 Threshold 的像素会被裁掉。';
    alphaHint.hidden = !clipping;
    alphaHint.classList.toggle('maps-alpha-warning', completelyClipped);
    if (alphaHint.textContent !== message) alphaHint.textContent = message;
  }

  // 同步表面属性相关的控件及可用状态。
  function displaySurface() {
    type.value = currentSurface.surfaceType;
    blend.value = currentSurface.blendingMode;
    clip.checked = currentSurface.alphaClipping;
    cutoff.value = cutoffRange.value = String(currentSurface.alphaCutoff);
    type.disabled = clip.disabled = disabled;
    const transparent = currentSurface.surfaceType === 'transparent';
    $('maps-blend-field').hidden = !transparent;
    blend.disabled = disabled || !transparent;
    $('maps-threshold-field').hidden = !clip.checked;
    cutoff.disabled = cutoffRange.disabled = disabled || !clip.checked;
    displayAlphaHint();
  }
  // 提交表面设置并同步界面。
  function applySurface(patch, editingCutoff = false) {
    if (disabled) return;
    const next = changeSurface(patch);
    if (!next) return;
    currentSurface = next;
    // 直接敲阈值时，先只同步滑条，别在输入到一半时把光标顶走。
    if (editingCutoff) {
      cutoffRange.value = String(currentSurface.alphaCutoff);
      displayAlphaHint();
    } else displaySurface();
  }
  type.onchange = () => applySurface({ surfaceType: type.value });
  blend.onchange = () => applySurface({ blendingMode: blend.value });
  clip.onchange = () => applySurface({ alphaClipping: clip.checked });
  cutoffRange.oninput = () => applySurface({ alphaCutoff: cutoffRange.valueAsNumber });
  cutoff.oninput = () => {
    if (Number.isFinite(cutoff.valueAsNumber) && cutoff.validity.valid)
      applySurface({ alphaCutoff: cutoff.valueAsNumber }, true);
  };
  cutoff.onblur = () => { if (currentSurface) cutoff.value = String(currentSurface.alphaCutoff); };

  return {
    colorField,
    // 接收当前材质状态并刷新全部控件。
    refresh(hex, opacity, surface, locked) {
      currentColor = hex.toLowerCase();
      currentAlpha = opacity;
      currentSurface = surface;
      disabled = locked;
      color.value = currentColor;
      alpha.value = String(currentAlpha);
      for (const input of [color, ...rgb, alpha]) input.disabled = disabled;
      syncRgb();
      displayColor();
      displaySurface();
    },
  };
}
