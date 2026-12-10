# 第三方组件声明

项目 MIT 授权仅适用于原创代码。以下组件保持上游的版权及许可声明。

| 组件 | 用途 | 来源及许可 |
| --- | --- | --- |
| Babylon.js Core 与 Loaders | 3D 渲染、glTF 读取 | [Babylon.js](https://github.com/BabylonJS/Babylon.js)，[Apache-2.0](./public/engine/license.babylonjs.txt) 与 [上游 NOTICE](./public/engine/notice.babylonjs.txt) |
| AssimpJS 与 Assimp | FBX、OBJ 转换 | [AssimpJS](https://github.com/kovacsv/assimpjs) 的 [MIT](./public/engine/license.assimpjs.txt)，[Assimp](https://github.com/assimp/assimp) 的 [BSD-3-Clause](./public/engine/license.assimp.txt) |
| 7z-wasm、7-Zip 与 unRAR | 读取材质预览数据 | [上游来源、构建及替换说明](./public/engine/material-reader-sources.txt)、[7z-wasm](./public/engine/license.7z-wasm.txt)、[LGPL 2.1](./public/engine/license.lgpl-2.1.txt) 与 [unRAR 限制](./public/engine/license.unrar.txt) |
| jsfive、pako 与 zlib | HDF5 和压缩数据读取 | [jsfive](./public/engine/license.jsfive.txt)、[pako](./public/engine/license.pako.txt) 与 [zlib](./public/engine/license.zlib.txt) |
| Three.js 与 fflate | 扩展模型与图像格式读取、转换 | [Three.js](./public/engine/license.three.txt)、[fflate](./public/engine/license.fflate.txt) |
| rhino3dm 与 openNURBS | 读取 Rhino 3DM 文件 | [rhino3dm](./public/engine/license.rhino3dm.txt)、[openNURBS](./public/engine/license.opennurbs.txt)、[zlib](./public/engine/license.zlib.txt) |
| occt-import-js 与 Open CASCADE Technology | STEP 模型离散化 | [occt-import-js](./public/engine/license.occt-import-js.txt)、[OCCT](./public/engine/license.occt.txt)、[对应源码和内核替换说明](./public/engine/preview-reader-sources.txt) |
| texture2ddecoder-wasm | DDS 压缩纹理解码 | [许可证及编解码器来源](./public/engine/license.texture2ddecoder.txt) |
| ag-psd 与 pako | 读取 PSD 合成图 | [ag-psd](./public/engine/license.ag-psd.txt)、[pako](./public/engine/license.pako.txt) |
| @tonejs/midi、midi-file、base64-js 与 array-flatten | MIDI 音符与事件读取 | [@tonejs/midi](./public/engine/license.midi.txt)、[midi-file](./public/engine/license.midi-file.txt)、[base64-js](./public/engine/license.base64-js.txt)、[array-flatten](./public/engine/license.array-flatten.txt) |
| Pillow 13.0.0 | 飞牛服务端缩放贴图 | [PyPI 上游包](https://pypi.org/project/pillow/13.0.0/)。构建脚本下载上游 wheels，安装包携带 wheels 中的许可证及附带声明。 |
| 飞牛 Web App SDK 0.7.0 | 飞牛文件授权界面 | 通过 npm 获取。npm 发布包无独立许可证文本或许可证字段，见 [SDK 来源记录](./public/engine/fnos-sdk-source.txt)。 |
| Vite | 前端构建及构建产物中的预加载辅助代码 | [Vite](https://github.com/vitejs/vite)，[MIT](./public/engine/license.vite.txt) |

公开源码仓库保留依赖声明和对应的来源记录。公开分发含飞牛 SDK 的编译包前，请核对飞牛明确给出的再分发条款。分发包含 7z-wasm 的构建时，请保留适用的许可、源代码及替换说明。
