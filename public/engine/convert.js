// 每个素材单独使用一个短生命周期工作线程，转换结束后便可回收导入器的 WASM 堆。
self.onmessage = async ({ data }) => {
  try {
    importScripts(data.script);
    const api = await self.assimpjs({ locateFile: () => data.wasm });
    const companions = new Map();
    const warnings = new Set();
    for (const file of data.sidecars) {
      const key = file.name.toLowerCase();
      // 转换器只按文件名找材质库，重名时留空，免得套错材质。
      companions.set(key, companions.has(key) ? null : new Uint8Array(await file.arrayBuffer()));
    }
    const locate = name => companions.get(name.replaceAll("\\", "/").split("/").pop().toLowerCase());
    let source = new Uint8Array(await data.primary.arrayBuffer());
    const { fbxNormals, objNormals } = await import("./import-normals.mjs");
    let shapeTree, centimetersPerUnit;
    try {
      if (/\.fbx$/i.test(data.primary.name)) source = await fbxNormals(source, warnings,
        tree => { shapeTree = tree; }, unit => { centimetersPerUnit = unit; });
      else if (/\.obj$/i.test(data.primary.name)) source = objNormals(source);
    } catch {
      warnings.add("未能完整解析此模型的法线或平滑组，已使用转换器的原始几何。");
    }
    const result = api.ConvertFile(data.primary.name, "glb2", source, name => {
      const found = locate(name);
      if (!found && /\.mtl$/i.test(name)) warnings.add("缺少材质库 " + name + "，已使用默认材质。");
      return Boolean(found);
    }, name => locate(name));
    if (!result.IsSuccess() || result.FileCount() === 0) {
      throw new Error("模型转换失败，请确认文件完整，并尝试重新导出为 GLB。");
    }
    let out = result.GetFile(0).GetContent();
    if (/\.fbx$/i.test(data.primary.name)) {
      try {
        const { restoreFbxTranslations } = await import("./fbx-translations.mjs");
        out = restoreFbxTranslations(out, source, shapeTree);
      } catch {
        warnings.add("未能核对 FBX 的微小节点位移，已使用转换器的变换数据。");
      }
      const length = new DataView(out.buffer, out.byteOffset, out.byteLength).getUint32(12, true);
      const doc = JSON.parse(new TextDecoder().decode(out.subarray(20, 20 + length)));
      if (doc.skins?.length) {
        try {
          const bindingSource = api.ConvertFile(data.primary.name, "assjson", source, () => false, () => null);
          if (!bindingSource.IsSuccess() || !bindingSource.FileCount()) throw new Error();
          const original = JSON.parse(new TextDecoder().decode(bindingSource.GetFile(0).GetContent()));
          const { restoreSkinBindings } = await import("./skin-bindings.mjs");
          out = restoreSkinBindings(out, original, warnings);
        } catch {
          warnings.add("无法恢复 FBX 的逐网格骨骼绑定，已使用转换器的绑定。");
        }
      }
      if (shapeTree) {
        try {
          const { restoreFbxShapes } = await import("./fbx-shapes.mjs");
          out = await restoreFbxShapes(out, shapeTree, warnings);
        } catch {
          warnings.add("未能恢复 FBX 形态键，已使用转换器原始数据。");
        }
      }
    }
    self.postMessage({ glb: out.buffer, warnings: Array.from(warnings), centimetersPerUnit }, [out.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message || "转换器无法读取此模型。" });
  }
};
