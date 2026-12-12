import { PositionGizmo } from '@babylonjs/core/Gizmos/positionGizmo.js';
import { RotationGizmo } from '@babylonjs/core/Gizmos/rotationGizmo.js';
import { ScaleGizmo } from '@babylonjs/core/Gizmos/scaleGizmo.js';
import { Quaternion } from '@babylonjs/core/Maths/math.vector.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { UtilityLayerRenderer } from '@babylonjs/core/Rendering/utilityLayerRenderer.js';
import { createTransformSnap } from './transform-snap.js';
import { createTransformHistory } from './transform-history.js';
import { createTransformHierarchy, selectionParts } from './transform-hierarchy.js';

const handles = { move: PositionGizmo, rotate: RotationGizmo, scale: ScaleGizmo };
const degrees = 180 / Math.PI;

export function createTransformGizmo(scene, onBoundsChanged) {
  let root, selected, mode, layer, active;
  let rotationHandle, followRotation;
  const parentRotation = Quaternion.Identity(), localRotation = Quaternion.Identity();
  const gizmos = new Map();
  const snap = createTransformSnap(scene.getEngine().getHostWindow());
  const history = createTransformHistory();
  let hierarchy, selection;
  const listeners = new Set();

  function getTransformState() {
    if (!selected) return null;
    const rotation = selected.rotationQuaternion?.toEulerAngles() ?? selected.rotation;
    return {
      id: selection.id, name: selection.node.name, isRoot: selected === root,
      position: selected.position.asArray(), rotation: rotation.scale(degrees).asArray(), scale: selected.scaling.asArray(),
    };
  }

  function notify() {
    const state = getTransformState();
    for (const listener of listeners) listener(state);
  }

  function changed() {
    selected?.computeWorldMatrix(true);
    onBoundsChanged?.();
    notify();
  }

  function replay(redo) {
    if (active?.isDragging) active.releaseDrag();
    const node = history.step(redo);
    if (!node) return false;
    if (node !== selected) node.computeWorldMatrix(true);
    syncHandle();
    changed();
    return true;
  }

  function readRotation(node, to) {
    if (node.rotationQuaternion) to.copyFrom(node.rotationQuaternion);
    else Quaternion.FromEulerVectorToRef(node.rotation, to);
  }

  function followNode() {
    if (mode !== 'rotate' || !selected || !rotationHandle) return;
    rotationHandle.position.copyFrom(selected.getAbsolutePosition());
    parentRotation.set(0, 0, 0, 1);
    for (let parent = selected.parent; parent; parent = parent.parent) {
      readRotation(parent, localRotation);
      localRotation.multiplyToRef(parentRotation, parentRotation);
    }
    readRotation(selected, localRotation);
    parentRotation.multiplyToRef(localRotation, rotationHandle.rotationQuaternion);
    rotationHandle.computeWorldMatrix(true);
  }

  function applyRotation() {
    // 环只传回朝向，不拆解模型矩阵，拉长过的轴和镜像的符号都能保住。
    parentRotation.conjugateToRef(localRotation);
    localRotation.multiplyInPlace(rotationHandle.rotationQuaternion).normalize();
    if (selected.rotationQuaternion) selected.rotationQuaternion.copyFrom(localRotation);
    else localRotation.toEulerAnglesToRef(selected.rotation);
    changed();
  }

  function syncHandle() {
    const visible = Boolean(selected && mode && selected.computeWorldMatrix(true).determinant() !== 0);
    if (visible && !gizmos.has(mode)) {
      layer ??= new UtilityLayerRenderer(scene);
      const handle = new handles[mode](layer);
      handle.scaleRatio = .8;
      snap.bind(mode, handle);
      let dragged = false;
      handle.onDragStartObservable.add(() => {
        dragged = false;
        history.begin(selected);
      });
      handle.onDragObservable.add(() => { dragged = true; });
      handle.onDragEndObservable.add(() => {
        // 仅按住变换轴时，动画关键帧仍可能改变节点。
        if (history.commit(dragged)) notify();
      });
      if (mode === 'rotate') {
        // Babylon 的本地旋转环要求三轴等比，单独给环一个始终等比的节点。
        rotationHandle = new TransformNode('旋转环', layer.utilityLayerScene);
        rotationHandle.rotationQuaternion = Quaternion.Identity();
        followRotation = scene.onBeforeRenderObservable.add(followNode);
        handle.onDragObservable.add(applyRotation);
      } else handle.onDragObservable.add(changed);
      gizmos.set(mode, handle);
    }
    const next = visible ? gizmos.get(mode) : null;
    const target = mode === 'rotate' ? rotationHandle : selected;
    if (active && (active !== next || active.attachedNode !== target)) {
      active.releaseDrag();
      active.attachedNode = null;
    }
    active = next;
    if (active && active.attachedNode !== target) active.attachedNode = target;
    if (visible) followNode();
    if (layer) layer.pickingEnabled = layer.shouldRender = visible;
  }

  function select(item) {
    const node = item?.target ?? null;
    if (selected !== node && active?.isDragging) active.releaseDrag();
    selection = item;
    selected = node;
    syncHandle();
    notify();
  }

  function clear() {
    history.clear();
    hierarchy = null;
    select(null);
    if (!root) return;
    for (const child of root.getChildren()) child.parent = null;
    root.dispose();
    root = null;
  }

  return {
    get root() { return root; },
    get selected() { return selected; },
    get selectionParts() { return selectionParts(selection); },
    get selectedMeshes() {
      const { own, descendants } = selectionParts(selection);
      return own.concat(descendants);
    },
    attach(asset, name, centimetersPerUnit, skinnedNodes) {
      clear();
      snap.setModel(name, centimetersPerUnit);
      // 整模单独挂一层，移动时骨架和各个根节点一起走，原文件的局部变换留给动画。
      root = new TransformNode(name, scene);
      const nodes = new Set([...asset.meshes, ...asset.transformNodes]);
      for (const node of nodes) if (!node.parent) node.parent = root;
      hierarchy = createTransformHierarchy(root, nodes, skinnedNodes);
    },
    getTransformHierarchy() { return hierarchy?.list() ?? []; },
    selectMesh(mesh) { select(hierarchy?.pick(mesh)); },
    selectTransformNode(id) { select(hierarchy?.direct(id)); },
    selectTransformRoot() { select(hierarchy?.direct(root.uniqueId)); },
    setTransformMode(value) {
      mode = Object.hasOwn(handles, value) ? value : null;
      syncHandle();
    },
    setTransformValue(property, axis, value) {
      if (!selected || !['x', 'y', 'z'].includes(axis) || !Number.isFinite(value)) return;
      if (!['position', 'rotation', 'scale'].includes(property) || active?.isDragging) return;
      history.begin(selected);
      if (property === 'rotation') {
        const rotation = selected.rotationQuaternion?.toEulerAngles() ?? selected.rotation;
        rotation[axis] = value / degrees;
        if (selected.rotationQuaternion) Quaternion.FromEulerVectorToRef(rotation, selected.rotationQuaternion);
      } else if (property === 'position') selected.position[axis] = value;
      else selected.scaling[axis] = value;
      history.commit();
      syncHandle();
      changed();
    },
    undoTransform: () => replay(false),
    redoTransform: () => replay(true),
    getTransformHistory: history.state,
    getTransformState,
    onTransformChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    isDragging() { return Boolean(active?.isDragging); },
    releaseDrag() { if (active?.isDragging) active.releaseDrag(); },
    hitsHandle(x, y) {
      return Boolean(active && (active.isDragging || layer.utilityLayerScene.pick(x, y)?.hit));
    },
    clear,
    dispose() {
      listeners.clear();
      clear();
      snap.dispose();
      if (followRotation) scene.onBeforeRenderObservable.remove(followRotation);
      rotationHandle?.dispose();
      for (const handle of gizmos.values()) handle.dispose();
      layer?.dispose();
    },
  };
}
