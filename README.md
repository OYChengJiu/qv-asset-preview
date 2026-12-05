# QV素材预览

面向飞牛 fnOS 的模型、材质和贴图预览。双击关联文件进入独立预览窗口。也可以从预览工具打开本机文件。

- 支持 FBX、OBJ、GLB、glTF 和常见图像，提供骨骼叠加、UV、线框及 PBR 通道检查。
- NAS 上的 FBX 可先显示白模，再应用低分辨率配套贴图，高清贴图在后台替换。
- 支持查看 Unity 资源包清单。SBSAR 和 SPSM 的预览取决于文件的内嵌预览或配套贴图。

## 开发与打包

使用 Node.js 22.12+ 或 24、Python 3.12 和飞牛的 `fnpack`。

```sh
npm ci
npm run dev
```

构建用于飞牛应用中心手动安装的包。

```sh
python scripts/vendor_texture_v21.py
npm run build
python scripts/build_fpk_v21.py --fnpack /path/to/fnpack
```

结果为 `QV素材预览_v21.fpk`，应用版本为 `0.1.55`。安装、文件权限和使用方式见 [安装与使用](./安装与使用_v21.md)。

## 许可证

本项目原创代码采用 [MIT 许可证](./LICENSE)。第三方库、运行时和构建产物中的组件沿用各自的许可证。有关依赖来源和分发注意事项，见 [第三方组件声明](./THIRD_PARTY_NOTICES.md)。
