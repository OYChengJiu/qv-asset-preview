import './morph-panel.css';

// 创建形态键检查面板。
export function createMorphPanel(panel) {
  // 根据模型当前的形态键生成分组和滑条。
  function attach(viewer) {
    const groups = viewer.listMorphGroups();
    if (!groups.length) {
      const empty = document.createElement('p');
      empty.className = 'inspector-empty';
      empty.textContent = '当前场景没有可调节的形态键。';
      panel.replaceChildren(empty);
      return;
    }

    panel.replaceChildren(...groups.map(group => {
      const details = document.createElement('details');
      details.className = 'morph-group';
      details.open = true;
      const heading = document.createElement('summary');
      heading.className = 'morph-group-name';
      heading.textContent = heading.title = group.name;
      details.append(heading);
      for (const target of group.targets) {
        const row = document.createElement('label');
        row.className = 'morph-target';
        const name = document.createElement('span');
        name.className = 'morph-target-name';
        name.textContent = name.title = target.name;
        const field = document.createElement('span');
        field.className = 'morph-field';
        const slider = document.createElement('input');
        slider.type = 'range';
        slider.min = '0';
        slider.max = '1';
        slider.step = '0.01';
        slider.setAttribute('aria-label', group.name + ' · ' + target.name);
        slider.value = String(target.value);
        const value = document.createElement('span');
        value.className = 'morph-value';
        value.setAttribute('aria-hidden', 'true');
        value.textContent = slider.valueAsNumber.toFixed(2);
        slider.oninput = () => {
          viewer.setMorphWeight(group.id, target.id, slider.valueAsNumber);
          value.textContent = slider.valueAsNumber.toFixed(2);
        };
        field.append(slider, value);
        row.append(name, field);
        details.append(row);
      }
      return details;
    }));
  }
  return { attach, clear: () => panel.replaceChildren() };
}
