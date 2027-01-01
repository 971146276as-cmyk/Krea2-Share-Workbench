# Krea2 创作工作台 · 分享版

Windows 本地图片创作工作台，连接用户自己的 ComfyUI。项目初始画风为 Krea2 Turbo + my1 柔光水彩厚涂；所有个人角色、样片、服装、主题和生成历史保存在本机。

**本地优先 · 自由创作 · 可持续扩展**

Windows 10/11 · [MIT 源码许可证](LICENSE) · [v0.3.1 发布版](https://github.com/971146276as-cmyk/Krea2-Share-Workbench/releases/tag/v0.3.1)

**目标：让你的工作流从选角色、选样片、搭服装开始，而不必每次重写整套提示词。**

## 画风与内置样片

| my1 柔光水彩厚涂 | 苏格兰红火车 · 竖屏 | 威尼斯落日运河 · 横屏 |
| :--: | :--: | :--: |
| <img src="app/content/assets/style/my1.webp" width="220" alt="my1 画风示例"> | <img src="app/content/assets/samples-vertical/c_scotland.webp" width="220" alt="苏格兰红火车竖屏样片"> | <img src="app/content/assets/samples-horizontal/w_chalk_venice.webp" width="320" alt="威尼斯落日运河横屏样片"> |

示例素材用于展示内置画风与样片卡，生成效果取决于设备、种子与具体设置。用户可替换自己的角色、服装和背景。

## 功能
- 3 位默认角色、横竖屏各 30 张样片、32 套服装卡；支持自由角色、自定义卡片、编辑及换装。
- Krea2 Turbo + 六层 LoRA 默认配方；参数可自行调整。
- AMD 原版 / NVIDIA 原生兼容工作流，模型与节点安装工具。
- 高 DPI Windows WebView2 桌面窗口，历史预览、收藏、复用、打开原图目录、可恢复的回收站删除。
- 可选夜幕作品画廊、个性背景、用户主动选择的增量内容更新。
- 专用 [my1 提示词 Skill](skills/krea2-my1-prompt/SKILL.md)，支持中文及中英混写。

## 安装和使用

[下载 Windows 便携版与依赖安装包（Releases）](https://github.com/971146276as-cmyk/Krea2-Share-Workbench/releases/tag/v0.3.1)。直接解压完整 ZIP，模型权重依照原作者许可另行获得。
1. 安装与你显卡匹配、支持 Krea2 的 ComfyUI 和 Node.js 20+。
2. 阅读 [安装指南](安装指南.md) 与 [使用教程](docs/使用教程.md)，从原作者页面获取九个模型权重；已有权重可使用安装工具校验和复用。
3. 双击“首次安装.cmd”，选择工作台或工作台 + 夜幕。按需要运行 Install-Nodes.cmd 安装指定版本自定义节点。
4. 启动 ComfyUI，双击“启动工作台.vbs”，在连接设置填入实际回环地址、选择 GPU 路线。

## 安全与第三方依赖
本项目不附带任何模型权重、作者个人账号、私人图片历史或签名私钥。模型清单在 [model-manifest.json](app/content/model-manifest.json)。第三方权重和自定义节点受其原作者许可约束；工作台自身源码许可不延伸至第三方内容。NVIDIA 图已核对结构，未在实际 NVIDIA 显卡完成出图测试。

## 开发
```
node app/scripts/test-backend.mjs
node app/scripts/test-extensible.mjs
node app/scripts/test-model-setup.mjs
```

默认本地模式；没有公开服务端依赖。在线内容更新通过 GitHub update-channel 的签名数据清单提供。个人修改与官方增量内容分开，发布者不会强制覆盖用户自己的卡片。

## 许可证
本项目原创软件代码、技术文档及 Skill 采用 [MIT License](LICENSE)。内置素材、第三方节点、模型、LoRA 和 WebView2 组件遵循各自权利范围；详见 [第三方与素材许可说明](THIRD-PARTY-NOTICES.md)。本项目是独立社区工作台，并非 Krea/ComfyUI 官方软件。

### 从源码构建原生桌面程序
源码仓库不附微软 SDK 二进制。若要自行构建桌面外壳，运行 app/desktop/build.ps1（从微软官方 NuGet 获取并验证精确 SDK 哈希）；未构建时启动脚本仍可使用浏览器兼容模式。GitHub Release 的便携版随附授权可再分发的 WebView2 SDK 运行组件及其原许可，便于双击启动；它们不属于项目 MIT 源码许可。


## 发布与更新
首次公开版 v0.3.1 使用签名的内容清单；未来由维护者更新 update-channel 中的清单与相应内容文件。更新只安装用户主动接受的官方内容，不覆盖用户自己新增、修改或隐藏的卡片。完整应用升级请在独立目录安装，不覆盖个人数据。

若 GitHub 更新网络使用已配置的代理环境变量，建议 Node.js 24 LTS；工作台会保留本机回环地址的直连，模型、生成请求与历史均不发送到 GitHub。

**提示词 Skill v1.1.0**：更换底模或 LoRA 需重新对照；工作台显示签名发布的新版 Skill 通知，用户自行选择下载、比较和合并，不会自动覆盖 AI 技能目录。
