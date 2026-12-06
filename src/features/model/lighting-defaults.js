export const environmentNames = Object.freeze({
  none: '无', studio: '影棚', window: '室内窗光', sunny: '晴天', overcast: '阴天', sunset: '黄昏',
});

// 颜色和角度取自原有影棚灯，面板复位和渲染器共用这份初始值。
export const defaultLighting = Object.freeze({
  environment: 'studio',
  toneMapping: 'aces',
  exposure: 1,
  ambientIntensity: .48,
  ambientColor: '#e9f3ff',
  directIntensity: 1.65,
  directColor: '#fffaf3',
  horizontal: 46,
  vertical: 51,
});
