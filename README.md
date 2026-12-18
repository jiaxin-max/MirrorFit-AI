# MirrorFit AI

面向商场竖屏大屏场景设计的 AI 智能试衣镜应用，包含**顾客试衣镜客户端（`/`）**与**商户商品管理后台（`/merchant`）**。

## 简介

顾客站在竖屏智能试衣镜前拍照 → 从门店商品目录中点选心仪款式（自动匹配上装 / 下装 / 全身/套装/连衣裙）→ 后端通过云端阿里云百炼或本地 CatVTON 模型生成换装效果 → 镜面流畅展示试穿结果与原图对比。

门店店员可通过独立的商户后台实时上架、编辑、下架服饰，并配置标签与促销价格，顾客端页面自动同步更新。

## 功能特性

### 顾客试衣镜端（`/`）
- **浅色轻奢竖屏大屏界面**：针对商场竖屏一体机（`1080×1920` / `720×1280`）设计，无技术术语干扰，聚焦「镜前拍照 → 挑选款式 → 试穿效果」三步闭环。
- **实时镜像预览与画质降噪优化**：基于 `getUserMedia` + WebGL 实时渲染，支持多摄像头切换、物理竖装摄像头画面旋转（`0° / 90° / 180° / 270°` 并记忆设置）；拍照阶段采用**默认手势拍照 / 3 秒倒计时拍二态无缝切换（无空状态）**——默认自动开启单手/双手 ✌ 剪刀手识别、实时柔光手部轮廓叠层与屏幕中央蓄力引导（本地离线 MediaPipe 模型零外网依赖），也可一键切入 3 秒倒计时拍或切回手势拍照；内置计算摄影全链路降噪与画质优化（WebGL 运动自适应时域多帧降噪 + 5×5 YCbCr 保边双边滤波实时预览、8 帧真新帧连拍防抖融合抓拍、后端自适应噪声估计 + OpenCV NLM 亮度与色度强降噪 + 柔和白平衡），可在「门店设备设置」一键开关对比。
- **智能匹配试穿部位**：顾客端仅浏览与试穿门店商品（取消顾客端上传/编辑/删除），点击款式后自动匹配对应部位（`上装` / `下装` / `全身/套装/连衣裙`），展示新品、热销、店长推荐、折扣标签以及原价/折后价与活动时间。
- **流畅结果展示与合规提示**：点击「对比原图」动态平滑展开拍摄原图进行并排对比，支持一键保存 PNG、换衣重试与取消生成；结果图上方标注「AI生成效果仅供参考，实际穿着效果以实物为准」，下方标注「内容由AI生成，请注意甄别」；右上角内置「用户协议」弹窗展示服务说明与肖像隐私告知。
- **门店设备设置密码锁（触控数字键盘）**：右上角「门店设备设置」采用页面内置触控数字键盘验证（适配无物理键盘的大屏设备，默认密码 `1`），防止顾客误触；设置内提供摄像头切换、旋转角度、三引擎切换（带「当前选择」文字标记并持久化记忆）、全屏模式与商户后台入口。

### 商户商品管理后台（`/merchant`）
- **商品全生命周期管理**：支持上传服装图片（自动纠正 EXIF 旋转、透明 PNG 铺白底）、设置商品名称与品类（`上装` / `下装` / `全身/套装/连衣裙`）、按品类或关键词检索、在线编辑与删除。
- **自定义营销标签与定价体系**：支持预设与自定义标签（如 `新品`、`热销`、`店长推荐`、`折扣` 等），以及原价、快捷折扣换算、折后价、自定义折扣标签与折扣活动时间。
- **自动同步至客户端**：商户端增删改数据持久化存储于本地 `data/garments/`，通过 `BroadcastChannel`、窗口聚焦刷新与 5 秒版本号轮询实时同步到所有打开的顾客端试衣镜页面。

### 三试衣引擎自由切换
- **阿里云百炼 3.0（`dashscope` · `qwen-image-3.0`，推荐）**：速度与画质均衡，人物图与去白边服装图直传生成，强化防原衣印花/文字透传提示词，支持国内直连。
- **阿里云百炼 3.0 Pro（`dashscope_pro` · `qwen-image-3.0-pro`）**：高阶云端版，面料纹理、复杂版型与室内光影还原更细腻，与 3.0 共享同一个 `DASHSCOPE_API_KEY`。
- **CatVTON（`catvton` · 本地 8 GB GPU 离线）**：基于 `SCHP-ATR + SCHP-LIP` 双模型联合掩码 + CatVTON（`bf16` + TF32）+ 羽化原图回贴，零云端费用，支持竖屏左右补边不裁切与服装图自动去白边。

## 技术栈

- **前端**：React 19 + Vite 8 + TypeScript + Oxlint
- **后端**：Python 3.12 + FastAPI + Uvicorn
- **AI 推理**：阿里云百炼 `qwen-image-3.0` / 本地 PyTorch + Diffusers + Transformers + OpenCV + SCHP + CatVTON（`stable-diffusion-inpainting` + `mix-48k-1024`）

## 目录结构

```text
frontend/
  public/           # 静态图标资源
  src/
    App.tsx         # 顾客试衣镜客户端（/）
    MerchantApp.tsx # 商户商品管理后台（/merchant）
    RootRouter.tsx  # 前端路由分发
    garmentTypes.ts # 共享商品类型、标签与同步工具
backend/
  app/              # FastAPI 服务、本地商品库与双引擎推理模块
  scripts/          # 模型权重下载脚本
  tests/            # 后端接口、商品库与掩码单元测试
models/             # 本地模型权重（不提交到 Git）
data/garments/      # 商户上传商品图片与索引（不提交到 Git）
docs/               # 项目改进记录
```

## 环境要求

- Windows 11
- NVIDIA GPU（本地 CatVTON 引擎已验证 RTX 5060 Laptop 8 GB 显存；仅使用云端百炼引擎可不依赖独立 GPU）
- Python 3.12、Node.js、npm、Git

## 快速开始

### 1. 准备后端环境

```powershell
# 创建并激活虚拟环境（使用 Python 3.12）
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1

# 安装 PyTorch CUDA 与其余依赖
pip install torch torchvision --index-url https://download.pytorch.org/whl/cu128
pip install -r backend\requirements.txt
```

如需下载本地 CatVTON 模型权重，可运行：

```powershell
.\.venv\Scripts\python.exe backend\scripts\download_weights.py
```

并确认 `models\catvton\SCHP\exp-schp-201908301523-atr.pth` 已就绪。

### 2. 配置阿里云百炼 AI 试衣（可选，推荐）

复制项目根目录下的 `.env.example` 为 `.env`（`.env` 已被 `.gitignore` 忽略），填入你的阿里云百炼 API Key：

```dotenv
# 阿里云百炼 AI 试衣（https://bailian.console.aliyun.com/）
DASHSCOPE_API_KEY=你的_DashScope_API_Key
DASHSCOPE_MODEL=qwen-image-3.0
```

保存后后端会自动读取，无需重启服务。

### 3. 启动后端服务

```powershell
.\.venv\Scripts\uvicorn.exe app.main:app --app-dir backend --host 0.0.0.0 --port 8000
```

主要接口：
- 健康检查：`GET http://localhost:8000/health`
- 拍照画质增强：`POST http://localhost:8000/enhance`（表单字段：`image`）
- 商品目录管理：`GET/POST /garments`、`PATCH/DELETE /garments/{id}`、`GET /garments/files/{filename}`
- 虚拟试衣：`POST http://localhost:8000/tryon`（表单字段：`person_image`、`garment_image`、`mask_type`、`engine`，其中 `engine` 支持 `dashscope` / `dashscope_pro` / `catvton`）

### 4. 启动前端界面

```powershell
cd frontend
npm install
npm run dev
```

- 顾客试衣镜端：`http://localhost:5173/`（门店设置默认密码：`1`）
- 商户商品管理后台：`http://localhost:5173/merchant`

如需指定后端地址，可在 `frontend/.env` 中配置 `VITE_API_BASE=http://localhost:8000`。

## 测试与校验

```powershell
# 后端单元与 API 测试（Mock 模型推理）
.\.venv\Scripts\python.exe -m unittest discover -s backend/tests -v

# 前端 Lint 与生产构建检查
cd frontend
npm run lint
npm run build
```

## 文档与许可说明

- 近期改动与测试记录见 [docs/IMPROVEMENT_REPORT.md](docs/IMPROVEMENT_REPORT.md)。
- `backend/app/vton/` 下的 CatVTON 推理代码与权重遵循 **CC BY-NC-SA 4.0**（仅限非商业学习、研究与作品集展示），详见 [backend/app/vton/NOTICE.md](backend/app/vton/NOTICE.md)。
