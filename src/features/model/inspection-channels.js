import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase.js';
import { featherRadius } from './inspection-feather.js';

export const modeNumber = {
  pbr: 0, raw: 1, baseColor: 2, metallic: 3, roughness: 4, normal: 5,
  ao: 6, matcap: 7, uv: 8, wireframe: 9, shapes: 10, normals: 11, comeMask: 12, clay: 7
};

const vertex = {
  CUSTOM_VERTEX_DEFINITIONS: `
    #ifndef UV1
    attribute vec2 uv;
    #endif
    varying vec2 prismBaseUV;
  `,
  CUSTOM_VERTEX_MAIN_END: 'prismBaseUV = uv;'
};

const fragment = {
  CUSTOM_FRAGMENT_DEFINITIONS: `
    varying vec2 prismBaseUV;
    uniform vec4 prismCompare;
    uniform vec3 prismMesh;
    uniform float prismMaterialFlash;
    uniform mat4 prismView;
    uniform vec4 prismStrength;
    uniform vec2 prismSurface;
    #ifdef PRISM_METAL_MAP
    uniform sampler2D prismMetalMap;
    #endif
    #ifdef PRISM_ROUGH_MAP
    uniform sampler2D prismRoughMap;
    #endif
    #ifdef PRISM_MASK
    uniform sampler2D prismMaskMap;
    uniform float prismMaskComponent;
    uniform vec4 prismMapRoute;
    float prismComponent(vec4 pixel, float component) {
      return component < .5 ? pixel.r : component < 1.5 ? pixel.g : component < 2.5 ? pixel.b : pixel.a;
    }
    #endif
    vec3 prismMatcap(vec3 worldNormal) {
      vec3 n = normalize(mat3(prismView) * worldNormal);
      n.z = abs(n.z);
      float softbox = max(dot(n, normalize(vec3(-.43, .53, .74))), 0.0);
      float kicker = max(dot(n, normalize(vec3(.9, .15, .32))), 0.0);
      float rim = pow(1.0 - clamp(n.z, 0.0, 1.0), 2.2);
      return vec3(.135, .145, .155) + vec3(.48, .47, .45) * softbox
        + vec3(.29, .32, .36) * pow(kicker, 6.0)
        + vec3(.30) * pow(softbox, 26.0) + .14 * rim;
    }
    vec3 prismChecker(vec2 uv) {
      vec2 cell = uv * 12.0;
      float parity = mod(floor(cell.x) + floor(cell.y), 2.0);
      vec3 checker = mix(vec3(.17, .19, .2), vec3(.83, .84, .80), parity);
      vec2 edge = min(fract(uv), 1.0 - fract(uv));
      return mix(vec3(.43, .72, .65), checker, smoothstep(.001, .006, min(edge.x, edge.y)));
    }
    vec3 prismMeshColor(float n) {
      vec3 p = fract(n * .618034 + vec3(.01, .6767, .3433));
      return mix(vec3(.28), vec3(.94), clamp(abs(p * 6.0 - 3.0) - 1.0, 0.0, 1.0));
    }
  `,
  CUSTOM_FRAGMENT_MAIN_BEGIN: `
    #ifdef BUMP
    vec3 prismBumpInfos = vBumpInfos;
    if (prismStrength.z >= 0.0) prismBumpInfos.y = prismStrength.z;
    // 即使多个材质共用贴图，通道强度也按材质分别设置。
    #define vBumpInfos prismBumpInfos
    #endif
  `,
  CUSTOM_FRAGMENT_BUMP_FRAGMENT: 'vec3 prismObjectNormalBase = normalW;',
  '!normalW=normalize\\(mat3\\(normalMatrix\\)\\*normalW\\);': `
    normalW=normalize(mat3(normalMatrix)*normalW);
    if (prismStrength.z > 1.0) {
      // 缩放切向分量，同时让法线保持在原来的半球内。
      vec3 parallel = prismObjectNormalBase * dot(prismObjectNormalBase, normalW);
      normalW = normalize(parallel + (normalW - parallel) * prismStrength.z);
    } else if (prismStrength.z >= 0.0) {
      normalW = normalize(mix(prismObjectNormalBase, normalW, prismStrength.z));
    }`,
  // Babylon 解码打包的 ORM 或 Unity 光滑度时，保留同一贴图中的另一通道。
  '!aoOut=ambientOcclusionBlock\\(': `
    #if defined(PRISM_MASK) && defined(AMBIENT)
    if (prismMapRoute.z >= 0.) ambientOcclusionColorMap = vec3(prismComponent(texture2D(prismMaskMap, prismBaseUV), prismMapRoute.z));
    #endif
    aoOut=ambientOcclusionBlock(`,
  CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS: `
    #ifdef REFLECTIVITY
    #define PRISM_METALLIC_UV vReflectivityUV
    #else
    #define PRISM_METALLIC_UV prismBaseUV
    #endif
    float prismMetalScale = prismStrength.x < 0.0 ? 1.0 : prismStrength.x;
    float prismRoughScale = prismStrength.y < 0.0 ? 1.0 : prismStrength.y;
    if (prismStrength.w > 0.5) metallicRoughness.g *= prismRoughScale;
    #ifdef PRISM_MASK
    vec4 prismPacked = texture2D(prismMaskMap, prismBaseUV);
    if (prismMapRoute.x >= 0.) metallicRoughness.r = prismComponent(prismPacked, prismMapRoute.x) * prismMetalScale;
    if (prismMapRoute.y >= 0.) {
      float prismRough = prismComponent(prismPacked, prismMapRoute.y);
      metallicRoughness.g = mix(prismRough, 1.0 - prismRough, prismMapRoute.w) * prismRoughScale;
    }
    #endif
    #ifdef PRISM_METAL_MAP
    metallicRoughness.r = texture2D(prismMetalMap, PRISM_METALLIC_UV).r * prismMetalScale;
    #endif
    #ifdef PRISM_ROUGH_MAP
    metallicRoughness.g = texture2D(prismRoughMap, PRISM_METALLIC_UV).r * prismRoughScale;
    #endif
  `,
  // 引擎默认的高光与光泽度处理仅在部分高光贴图组合下计算粗糙度。
  // 在粗糙度确定前应用用户选择的预览通道。
  '!microSurface=saturate\\(microSurface\\);': `
    #ifndef METALLICWORKFLOW
    bool prismMappedGloss = false;
    #if defined(REFLECTIVITY) && (defined(MICROSURFACEFROMREFLECTIVITYMAP) || defined(MICROSURFACEMAP) || defined(MICROSURFACEAUTOMATIC))
    prismMappedGloss = true;
    #endif
    #ifdef PRISM_MASK
    if (prismMapRoute.y >= 0.) {
      float prismGloss = prismComponent(texture2D(prismMaskMap, prismBaseUV), prismMapRoute.y);
      microSurface = mix(1.0 - prismGloss, prismGloss, prismMapRoute.w);
      prismMappedGloss = true;
    }
    #endif
    #ifdef PRISM_ROUGH_MAP
    microSurface = 1.0 - texture2D(prismRoughMap, prismBaseUV).r;
    prismMappedGloss = true;
    #endif
    if (prismStrength.y >= 0.0)
      microSurface = 1.0 - (prismMappedGloss ? 1.0 - saturate(microSurface) : 1.0) * prismStrength.y;
    #endif
    microSurface=saturate(microSurface);`,
  // 贴图或透明度由用户指定后，避免高光又把已经设好的透明度抬高。
  CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION: `
    if (prismSurface.y >= 0.0) alpha = albedoOpacityOut.alpha;
  `,
  // 在应用雾效、曝光和色调映射之前保存线性光照结果。
  CUSTOM_FRAGMENT_BEFORE_FOG: 'vec3 prismRawColor = finalColor.rgb;',
  CUSTOM_FRAGMENT_MAIN_END: `
    float prismWeight = smoothstep(prismCompare.z - prismCompare.w, prismCompare.z + prismCompare.w, gl_FragCoord.x);
    vec4 prismLit = gl_FragColor;
    for (int prismPass = 0; prismPass < 2; ++prismPass) {
      int prismMode = int(prismPass == 0 && prismWeight < 1.0 ? prismCompare.y : prismCompare.x);
      #ifndef PRISM_MASK
      if (prismMode == 12) prismMode = 0;
      #endif
      if (prismMode == 12 && prismMesh.y < .5) prismMode = 0;
      vec4 prismSample = prismLit;
      if (prismMode > 0) {
        vec3 diagnostic = vec3(1.);
        if (prismMode == 1) diagnostic = toGammaSpace(max(prismRawColor, vec3(0.)));
        if (prismMode == 2) diagnostic = toGammaSpace(max(albedoOpacityOut.surfaceAlbedo, vec3(0.)));
        if (prismMode == 3) {
          #if defined(METALLICWORKFLOW) && !defined(UNLIT)
          diagnostic = vec3(reflectivityOut.metallic);
          #else
          diagnostic = vec3(0.);
          #endif
        }
        if (prismMode == 4) {
          #ifndef UNLIT
          diagnostic = vec3(roughness);
          #endif
        }
        if (prismMode == 5) {
          #ifdef BUMP
          diagnostic = texture2D(bumpSampler, vBumpUV + uvOffset).rgb;
          float prismNormalScale = vBumpInfos.y;
          if (prismNormalScale == 0.0) diagnostic = vec3(.5, .5, 1.0);
          else if (prismNormalScale != 1.0)
            diagnostic = .5 + .5 * normalize((diagnostic * 2.0 - 1.0) * vec3(prismNormalScale, prismNormalScale, 1.0));
          #else
          diagnostic = .5 + .5 * normalize(normalW);
          #endif
        }
        if (prismMode == 6) diagnostic = vec3(aoOut.ambientOcclusionColor.r);
        if (prismMode == 7) diagnostic = prismMatcap(normalW);
        if (prismMode == 8) diagnostic = prismMesh.y > .5 ? prismChecker(prismBaseUV) : vec3(.33);
        if (prismMode == 9) diagnostic = vec3(.78, .90, .75);
        if (prismMode == 10) {
          diagnostic = prismMeshColor(prismMesh.x);
          if (prismMesh.z >= .0 && abs(prismMesh.x - prismMesh.z) > .25) diagnostic *= .32;
        }
        if (prismMode == 11) diagnostic = .5 + .5 * normalize(geometricNormalW);
        #ifdef PRISM_MASK
        if (prismMode == 12) {
          vec4 mask = texture2D(prismMaskMap, prismBaseUV);
          int c = int(prismMaskComponent);
          diagnostic = c == 0 ? mask.rgb : vec3(c == 1 ? mask.r : c == 2 ? mask.g : c == 3 ? mask.b : mask.a);
        }
        #endif
        prismSample = vec4(diagnostic, prismMode == 1 ? prismLit.a : 1.0);
      }
      if (prismPass == 0) {
        gl_FragColor = prismSample;
        // 只对过渡带内的片元计算第二个通道。
        if (prismWeight <= 0.0 || prismWeight >= 1.0 || prismCompare.x == prismCompare.y) break;
      } else {
        float opacity = mix(gl_FragColor.a, prismSample.a, prismWeight);
        gl_FragColor = vec4(mix(gl_FragColor.rgb * gl_FragColor.a, prismSample.rgb * prismSample.a,
                                prismWeight) / max(opacity, 0.00001), opacity);
      }
    }
    gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1.0, .055, .045), prismMaterialFlash);
    if (prismSurface.y == 1.0) gl_FragColor.rgb *= gl_FragColor.a;
    if (prismSurface.y == 2.0) gl_FragColor.rgb = mix(vec3(1.0), gl_FragColor.rgb, gl_FragColor.a);
    #ifdef BUMP
    #undef vBumpInfos
    #endif
  `
};

// 左边临时看悬停通道，右边保留选中通道。两边共用相机、骨骼、UV 变换和材质贴图。
export class InspectionChannels extends MaterialPluginBase {
  // 为材质创建通道检查插件。
  constructor(material, state, edit) {
    super(material, 'PrismInspection', 220, { PRISM_METAL_MAP: false, PRISM_ROUGH_MAP: false, PRISM_MASK: false }, true, false);
    this.edit = edit;
    this.state = state;
    this.unitySmoothness = Boolean(material.pluginManager?.getPlugin('UnitySmoothness'));
    this.registerForExtraEvents = true;
    this._enable(true);
  }
  // 根据实际使用的贴图配置着色器宏。
  prepareDefines(defines) {
    defines.PRISM_METAL_MAP = Boolean(this.edit?.overrides.metallic);
    defines.PRISM_ROUGH_MAP = Boolean(this.edit?.overrides.roughness);
    defines.PRISM_MASK = Boolean(this.edit?.mask);
    // 同一张图可以同时用在透明和不透明材质上。只改本材质的采样开关，不改贴图的 hasAlpha。
    if (this.edit?.surfaceEdited || this.edit?.overrides.baseColor) {
      defines.ALPHAFROMALBEDO = Boolean(defines.ALBEDO && defines.ALPHABLEND);
    }
    if (this.edit?.surfaceEdited) {
      // Babylon 的 ALPHATEST 已在裁切前乘过底图 A。阈值用 uniform，拖动时不用逐值重编译。
      if (defines.ALPHATEST) defines.ALPHATESTVALUE = 'prismSurface.x';
      // 先按直通 RGB 混合检查通道，最后输出到画布时只预乘一次。
      defines.PREMULTIPLYALPHA = false;
      defines.ALPHAFRESNEL = false;
    }
  }
  // 登记通道检查所需的纹理采样器。
  getSamplers(samplers) { samplers.push('prismMetalMap','prismRoughMap','prismMaskMap'); }
  // 收集本插件使用的贴图。
  getActiveTextures(textures) {
    for (const tex of [this.edit?.overrides.metallic, this.edit?.overrides.roughness, this.edit?.mask]) {
      if (tex) textures.push(tex);
    }
  }
  // 登记着色器读取的顶点属性。
  getAttributes(attributes, _scene, mesh) {
    if (mesh.isVerticesDataPresent('uv') && !attributes.includes('uv')) attributes.push('uv');
  }
  // 声明通道检查着色器的参数布局。
  getUniforms() {
    return { externalUniforms: ['prismCompare', 'prismMesh', 'prismView', 'prismMaskComponent', 'prismMapRoute', 'prismStrength', 'prismSurface', 'prismMaterialFlash'] };
  }
  // 在绘制子网格前传入通道参数和贴图。
  hardBindForSubMesh(_ubo, scene, engine, subMesh) {
    const effect = subMesh.effect;
    if (!effect) return;
    const strengths = this.edit?.strengths;
    const surface = this.edit?.surface;
    const blend = surface?.surfaceType === 'transparent' ? surface.blendingMode : null;
    const output = blend === 'premultiply' ? 1 : blend === 'multiply' ? 2 : 0;
    const useBaseAlpha = this.edit?.surfaceEdited || this.edit?.overrides.baseColor;
    effect.setFloat2('prismSurface', surface?.alphaCutoff ?? 0, useBaseAlpha ? output : -1);
    effect.setFloat4('prismStrength', strengths?.metallic ?? -1, strengths?.roughness ?? -1, strengths?.normal ?? -1, +this.unitySmoothness);
    if (this.edit?.overrides.metallic) effect.setTexture('prismMetalMap', this.edit.overrides.metallic);
    if (this.edit?.overrides.roughness) effect.setTexture('prismRoughMap', this.edit.overrides.roughness);
    if (this.edit?.mask) {
      effect.setTexture('prismMaskMap', this.edit.mask);
      effect.setFloat('prismMaskComponent', ['rgb','r','g','b','a'].indexOf(this.edit.channel));
      const { maskRouting, overrides } = this.edit;
      const index = slot => overrides[slot] || !maskRouting[slot] ? -1 : 'rgba'.indexOf(maskRouting[slot]);
      effect.setFloat4('prismMapRoute', index('metallic'), index('roughness'), index('ao'), +maskRouting.smoothness);
    }
    const { chosen, hover, meshIds, highlighted, passMode, flash } = this.state;
    // 玻璃透射要先画一遍背后的场景。这一遍保留原始光照，只在主画面做通道对比。
    const mainPass = engine.currentRenderPassId === scene.activeCamera.renderPassId;
    effect.setFloat('prismMaterialFlash', mainPass && flash && flash.material === this.edit?.mat ? flash.opacity : 0);
    const left = mainPass ? passMode ?? hover ?? chosen : 0, right = mainPass ? passMode ?? chosen : 0;
    const mesh = subMesh.getMesh();
    const width = engine.getRenderWidth(true);
    effect.setFloat4('prismCompare', right, left, width / 2, featherRadius(width, 1 / engine.getHardwareScalingLevel()));
    effect.setFloat3('prismMesh', meshIds.get(mesh) ?? 0, +mesh.isVerticesDataPresent('uv'), highlighted);
    if (left === 7 || right === 7) effect.setMatrix('prismView', scene.getViewMatrix());
  }
  // 生成检查视图使用的着色器片段。
  getCustomCode(stage) { return stage === 'vertex' ? vertex : fragment; }
}

export class InspectionFloor extends MaterialPluginBase {
  // 为材质创建透明输出相关插件。
  constructor(material, state) {
    super(material, 'PrismInspectionFloor', 220, {}, true, false);
    this.state = state;
    this.registerForExtraEvents = true;
    this._enable(true);
  }
  // 声明透明渲染使用的着色器参数。
  getUniforms() { return { externalUniforms: ['prismFloor'] }; }
  // 在子网格绘制时同步透明渲染参数。
  hardBindForSubMesh(_ubo, _scene, engine, subMesh) {
    const { chosen, hover, passMode } = this.state;
    const width = engine.getRenderWidth(true);
    subMesh.effect?.setFloat4('prismFloor', passMode ?? chosen, passMode ?? hover ?? chosen,
      width / 2, featherRadius(width, 1 / engine.getHardwareScalingLevel()));
  }
  // 返回透明输出所需的着色器片段。
  getCustomCode(stage) {
    return stage === 'fragment' ? {
      CUSTOM_FRAGMENT_DEFINITIONS: 'uniform vec4 prismFloor;',
      CUSTOM_FRAGMENT_MAIN_END: `
        float t = smoothstep(prismFloor.z - prismFloor.w, prismFloor.z + prismFloor.w, gl_FragCoord.x);
        float visibility = mix(step(prismFloor.y, 1.5), step(prismFloor.x, 1.5), t);
        if (visibility <= 0.0) discard;
        // 接收面只画直射光被遮挡的部分，保留底层网格和舞台背景。
        gl_FragColor = vec4(0.0, 0.0, 0.0, (1.0 - shadow) * gl_FragColor.a * visibility);
      `
    } : null;
  }
}
