import { EffectRenderer, EffectWrapper } from '@babylonjs/core/Materials/effectRenderer.js';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { featherRadius } from './inspection-feather.js';

// Triangle faces and genuine wire primitives cover different pixels. Save their
// two resolved center strips on the GPU, then mix matching framebuffer pixels.
export function createWireComparison(scene, canvas) {
  const engine = scene.getEngine();
  const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
  const quad = new EffectRenderer(engine);
  const combine = new EffectWrapper({
    engine, name: 'Wire comparison', uniforms: ['region','weights'], samplers: ['solidImage','wireImage'],
    vertexShader: 'attribute vec2 position; void main() { gl_Position = vec4(position, 0., 1.); }',
    fragmentShader: `
      precision highp float;
      uniform sampler2D solidImage, wireImage;
      uniform vec3 region, weights;
      void main() {
        vec2 uv = vec2((gl_FragCoord.x - region.x) / region.y, gl_FragCoord.y / region.z);
        float t = smoothstep(weights.x, weights.y, gl_FragCoord.x);
        // The canvas framebuffer contains already-composited, premultiplied pixels.
        gl_FragColor = mix(texture2D(solidImage, uv), texture2D(wireImage, uv), mix(t, 1.-t, weights.z));
      }`,
  });
  let solid, wire, x = 0, width = 0, height = 0, center = 0, radius = 0, wireOnLeft = false;
  combine.onApplyObservable.add(() => {
    combine.effect.setTexture('solidImage', solid);
    combine.effect.setTexture('wireImage', wire);
    combine.effect.setFloat3('region', x, width, height);
    combine.effect.setFloat3('weights', center - radius, center + radius, Number(wireOnLeft));
  });
  function copy(texture) {
    const previous = gl.getParameter(gl.TEXTURE_BINDING_2D);
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture.getInternalTexture()._hardwareTexture.underlyingResource);
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, x, 0, width, height);
    } finally { gl.bindTexture(gl.TEXTURE_2D, previous); }
  }
  return {
    render(leftWire, renderWire) {
      if (!combine.isReady()) return;
      const viewportWidth = engine.getRenderWidth(true);
      const viewportHeight = engine.getRenderHeight(true);
      center = viewportWidth / 2;
      radius = featherRadius(viewportWidth, 1 / engine.getHardwareScalingLevel());
      x = Math.floor(center - radius);
      const end = Math.ceil(center + radius);
      wireOnLeft = leftWire;
      if (width !== end - x || height !== viewportHeight) {
        solid?.dispose();
        wire?.dispose();
        width = end - x;
        height = viewportHeight;
        const strip = () => RawTexture.CreateRGBATexture(null, width, height, scene, false, false,
          Constants.TEXTURE_NEAREST_SAMPLINGMODE);
        solid = strip();
        wire = strip();
      }
      copy(solid);
      const alpha = engine.getAlphaMode();
      try {
        engine.enableScissor(leftWire ? 0 : x, 0, leftWire ? end : viewportWidth - x, height);
        renderWire();
        copy(wire);
        engine.enableScissor(x, 0, width, height);
        engine.setAlphaMode(Constants.ALPHA_DISABLE);
        quad.render(combine);
      } finally {
        engine.disableScissor();
        engine.setAlphaMode(alpha);
      }
    },
    dispose() { solid?.dispose(); wire?.dispose(); combine.dispose(); quad.dispose(); },
  };
}
