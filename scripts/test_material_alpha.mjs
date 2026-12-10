import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder.js';
import { Scene } from '@babylonjs/core/scene.js';
import { createMaterialEditor } from '../src/features/material/material-editor.js';
import { InspectionChannels } from '../src/features/model/inspection-channels.js';

for (const [type, mode, hasMap] of [
  ['OPAQUE', PBRMaterial.PBRMATERIAL_OPAQUE, false],
  ['BLEND', PBRMaterial.PBRMATERIAL_ALPHABLEND, true],
  ['MASK', PBRMaterial.PBRMATERIAL_ALPHATEST, true],
]) {
  test(type + ' → Transparent keeps low alpha independent of the clipping switch', async t => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const editor = createMaterialEditor(() => {});
    t.after(() => {
      editor.clear();
      scene.dispose();
      engine.dispose();
    });
    new FreeCamera('camera', new Vector3(0, 0, -5), scene);
    const mesh = CreatePlane('plane', { size: 2 }, scene);
    const mat = new PBRMaterial(type, scene);
    mesh.material = mat;
    mat.transparencyMode = mode;
    mat.alphaCutOff = .5;
    if (hasMap) {
      const rgba = new Uint8Array([255, 210, 100, 191]);
      mat.albedoTexture = RawTexture.CreateRGBATexture(rgba, 1, 1, scene, false);
      // NullEngine 只检查 PBR 着色器的编译选项，不等待显卡上传像素。
      mat.albedoTexture.isBlocking = false;
      mat.albedoTexture.hasAlpha = true;
      mat.useAlphaFromAlbedoTexture = true;
    }
    const record = editor.register(mat, false);
    const state = { chosen: 0, hover: null, meshIds: new Map([[mesh, 0]]) };
    record.plugin = new InspectionChannels(mat, state, record);
    const id = mat.uniqueId;

    // 检查材质透明处理生成的着色器代码。
    async function checkShader(alpha, clipping) {
      editor.setBaseAlpha(id, alpha);
      await mat.forceCompilationAsync(mesh);
      scene.render();
      const defines = mesh.subMeshes[0].effect.defines;
      assert.equal(editor.surface(id).alphaClipping, clipping);
      assert.equal(mat.alpha, alpha);
      assert.equal(mat.needAlphaTestingForMesh(mesh), clipping);
      // 关掉裁切后仍可能保留 ALPHATESTVALUE。只有 ALPHATEST 宏本身才会丢弃像素。
      assert.equal(/^#define ALPHATEST$/m.test(defines), clipping);
      assert.match(defines, /^#define ALPHABLEND$/m);
      assert.equal(/^#define ALPHAFROMALBEDO$/m.test(defines), hasMap);
    }

    editor.setSurface(id, { surfaceType: 'transparent' });
    await checkShader(.49, type === 'MASK');
    editor.setSurface(id, { alphaClipping: true });
    await checkShader(.5, true);
    editor.setSurface(id, { alphaClipping: false });
    await checkShader(.25, false);
    mat.forceAlphaTest = true;
    await checkShader(.05, false);
    assert.equal(editor.surface(id).alphaCutoff, .5);
  });
}
