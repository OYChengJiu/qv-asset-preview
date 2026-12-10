// 在需要时创建三维查看器并连接预览舞台。
export function createModelPreview(canvas) {
  let viewer;

  // 第一次看模型或材质球时再启动 WebGL。只看图片或资源包时，用不到三维引擎。
  async function load() {
    if (!viewer) {
      try {
        const { createViewer } = await import('./renderer.js');
        viewer ??= createViewer(canvas);
      } catch (error) {
        throw new Error(
          '浏览器无法初始化三维视图。请检查浏览器的 WebGL 与图形加速设置。二维贴图和内嵌预览仍可查看。\n' +
            error.message,
        );
      }
    }
    // 切回三维视图时，画布可能已经随窗口或侧栏改变了大小。
    viewer.resize();
    return viewer;
  }

  return { getViewer: () => viewer, load };
}
