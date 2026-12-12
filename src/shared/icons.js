const paths = {
  nas: 'M3 4h18v7H3zM3 13h18v7H3zM6 7.5h1m-1 9h1M11 7.5h7m-7 9h7',
  play: 'M6 4l13 8-13 8z',
  pause: 'M6 4h4v16H6zM14 4h4v16h-4z',
  rewind: 'M5 9H1.8V5.5M2 9a10 10 0 1 1 .7 8M10 8.5Q11 8 12 8c3 0 3 4 0 4h-.6 1c3 0 3 4-.4 4q-1 0-2-.6',
  fastForward: 'M19 9h3.2V5.5M22 9a10 10 0 1 0-.7 8M10 8.5Q11 8 12 8c3 0 3 4 0 4h-.6 1c3 0 3 4-.4 4q-1 0-2-.6',
  volume: 'M3 9h4l5-5v16l-5-5H3zM16 8a5.5 5.5 0 0 1 0 8m2.5-11a9 9 0 0 1 0 14',
  muted: 'M3 9h4l5-5v16l-5-5H3zM16 9l6 6m0-6-6 6',
  repeat: 'M3 11V9a4 4 0 0 1 4-4h12m-3-3 3 3-3 3m5 5v2a4 4 0 0 1-4 4H5m3-3-3 3 3 3',
  fileOpen: 'M13 21H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h9l5 5v3M13 3v6h6M12 15h9m-3-3 3 3-3 3',
  panelLeft: 'M3 4h18v16H3zM9 4v16',
  panelRight: 'M3 4h18v16H3zM15 4v16',
  grid: 'M6 4h12l4 16H2zM10 4 9 20m5-16 1 16M5 8h14m-15.5 5H20',
  uv: 'M4 4h16v16H4zM4 4l8 5 8-5M4 20l8-5 8 5m-8-5V9',
  pointer: 'm5 3 15 10-7.2 1.1L9 21z',
  layers: 'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  sliders: 'M3 6h4m4 0h10M3 12h11m4 0h3M3 18h6m4 0h8M7 4h4v4H7zM14 10h4v4h-4zM9 16h4v4H9z',
  home: 'M2 11 12 3l10 8M5 9v12h5v-7h4v7h5V9',
  frame: 'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5m5-3a4 4 0 1 0 8 0 4 4 0 1 0-8 0',
  wave: 'M2 10v4m4-8v12m4-15v18m4-14v10m4-12v14m4-9v4',
  check: 'm5 12 5 5 9-10',
  move: 'M12 2v20M2 12h20M8.8 5.2 12 2l3.2 3.2M8.8 18.8 12 22l3.2-3.2M5.2 8.8 2 12l3.2 3.2m13.6-6.4L22 12l-3.2 3.2',
  rotate: 'M19.5 8a8.2 8.2 0 1 0 .4 7.4M20 3.5v5.2h-5.2M12 10v4m-2-2h4',
  undo: 'M9 5 4 10l5 5M4 10h10a6 6 0 0 1 6 6v3',
  redo: 'M15 5l5 5-5 5M20 10H10a6 6 0 0 0-6 6v3',
  scale: 'M3 14h7v7H3zM15 3h6v6h-6zM10 14l5-5M3 10V3h8m10 10v8h-7',
  focus: 'M4 11a8 8 0 1 1 6.5 8.9M7 11a5 5 0 1 1 4 5m-7 4 5-5m-5 0v5h5',
  camera: 'M2 5h13v14H2zM15 10l6-4v12l-6-4z',
  mouse: 'M12 2a7 7 0 0 1 7 7v6a7 7 0 1 1-14 0V9a7 7 0 0 1 7-7Zm0 4v4',
  chevron: 'm9 4 8 8-8 8',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM9.4 9a2.7 2.7 0 1 1 4.4 2.3c-1.5 1-1.8 1.7-1.8 2.9m0 2.8h.01',
  orbit: 'M15 17c3.8-.6 6-2.3 6-4.6 0-3-4.1-5.4-9-5.4s-9 2.4-9 5.4c0 2.7 3.6 4.7 7.8 5m-3.5-3.3 3.7 3.3-4.2 3',
  crosshair: 'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0ZM12 1v5m0 12v5M1 12h5m12 0h5',
  cube: 'm12 2.8 8.4 4.7v9L12 21.2l-8.4-4.7v-9zM3.6 7.5l8.4 4.8 8.4-4.8M12 12.3v8.9',
  final:
    'm11 3 8 4.5v4m-8 9-8-4.5v-9L11 3Zm-8 4.5 8 4.5 8-4.5M11 12v8.5m7-7.8 1.1 2.8 2.8 1.1-2.8 1.1-1.1 2.8-1.1-2.8-2.8-1.1 2.8-1.1z',
  inspect:
    'm10.5 3 7.6 4.2v4M10.5 21 3 16.5V7.2L10.5 3ZM3 7.2l7.5 4.4 7.6-4.4m-7.6 4.4V21m9.1-4.9a3.6 3.6 0 1 1-7.2 0 3.6 3.6 0 0 1 7.2 0Zm-.9 2.5 3 3',
  split: 'M12 2v20M9 5H3v14h6m6-14h6v14h-6M7 10l-2 2 2 2m10-4 2 2-2 2',
  texture: 'M3 4h18v16H3zM4 16l5-5 4 4 3-5 5 7m-6-9h.1',
  base: 'M20 12a8 8 0 0 1-4 7m-4 1a8 8 0 0 1-7-4m-1-4a8 8 0 0 1 4-7m4-1a8 8 0 0 1 7 4m-3 4a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  metal: 'M4 4h16v16H4zM5 9l4-4m-2 8 6-6m-2 10 7-7m-4 9 5-5M7 7h.1m9 0h.1m-7 10h.1',
  rough: 'm2 7 4-2 4 2 4-2 4 2 4-2M2 12l4-2 4 2 4-2 4 2 4-2M2 17l4-2 4 2 4-2 4 2 4-2',
  normal: 'M12 16V3m-3 3 3-3 3 3M3 19l5-4 4 1 4-1 5 4H3Z',
  ao: 'm2 18 3-12h2l3 12M3.5 13h5m12-4v6a3 3 0 0 1-6 0V9a3 3 0 0 1 6 0Z',
  mask: 'M3.5 4.5h17v15h-17zM6 16.5l12-9m-2.5-1h3v3M6 13.5v3h3',
  matcap:
    'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-16 5c5 1 11-4 12-12m-10 14c4 0 11-6 12-12m-8 13c5-2 8-5 9-9',
  checker: 'M4 4h16v16H4zM4 12h16m-8-8v16M5 5h6v6H5zm8 8h6v6h-6z',
  wire: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-18 0h18m-9-9c-6 6-6 12 0 18 6-6 6-12 0-18Z',
  shapes: 'M3 3h5v5H3zm8 3h6v6h-6zM6 13h6v6H6zm9 3h6v5h-6z',
  gear: 'm10 3 .6-1h2.8l.6 2 2 .9 2-.6 1.5 2.4-1 1.8.3 2.2 1.8 1.4-1 2.8-2.1.3-1.3 1.7.2 2.2-2.6 1.2-1.6-1.4h-2.1l-1.7 1.3-2.4-1.4.1-2.2-1.3-1.5-2.2-.4-.8-2.7L5 11l.3-2-1-1.8 1.6-2.4 2 .6 1.7-.9zM15.5 11.8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z',
  expand: 'M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v6m0-9 .01.01',
  close: 'm6 6 12 12M6 18 18 6',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5',
  folder: 'M3 7V5h6l2 2h10v12H3z',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
};
// 按名称生成预览界面使用的图标。
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  }))
    svg.setAttribute(key, value);
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}
