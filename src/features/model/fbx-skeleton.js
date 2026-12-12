const blankTexture = 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';

// 无网格的 FBX 仍可用显式骨骼节点和动画生成独立预览。
export async function readFbxSkeleton(file, signal) {
  const [{ FBXLoader }, { GLTFExporter }, { LoadingManager }] = await Promise.all([
    import('three/addons/loaders/FBXLoader.js'), import('three/addons/exporters/GLTFExporter.js'), import('three'),
  ]);
  const buffer = await file.arrayBuffer();
  signal.throwIfAborted();
  const manager = new LoadingManager();
  manager.setURLModifier(url => /^(data:|blob:)/.test(url) ? url : blankTexture);
  const root = new FBXLoader(manager).parse(buffer, '');
  let hasJoints = false;
  let hasMeshes = false;
  root.traverse(node => {
    hasJoints ||= node.isBone === true;
    hasMeshes ||= Boolean(node.isMesh && node.geometry?.attributes.position?.count);
    if (node.isLight || node.isCamera || node.isLine) node.visible = false;
  });
  if (!hasJoints || hasMeshes) return null;

  const marked = new Set();
  const exporter = new GLTFExporter().register(() => ({
    // 用导出的节点对象识别关节，避免同名骨骼被误配。
    writeNode(node, definition) { if (node.isBone) marked.add(definition); },
  }));
  const doc = await exporter.parseAsync(root, { animations: root.animations });
  signal.throwIfAborted();
  const joints = doc.nodes.flatMap((node, i) => marked.has(node) ? [i] : []);
  return { doc, joints, centimetersPerUnit: root.userData.unitScaleFactor };
}
