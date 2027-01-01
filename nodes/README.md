# 节点来源与安装说明
- AMD 原版：XB_ToolBox [上游仓库](https://github.com/wjluoxiao/XB_ToolBox) · [参考提交](https://github.com/wjluoxiao/XB_ToolBox/tree/a3af3bb89e8049fdf5a27200b741f2a243d5bbd9) · Apache-2.0。包含 XB_ROCmVAEDecode（原生分块解码别名）及 XB_SageAttentionAccelerator。作者本机节点目录有其他修改，因此不直接打包整个私人目录；本公开包不包含第三方节点源码、二进制或媒体资源，仅保留上游项目链接和固定提交。完整安装请用上游固定提交或 ComfyUI 管理器安装，遵循上游说明。
- NVIDIA 原生兼容：无需 XB；使用 ComfyUI 自带 VAEDecodeTiled；不附未经验证的 CUDA/SageAttention 插件。
- 局部修手可选：ComfyUI-Inpaint-CropAndStitch [仓库](https://github.com/lquesada/ComfyUI-Inpaint-CropAndStitch) · [参考提交](https://github.com/lquesada/ComfyUI-Inpaint-CropAndStitch/tree/6005efc02f7745649118edd89cdd084c2b9bd3ae) · GPL-3.0。该插件是独立项目，保留原许可证；不改变本工作台自身的许可。
- 双击 Install-Nodes.cmd 可选显卡与修手节点；脚本仅从官方 Git 仓库检出指定提交，不覆盖现有节点、不执行第三方 Python、不更改驱动/PyTorch。安装依赖请使用自己的 ComfyUI Python 环境，按上游文档操作。
- 两个图在作者本机做过节点类型/参数检查，NVIDIA 尚未有实际显卡出图验收。若 AMD 加速节点无法安装，可先切换原生兼容图。
