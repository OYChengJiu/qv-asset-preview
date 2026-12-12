# QV素材预览

从飞牛桌面的「QV素材预览」进入，点击「飞牛文件」选择模型、材质、图片、音频或 Unity 资源包。也可以通过文件管理的「打开方式」进入，或将本机素材拖入视口。

- 模型支持 FBX、OBJ、GLB、glTF、3DM、3DS、3MF、AMF、STL 和 STEP。可在模型、分屏和 UV 视图间切换。通过左侧通道和右侧检查器可查看骨骼、线框和 PBR 通道，调节形态键，播放自带动画，或给骨架添加匹配的 FBX 动画。
- 点击视口左上角的箭头开启选择模式，左侧切换到场景层级。先点选父级，再点同一子物体可选中它。拖动变换轴时按住 Ctrl，移动按 1 厘米步进，旋转按 5° 步进。
- 用 Ctrl+Z 撤销移动、旋转或缩放，用 Ctrl+Y 重做。拖动变换轴和在检查器中提交数值都支持撤销。
- 材质检查器支持更换贴图、调节颜色、透明度和自发光。渲染页可调节离线 HDR 环境、曝光、色调映射和直射光。SBSAR 和 SPSM 可使用内嵌预览或配套贴图。
- 图像预览除常见图片外，还可打开 TGA、DDS、PSD、HDR 和 EXR。
- 音频预览支持 WAV、OGG、MP3、FLAC 和 MIDI。可拖动波形定位，循环或变速试听，并在右侧查看音频参数。
- 打开 `.unitypackage` 后可按目录浏览、搜索，或筛选全包的模型和贴图。直接打开包内模型后，在「检查器 → 材质」为各通道选择包内贴图。点击「返回资源包」回到原来的列表。预览和替换贴图都不会改写原包。

## 安装

在 [GitHub Releases](https://github.com/OYChengJiu/qv-asset-preview/releases/latest) 下载 `QV素材预览.fpk`，在飞牛「应用中心 → 手动安装」中选择该文件。支持 fnOS 1.2.0401 及以上，依赖飞牛的 Python 3.12 应用。文件权限、模型操作和各格式的限制见 [安装与使用](./安装与使用.md)。

## 开发与打包

使用 Node.js 22.12+ 或 24。在项目根目录运行以下命令即可启动开发服务器。

```sh
npm ci
npm run dev
```

生成手动安装包还需 Python 3.12（含 pip）和飞牛的 fnpack 1.3.4 或更高版本。从源码打包时，先下载 Linux x86-64 和 ARM64 的 Pillow 依赖。脚本会核对每份 wheel 的 SHA-256，然后将其展开到打包目录。

```sh
python scripts/vendor_texture.py
npm run build
python scripts/build_fpk.py --fnpack /path/to/fnpack
```

打包完成后，项目根目录会生成 `QV素材预览.fpk`。

## 许可证

本项目原创代码采用 [MIT 许可证](./LICENSE)。第三方组件的版权、许可与来源见 [第三方组件声明](./THIRD_PARTY_NOTICES.md)。
