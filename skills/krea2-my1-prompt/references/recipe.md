# 分享版 my1 实际配方（v0.3.1）

这是工作台分享版的初始配置，而不是所有 Krea2 用户必须遵守的限制。用户可修改模型、LoRA、采样参数；复现同画风时尽量从初始值出发。

| 项目 | 实际分享版默认 |
| --- | --- |
| 底模 | Krea2 Turbo FP8 Scaled · krea2_turbo_fp8_scaled.safetensors |
| 文字编码 | qwen3vl_4b_fp8_scaled.safetensors，type=krea2 |
| VAE | qwen_image_vae.safetensors |
| 采样 | Euler，beta，12 步，CFG 1，denoise 1 |
| 竖屏/横屏 | 1080×1920 / 1920×1080，首测可降低尺寸 |
| 默认画风种子 | 2089584026；选样片时根据沿用样片种子设置决定 |
| 正向及负向 | CLIPTextEncode 正向，负向为 ConditioningZeroOut；CFG 1 默认不靠负向分支 |
| AMD | XB_SageAttentionAccelerator + XB_ROCmVAEDecode，tile 320、overlap 32 |
| NVIDIA/原生兼容 | 绕开 XB 注意力包装，原生 VAEDecodeTiled（tile 320、overlap 32） |

六层 LoRA 顺序（分享版实际图全部使用 LoraLoaderModelOnly）：

| # | 文件 | 权重 |
| --- | --- | ---: |
| 1 | light_c1-st2000.safetensors | 0.40 |
| 2 | Krea2Rella_c1-st8000.safetensors | 0.40 |
| 3 | KREA_MIDJ_1.safetensors | 0.50 |
| 4 | z3zz4-k2-4_c1-st5000.safetensors | 0.55 |
| 5 | si_(wooupp)_000001000.safetensors | 0.60 |
| 6 | ai娘 V1.safetensors | 0.80 |

不要把本机其他历史工作流的 simple 调度、模型+CLIP LoRA 或额外风格 LoRA 混到这份默认配方。以工作台当前实际配置优先；固定风格的同种子对比应固定其余参数。精确模型来源与 SHA-256 请查工作台附带的 app/content/model-manifest.json，工作流实际图在相同目录的 workflow-amd.json 与 workflow-nvidia.json。

同种子只能提高对照一致性，模型运行环境、显卡、画幅或解码器变化都可能导致像素结果不同。NVIDIA 路线已经过节点图结构检查，不表示在 NVIDIA 显卡上完成实测。只写词时无需运行本地 ComfyUI；实际生图按用户要求确认队列和可用环境，首测单张，保留原图和对应参数。

本次 v1.1 Skill 增补了自然抓拍验证条件。原白垩光对照用 Euler/simple，而分享版实际图为 Euler/beta，故只移植提示词经验，不把旧图对照误称为新工作流实测。换底模或换 LoRA 组合后，应先做同场景同种子对照，不直接复制这套写法。
