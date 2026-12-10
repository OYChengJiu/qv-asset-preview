import assert from 'node:assert/strict';
import { test } from 'node:test';
import assimp from 'assimpjs';
import { restoreFbxTranslations } from '../public/engine/fbx-translations.mjs';

// 用带微小位移的父子网格重现贴面徽标被底板遮挡的问题。
const source = new TextEncoder().encode(`; FBX 7.4.0 project file
FBXHeaderExtension: {
 FBXHeaderVersion: 1003
 FBXVersion: 7400
}
Objects: {
 Geometry: 100, "Geometry::Mark", "Mesh" {
  Vertices: *9 { a: 0,0,0,0.02,0,0,0,0.02,0 }
  PolygonVertexIndex: *3 { a: 0,1,-3 }
 }
 Model: 101, "Model::Charm", "Null" {
  Version: 232
  Properties70: {
   P: "Lcl Translation", "Lcl Translation", "", "A",0.2,0,0
  }
 }
 Model: 102, "Model::Mark", "Mesh" {
  Version: 232
  Properties70: {
   P: "Lcl Translation", "Lcl Translation", "", "A",0,0,0.00155
  }
 }
}
Connections: {
 C: "OO",100,102
 C: "OO",102,101
 C: "OO",101,0
}
`);

// 分离 GLB 的描述与几何数据，以便分别验证变换和顶点。
function blocks(bytes) {
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true);
  return { doc: JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length))), binary: bytes.slice(28 + length) };
}

test('补回转换丢失的徽标局部位移，沿用父子关系和原始几何', async () => {
  const api = await assimp();
  const input = api.ConvertFile('charm.fbx', 'glb2', source, () => false, () => null);
  assert.ok(input.IsSuccess());
  const original = input.GetFile(0).GetContent();
  const before = blocks(original);
  const index = before.doc.nodes.findIndex(node => node.name === 'Mark');
  const parent = before.doc.nodes.findIndex(node => node.name === 'Charm');
  assert.ok(index >= 0 && parent >= 0);
  assert.equal(before.doc.nodes[index].translation, undefined);
  assert.equal(before.doc.nodes[index].matrix, undefined);

  const restored = blocks(await restoreFbxTranslations(original, source));
  assert.equal(restored.doc.nodes[index].translation[2], 0.00155);
  assert.deepEqual(restored.doc.nodes[parent], before.doc.nodes[parent]);
  assert.deepEqual(restored.doc.meshes, before.doc.meshes);
  assert.deepEqual(restored.binary, before.binary);
});
