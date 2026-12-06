// A dedicated, short-lived worker releases the importer's WASM heap after each asset.
self.onmessage = async ({ data }) => {
  try {
    importScripts(data.script);
    const api = await self.assimpjs({ locateFile: () => data.wasm });
    const companions = new Map();
    const warnings = new Set();
    for (const file of data.sidecars) {
      const key = file.name.toLowerCase();
      companions.set(key, companions.has(key) ? null : new Uint8Array(await file.arrayBuffer()));
    }
    const locate = name => companions.get(name.replaceAll("\\", "/").split("/").pop().toLowerCase());
    let source = new Uint8Array(await data.primary.arrayBuffer());
    const { fbxNormals, objNormals } = await import("./import-normals_v08.mjs");
    let shapeTree;
    try {
      source = /\.fbx$/i.test(data.primary.name)
        ? await fbxNormals(source, warnings, tree => { shapeTree = tree; })
        : objNormals(source);
    } catch {
      warnings.add("未能完整解析此模型的法线或平滑组，已使用转换器的原始几何。");
    }
    const result = api.ConvertFile(data.primary.name, "glb2", source, name => {
      const found = locate(name);
      if (!found && /\.mtl$/i.test(name)) warnings.add("缺少材质库 " + name + "，已使用默认材质。");
      return Boolean(found);
    }, name => locate(name));
    if (!result.IsSuccess() || result.FileCount() === 0) {
      throw new Error("模型转换失败，请确认文件完整，并尝试重新导出 FBX 或 OBJ。");
    }
    let out = result.GetFile(0).GetContent();
    if (/\.fbx$/i.test(data.primary.name)) {
      const length = new DataView(out.buffer, out.byteOffset, out.byteLength).getUint32(12, true);
      const doc = JSON.parse(new TextDecoder().decode(out.subarray(20, 20 + length)));
      if (doc.skins?.length) {
        try {
          const bindingSource = api.ConvertFile(data.primary.name, "assjson", source, () => false, () => null);
          if (!bindingSource.IsSuccess() || !bindingSource.FileCount()) throw new Error();
          const original = JSON.parse(new TextDecoder().decode(bindingSource.GetFile(0).GetContent()));
          const { restoreSkinBindings } = await import("./skin-bindings_v19.mjs");
          out = restoreSkinBindings(out, original, warnings);
        } catch {
          warnings.add("无法恢复 FBX 的逐网格骨骼绑定，已使用转换器的绑定。");
        }
      }
      if (shapeTree) {
        try {
          const { restoreFbxShapes } = await import("./fbx-shapes_v28.mjs");
          out = await restoreFbxShapes(out, shapeTree, warnings);
        } catch {
          warnings.add("未能恢复 FBX 形态键，已使用转换器原始数据。");
        }
      }
    }
    self.postMessage({ glb: out.buffer, warnings: Array.from(warnings) }, [out.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message || "转换器无法读取此模型。" });
  }
};
