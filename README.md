# MirrorFit AI

AI 智能试衣镜（虚拟试衣）本地原型应用。

## 简介

浏览器摄像头实时镜像预览 & 拍照 → 选择或上传服装图片 → 后端通过 SCHP 人体解析生成服装掩码 + CatVTON 虚拟试衣模型生成换装结果 → 大屏展示试穿效果。

第一版聚焦「拍照后单张生成」的完整闭环，不做实时视频逐帧换装。

## 功能特性

- **实时镜像镜面预览**：基于浏览器 `getUserMedia` + Canvas 实时镜像展示，支持多摄像头切换、物理竖装摄像头画面旋转（`0° / 90° / 180° / 270°` 并记忆设置）、立即拍照与 3 秒倒计时拍照。
- **双引擎自由切换**：
  - **阿里云百炼 AI 试衣（云端，推荐）**：调用通义千问图像编辑模型 `qwen-image-3.0`（支持切换 `qwen-image-3.0-pro`），人物图与去白边服装图直传生成，颜色、长短袖版型、男女体型与室内光影还原度高，国内直连无需代理。
  - **CatVTON（本地 8 GB GPU 离线）**：基于 `SCHP-ATR + SCHP-LIP` 双模型联合掩码 + CatVTON（`bf16` + TF32）+ 羽化原图回贴，支持竖屏补边不裁切与服装图去白边。
- **本地持久化电子衣柜**：上传的服装会自动保存到 `data/garments/`（已被 `.gitignore` 排除），刷新页面或重启服务不丢失；支持重命名、设置默认试衣部位（选中服装时自动联动）、按部位筛选与删除。
- **多部位虚拟试衣**：支持选择试衣部位（上装 `upper` / 下装 `lower` / 全身 `overall`），内置示例服装并支持管理个人衣柜。
- **大屏友好结果展示**：支持试穿结果与原图 1:1 对比、一键下载 PNG 结果、换衣重试以及超时/手动取消生成。

## 技术栈

- **前端**：React 19 + Vite + TypeScript
- **后端**：Python 3.12 + FastAPI + Uvicorn
- **AI 推理**：PyTorch + Diffusers + Transformers + OpenCV + SCHP + CatVTON（`stable-diffusion-inpainting` + `mix-48k-1024`）

## 目录结构

```text
frontend/           # React 前端应用
backend/
  app/              # FastAPI 服务与 VtonEngine / CatVTON / SCHP 推理模块
  scripts/          # 权重下载与推理冒烟脚本
  tests/            # 后端接口与掩码单元测试
models/             # 本地模型权重（不提交到 Git）
data/               # 测试输入 / 生成结果（不提交到 Git）
docs/               # 项目文档与改进记录
```

## 环境要求

- Windows 11
- NVIDIA GPU（已验证 RTX 5060 Laptop 8 GB 显存）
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

如需下载模型权重，可运行：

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

保存后后端会自动读取，无需重启服务；前端选衣页即可直接切换到 **阿里云百炼**。

### 3. 启动后端服务

```powershell
.\.venv\Scripts\uvicorn.exe app.main:app --app-dir backend --host 0.0.0.0 --port 8000
```

- 健康检查：`GET http://localhost:8000/health`（返回服务状态、本地模型加载状态与各引擎可用性）
- 本地衣柜：`GET/POST /garments`、`PATCH/DELETE /garments/{id}`、`GET /garments/files/{filename}`
- 虚拟试衣：`POST http://localhost:8000/tryon`（表单字段：`person_image`、`garment_image`、`mask_type`、`engine`，其中 `engine` 支持 `dashscope` / `catvton`）

### 4. 启动前端界面

```powershell
cd frontend
npm install
npm run dev
```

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
