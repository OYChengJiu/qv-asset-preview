import './lighting-panel.css';
import { environmentNames } from './lighting-defaults.js';

const sliders = [
  ['exposure', '曝光', 5],
  ['ambientIntensity', '环境光', 10, 'ambientColor'],
  ['directIntensity', '直射光', 10, 'directColor'],
  ['horizontal', '水平角度', 360],
  ['vertical', '垂直角度', 360],
];
const id = key => 'lighting-' + key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());

// 生成一个灯光参数的滑条行。
function sliderRow([key, label, max, color]) {
  const angle = max === 360;
  const limits = `min="0" max="${max}" step="${angle ? 1 : 0.01}"`;
  return `<div class="map-strength">
    <div class="lighting-caption">
      <label for="${id(key)}-range">${label}</label>
      ${color ? `<input type="color" id="${id(color)}" aria-label="${label}颜色">` : ''}
    </div>
    <input type="range" id="${id(key)}-range" ${limits}>
    <div class="lighting-number">
      <input type="number" id="${id(key)}" ${limits} inputmode="${angle ? 'numeric' : 'decimal'}" aria-label="${label}数值${angle ? '（度）' : ''}">
      ${angle ? '<span aria-hidden="true">°</span>' : ''}
    </div>
  </div>`;
}

// 管理灯光面板的输入与状态同步。
export function createLightingPanel(panel, onChange) {
  panel.innerHTML = `<details open>
    <summary class="maps-section-title">灯光</summary>
    <fieldset disabled aria-label="灯光参数">
      <label class="maps-surface-field">环境
        <select id="lighting-environment" aria-describedby="lighting-environment-status"></select>
      </label>
      <p id="lighting-environment-status" class="maps-alpha-hint" role="status" hidden></p>
      <label class="maps-surface-field">色调映射
        <select id="lighting-tone-mapping">
          <option value="linear">Linear</option><option value="aces">ACES</option>
        </select>
      </label>
      ${sliders.map(sliderRow).join('')}
    </fieldset>
  </details>`;

  const fields = panel.querySelector('fieldset');
  const environment = panel.querySelector('#lighting-environment');
  const status = panel.querySelector('#lighting-environment-status');
  for (const [key, name] of Object.entries(environmentNames)) environment.add(new Option(name, key));
  panel.ownerDocument.addEventListener('prism:environment', ({ detail: { key, loading, failed } }) => {
    environment.value = key;
    environment.setAttribute('aria-busy', String(Boolean(loading)));
    status.textContent = failed ? environmentNames[failed] + '加载失败，已保留原环境。可重新选择以重试。'
      : loading ? '正在加载' + environmentNames[key] + '…' : '';
    status.hidden = !status.textContent;
  });
  const sync = [];
  for (const key of ['environment', 'toneMapping', 'ambientColor', 'directColor']) {
    const field = panel.querySelector('#' + id(key));
    field.oninput = () => onChange({ [key]: field.value });
    sync.push(settings => { field.value = settings[key]; });
  }

  for (const [key, , max] of sliders) {
    const number = panel.querySelector('#' + id(key));
    const range = panel.querySelector('#' + id(key) + '-range');
    let initial;
    // 将已确认的灯光参数显示在控件中。
    function display() {
      range.style.setProperty('--strength-fill', 100 * range.valueAsNumber / max + '%');
      if (max === 360) range.setAttribute('aria-valuetext', range.value + '°');
      // 渲染器可能同步回写整组设置，输入到一半的小数点要保留。
      if (document.activeElement !== number || number.valueAsNumber !== range.valueAsNumber)
        number.value = range.value;
    }
    range.oninput = () => {
      display();
      onChange({ [key]: range.valueAsNumber });
    };
    // 校验输入并提交灯光设置。
    function commit(value) {
      const previous = range.value;
      range.value = value; // 用滑杆的上下限和步长约束键入的值。
      if (range.value !== previous) range.oninput();
    }
    number.onfocus = () => { initial = range.value; };
    number.oninput = () => {
      if (number.value && number.validity.valid) commit(number.value);
    };
    number.onblur = () => {
      if (!fields.disabled && number.value) commit(number.value);
      number.value = range.value;
    };
    number.onkeydown = event => {
      if (event.key !== 'Escape' && event.key !== 'Enter') return;
      event.preventDefault();
      if (event.key === 'Escape') number.value = initial;
      number.blur();
    };
    sync.push(settings => {
      range.value = settings[key];
      display();
    });
  }
  return {
    // 用查看器回传的状态更新面板。
    refresh(settings) {
      fields.disabled = !settings;
      if (settings) for (const update of sync) update(settings);
    },
  };
}
