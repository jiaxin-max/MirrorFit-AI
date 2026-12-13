# MirrorFit AI 项目改进总结报告

## 一、本次改进概述

围绕 **MirrorFit AI** 当前的后端推理稳定性、工程化配置、前端试衣交互与自动化测试覆盖四个方面进行了系统性排查与改进。

---

## 二、具体完成的工作

### 1. 后端推理修复与接口健壮性提升

- **修复 SCHP 人体解析色彩通道与梯度开销**（`backend/app/vton/model/SCHP/__init__.py`）
  - 在 `SCHP.preprocess` 处理 `PIL.Image.Image` 时，显式执行 `cv2.cvtColor(np.array(image.convert("RGB")), cv2.COLOR_RGB2BGR)`，使其与 `cv2.imread` 及 BGR 均值配置 `mean=[0.406, 0.456, 0.485]` 保持一致。
  - 在 `SCHP.__call__` 的 `self.model(image)` 前向推理外层包裹 `with torch.no_grad():`，避免推理阶段保留不必要的梯度图与显存开销。
- **支持本地离线加载 VAE 权重**（`backend/app/vton/model/pipeline.py`、`backend/app/vton_engine.py`）
  - `CatVTONPipeline.__init__` 新增 `vae_ckpt` 参数（默认自动探测同级目录 `sd-vae-ft-mse`，存在则优先使用本地权重，否则回退到 `"stabilityai/sd-vae-ft-mse"`）。
  - `VtonEngine.load` 主动传入本地 `models/sd-vae-ft-mse` 路径（若存在）。
- **修复包导入顺序依赖与硬编码路径**（`backend/app/vton/__init__.py`、`backend/app/vton_engine.py`、`backend/app/vton/masking.py`）
  - 在 `backend/app/vton/__init__.py` 中确保将 `vton/` 目录加入 `sys.path`，消除因导入顺序不同导致的 `ModuleNotFoundError: No module named 'model'`。
  - `VtonEngine` 改用基于 `Path(__file__).resolve().parents[2]` 的相对路径定位 `models/`，移除硬编码 `d:/MirrorFit AI/models`（仍保留 `MIRRORFIT_MODELS_DIR` 环境变量覆盖）。
- **增加 GPU 推理并发锁与输入校验**（`backend/app/vton_engine.py`、`backend/app/main.py`）
  - 在 `VtonEngine` 中引入 `threading.Lock()`（`self._lock`）和 `is_loaded` 属性，使模型加载与推理串行执行，防止多请求并发触发 8 GB 显存 OOM。
  - 在 `masking.py` 定义 `VALID_MASK_TYPES = ("upper", "lower", "overall")`，在 `VtonEngine.run` 与 FastAPI `POST /tryon` 中校验 `mask_type`（非法值返回 HTTP 400）。
  - 在 `main.py` 读取上传图片时使用 `ImageOps.exif_transpose(...)` 自动纠正手机等设备拍摄图片的 EXIF 旋转方向；`/health` 返回 `{"status": "ok", "model_loaded": engine.is_loaded}`。

### 2. 工程配置、脚本与文档完善

- **补全后端依赖清单**（`backend/requirements.txt`）
  - 补充 `pillow`、`numpy`、`opencv-python`、`scipy`、`tqdm`、`huggingface-hub`、`safetensors`、`accelerate`、`diffusers`、`transformers` 等实际运行依赖，并注明 PyTorch CUDA 安装指引。
- **清理权重下载与冒烟脚本**（`backend/scripts/download_weights.py`、`backend/scripts/spike_catvton.py`、`backend/scripts/spike_schp_mask.py`）
  - 移除已废弃的 `timbrooks/instruct-pix2pix` 与 `zhengchong/CatVTON-MaskFree` 下载项，改用相对项目根目录定位 `models/`，并增加 `SCHP` 权重存在性提示。
  - 将 `spike_catvton.py` 和 `spike_schp_mask.py` 中的硬编码路径替换为基于 `Path(__file__).resolve().parents[2]` 的相对路径。
- **更新项目说明文档**（`README.md`）
  - 同步更新当前技术栈、目录结构、Python 3.12 + CUDA 环境搭建步骤、前后端启动命令与 `/health`、`/tryon` 接口说明。

### 3. 前端交互与大屏试衣体验升级

- **试衣部位选择（`mask_type` 对齐）**（`frontend/src/App.tsx`、`frontend/src/App.css`）
  - 在选衣界面顶部新增「上装 / 下装 / 全身/连衣裙」切换按钮（对应 `upper` / `lower` / `overall`），并在请求 `/tryon` 时随表单一并提交。
- **3:4 试衣区域引导与倒计时拍照**（`frontend/src/App.tsx`、`frontend/src/App.css`）
  - 在实时摄像头画面上叠加 3:4 虚线构图引导框，提示站位范围，减少横屏 16:9 采集被后端 `768×1024` 居中裁剪裁出画面的情况。
  - 新增「3 秒倒计时拍照」与大屏倒计时数字提示（支持随时取消），保留「立即拍照」。
- **请求取消、超时与错误提示优化**（`frontend/src/App.tsx`）
  - 通过 `import.meta.env.VITE_API_BASE` 支持可配置的后端地址（默认 `http://localhost:8000`）。
  - 使用 `AbortController` 支持生成中「取消生成」及 120 秒超时保护，并在接口报错时解析后端返回的 `detail` 信息。
- **结果对比与图片保存**（`frontend/src/App.tsx`、`frontend/src/App.css`）
  - 在试穿结果页新增「对比原图 / 仅看结果」切换与「保存结果」下载按钮（导出 PNG）。

### 4. 自动化测试补充

- 新增 FastAPI 接口测试（`backend/tests/test_api.py`，5 个用例，Mock `VtonEngine.load` 与 `VtonEngine.run`）：
  - `/health` 状态与 `model_loaded` 字段校验
  - 非法 `mask_type` 返回 400
  - 空图片字节返回 400
  - 损坏图片字节返回 400
  - `/tryon` 正常返回 Base64 PNG 并正确透传 `mask_type`
- 新增推理单元与掩码测试（`backend/tests/test_vton_units.py`，5 个用例，使用 Mock 权重/流水线）：
  - `VtonEngine.run` 拒绝非法 `mask_type`
  - `VtonEngine` 多线程并发调用串行互斥验证
  - `SCHP.preprocess` 验证 PIL RGB 转 BGR 通道顺序
  - `SCHP.__call__` 验证推理在 `no_grad` 下运行
  - `SCHPMasker` 全背景解析结果回退掩码生成验证

---

## 三、验证结果

| 检查项 | 执行范围与说明 | 结果 |
|---|---|---|
| 前端 Lint（`npm run lint` / `oxlint`） | `frontend/` 全部源码（3 个文件，116 条规则） | 通过（0 warnings, 0 errors） |
| 前端类型检查与打包（`npm run build` / `tsc -b && vite build`） | `frontend/` 生产构建 | 通过 |
| 后端脚本语法检查（`python -m py_compile`） | `download_weights.py`、`spike_catvton.py`、`spike_schp_mask.py` | 通过 |
| 后端单测与 API 测试（`unittest discover -s backend/tests -v`） | 10 个测试（Mock 模型与推理流水线，在沙盒外执行以支持 Windows `TestClient` 事件循环） | 全部通过（10/10，耗时 0.282s） |

> 注：本次未重新在真实 GPU 上启动完整 `CatVTON` + `SCHP` 端到端推理；涉及 GPU 显存与实际视觉生成效果的验证建议在本地启动服务后做一次实拍联调。

---

## 四、后续建议

1. 启动本地前后端进行一次真实摄像头实拍 + 上装/下装/全身试穿的 GPU 端到端验证，观察 `SCHP` 修复 BGR 通道后的抠图与换装边缘效果。
2. 如后续希望进一步保留人脸与背景原始细节，可在确认边缘羽化效果后，评估引入 `backend/app/vton/utils.py` 中的 `repaint_result`（配合软掩码羽化）。
3. 清理 Git 工作区状态时，确认根目录已删除文档（如 `MirrorFit_AI_Handoff.md`、`MirrorFit_AI_Project_Plan.md`）是否需要一并提交。
