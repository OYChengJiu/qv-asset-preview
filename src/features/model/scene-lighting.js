import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { ImageProcessingConfiguration } from '@babylonjs/core/Materials/imageProcessingConfiguration.js';
import { CubeTexture } from '@babylonjs/core/Materials/Textures/cubeTexture.js';
import { defaultLighting, environmentNames } from './lighting-defaults.js';

const limits = { exposure: 5, ambientIntensity: 10, directIntensity: 10, horizontal: 360, vertical: 360 };
const radians = Math.PI / 180;

// 管理渲染场景的灯光和环境贴图。
export function createSceneLighting(scene, studio, reportEnvironment = () => {}) {
  const direct = new DirectionalLight('柔光箱', new Vector3(0, -1, 0), scene);
  const ambient = new HemisphericLight('天光', new Vector3(-.2, 1, .4), scene);
  const bounce = new Color3(.365, .31, .27);
  const image = scene.imageProcessingConfiguration;
  const state = {};
  scene.environmentIntensity = .95;
  image.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;

  const environments = new Map([['studio', studio], ['none', null]]);
  let displayed = 'studio';
  // 加载环境贴图并应对连续切换。
  function selectEnvironment(key) {
    if (!Object.hasOwn(environmentNames, key)) return;
    state.environment = key;
    // 更新渲染器中的灯光显示参数。
    function display(texture) {
      if (scene.isDisposed || state.environment !== key) return;
      scene.environmentTexture = texture;
      displayed = key;
      reportEnvironment({ key });
    }
    // 加载时保留原来的反射。切换选项后，先发出的请求只能填缓存。
    const cached = environments.get(key);
    if (key === 'none' || key === 'studio' || cached?.isReady()) return display(cached);
    reportEnvironment({ key, loading: true });
    if (cached) return;
    const url = new URL(key + '.env', studio.url).href;
    const texture = new CubeTexture(url, scene, {
      prefiltered: true,
      onLoad: () => display(texture),
      // 处理环境资源加载失败。
      onError() {
        if (scene.isDisposed) return;
        environments.delete(key);
        texture.dispose();
        if (state.environment === key) {
          state.environment = displayed;
          reportEnvironment({ key: displayed, failed: key });
        }
      },
    });
    environments.set(key, texture);
  }

  // 应用整组灯光设置。
  function setLighting(patch) {
    if (patch.environment !== undefined) selectEnvironment(patch.environment);
    if (patch.toneMapping === 'linear' || patch.toneMapping === 'aces') {
      state.toneMapping = patch.toneMapping;
      // Linear 只跳过色调曲线，曝光和屏幕输出的颜色转换仍然生效。
      image.toneMappingEnabled = state.toneMapping === 'aces';
    }
    for (const [key, max] of Object.entries(limits)) {
      if (Number.isFinite(patch[key])) state[key] = Math.min(max, Math.max(0, patch[key]));
    }
    image.exposure = state.exposure;
    ambient.intensity = state.ambientIntensity;
    direct.intensity = state.directIntensity;
    for (const [key, light] of [['ambientColor', ambient], ['directColor', direct]]) {
      if (!/^#[0-9a-f]{6}$/i.test(patch[key])) continue;
      state[key] = patch[key].toLowerCase();
      light.diffuse = Color3.FromHexString(state[key]).toLinearSpace(true);
      light.specular = light.diffuse.clone();
      if (light === ambient) ambient.groundColor = ambient.diffuse.multiply(bounce);
    }

    // 角度描述世界坐标中的光源方位，Babylon 的 direction 沿光线从光源指向物体。
    const yaw = state.horizontal % 360 * radians;
    const elevation = state.vertical % 360 * radians;
    const radius = Math.cos(elevation);
    direct.direction.set(-radius * Math.cos(yaw), -Math.sin(elevation), -radius * Math.sin(yaw));
  }

  setLighting(defaultLighting);
  return {
    direct, ambient,
    getLighting: () => ({ ...state }),
    setLighting,
    // 旧版快捷键使用相对影棚的偏转角和整组灯色预设。
    setExposure(exposure) { setLighting({ exposure }); },
    // 按旧版快捷操作更新灯光方向。
    setLightRotation(offset) {
      if (!Number.isFinite(offset)) return;
      setLighting({ horizontal: ((defaultLighting.horizontal + offset) % 360 + 360) % 360 });
    },
    // 切换当前场景的环境预设。
    setEnvironment(mode) {
      if (mode !== 'studio' && Object.hasOwn(environmentNames, mode)) return setLighting({ environment: mode });
      const { ambientColor, ambientIntensity, directColor, directIntensity } = defaultLighting;
      const presets = {
        warm: { ambientColor: '#fff0e3', directColor: '#ffddbc' },
        cool: { ambientColor: '#d3e9ff', directColor: '#e4f2ff', ambientIntensity: .55, directIntensity: 1.85 },
      };
      setLighting({ environment: 'studio', ambientColor, ambientIntensity, directColor, directIntensity, ...presets[mode] });
    },
  };
}
