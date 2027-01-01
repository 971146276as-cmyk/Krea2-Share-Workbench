# 夜幕 · 私人影院（Krea2 分享版可选组件）

该组件未启用时，主工作台完全独立运行，不需要夜幕或额外媒体依赖。
仅在您选择安装/启动后才创建独立的本机索引，并提供作品画廊、检索、筛选、星标收藏、预览、复制/拖放原件和发送图片到工作台功能。原版工作台及原版夜幕资料库不迁移。

## 环境

- Windows，Node.js 24 或更高（使用 Node 内置 SQLite，不需要第三方 npm 运行时包）。
- 无 Python/Pillow 时，仍可按文件名检索、浏览原图、收藏和预览，但不能生成 WebP 缩略图、读取宽高/生成参数等元数据；大图较多时推荐安装可选媒体依赖。
- 如需完整图片缩略图、提示词和模型/参数检索、视频元数据及封面：请自行选择可信 Python 3.10+（Windows 推荐 3.12），并安装 `requirements-optional.txt` 所列依赖。请在您常用的独立 Python 环境中执行 `python -m pip install -r requirements-optional.txt`；无需 administrator。不要自动修改已有 ComfyUI Python 环境。
- `CINEMA_PYTHON` 可以指定装有 Pillow 与 PyAV 的 Python.exe 完整路径；不设置时使用 PATH 中的 python。

## 启动与独立数据

从分享版工作台的可选组件入口启动；或进入本目录，运行 `node src/launch.js`，然后打开终端输出的 localhost URL。
前台运行可用 `node server.mjs`。停止是 `node src/stop.js`。本程序不会强制关闭其他服务或根据进程名杀进程；被其他服务占用的端口会清楚报错。

可选环境变量：

| 环境变量 | 默认 / 用途 |
|---|---|
| NIGHTFALL_PORT | 7880，仅绑定 127.0.0.1；若与其他服务冲突请另设端口。 |
| NIGHTFALL_DATA_DIR | %LOCALAPPDATA%/Krea2StudioShare/Nightfall/<端口>，必须是独立空目录或本程序已经创建的带标记目录，拒绝直接打开其他夜幕数据库。 |
| NIGHTFALL_OUTPUT_ROOT | 不设置时初次启动为空库，不扫描任何作品；在页面「素材目录」中明确选择本机完整路径，或设置此变量为您指定的输出目录。已授权目录将保留在本机索引，下次启动继续索引。 |
| NIGHTFALL_STUDIO_URL | http://127.0.0.1:3819，仅允许 HTTP 本机回环地址。发送图片的目标是您配置的本机工作台。 |
| CINEMA_PYTHON | python，可选媒体解析程序。 |

预览实例可用独立 NIGHTFALL_PORT=7883、NIGHTFALL_DATA_DIR、NIGHTFALL_STUDIO_URL 指向分享版预览端口；不要指向已安装的私人图库。GET /health 返回 edition: nightfall-share、app: krea2-share-nightfall、PID、监听端口、目标工作台地址与当前数据目录的本机标识，不进行文件扫描或读取作品。

## 本地隐私

首次发布包不含任何用户的 SQLite、图片、收藏、输出、缩略图、日志或模型权重。索引、源目录路径、提示词、收藏和缩略图仅存于您自己的 NIGHTFALL_DATA_DIR。仅明确添加的本机目录会被扫描。原件保留在原目录，浏览、检索、收藏不会改写原件；若使用原有的待清理/删除功能，需要您确认，Windows 原件移入回收站，其他系统拒绝删除。

当前作品的发送/拖放只使用本机回环服务，工作台端可提取已有 PNG/JPG/WebP 的生成参数或制作样片卡，不会自行提交生成任务。手动复制/下载时，原件的嵌入元数据也会被保留；分享给他人前请自行确认这些元数据是否包含私人提示词。

## 验收

`node --test test/share.test.mjs` 仅用系统临时目录、合成图片和模拟工作台接口，不连接现有图库、模型服务或外部网络；可选 Pillow 实测在可用时运行。工作台实际出图与浏览器最终显示属于集成验证，不在此离线测试范围内。
