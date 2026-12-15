# MirrorFit AI 项目改进总结报告

## 一、核心升级概览

本项目围绕 **物理竖装摄像头支持、本地 CatVTON 试穿质量修复、阿里云百炼云端双引擎接入以及代码清理与测试覆盖** 完成了两轮完整升级。

---

## 二、具体改动清单

### 1. 阿里云百炼新一代试衣引擎（云端）
- 新增 [backend/app/dashscope_engine.py](file:///d:/MirrorFit%20AI/backend/app/dashscope_engine.py) 与 [backend/app/config.py](file:///d:/MirrorFit%20AI/backend/app/config.py)：
  - 接入阿里云百炼官方新一代多图图像编辑模型 **`qwen-image-3.0`**（支持配置为 `qwen-image-3.0-pro`），调用 `/api/v1/services/aigc/multimodal-generation/generation`；
  - 人物图与去白边服装图采用 Base64 直传，自动按拍摄原图比例计算合法输出分辨率（如 `9:16` 竖屏输出 `720*1280`），配合中文试衣指令保留人物五官、性别、体型、背景以及服装真实颜色与长短袖版型；
  - 兼容读取系统环境变量及项目根目录 `.env`（支持 UTF-8 / UTF-8-BOM / GBK 编码），修改 Key 无需重启服务。
- 更新 [backend/app/main.py](file:///d:/MirrorFit%20AI/backend/app/main.py)：支持 `engine=dashscope`（阿里云百炼）与 `engine=catvton`（本地 GPU）双引擎按请求动态切换，`/health` 返回各引擎可用状态。
- 新增 [.env.example](file:///d:/MirrorFit%20AI/.env.example) 配置模板并在 [.gitignore](file:///d:/MirrorFit%20AI/.gitignore) 中放行（`.env` 仍严格忽略）。

### 2. 本地 CatVTON 推理与画质优化
- **双模型 SCHP 联合掩码**（[backend/app/vton/masking.py](file:///d:/MirrorFit%20AI/backend/app/vton/masking.py)、[backend/app/vton/model/SCHP/__init__.py](file:///d:/MirrorFit%20AI/backend/app/vton/model/SCHP/__init__.py)）：
  - 修复 PIL 输入的 RGB→BGR 转换与 `torch.no_grad()` 推理；
  - 联合加载 `SCHP-ATR` + `SCHP-LIP`（支持外套 `Coat`、连体衣 `Jumpsuits`），将手臂/腿部纳入对应重绘区，并收紧外扩幅度贴合真实肩宽与衣袖轮廓；
  - 使用精确的 `LIP Face` 做人脸二次扣回保护（避免 `ATR Face` 误将脖子/锁骨标为人脸挖空领口），同时保护头发、帽子及非目标部位。
- **竖屏不裁切、服装去白边与羽化回贴**（[backend/app/vton_engine.py](file:///d:/MirrorFit%20AI/backend/app/vton_engine.py)、[backend/app/vton/model/pipeline.py](file:///d:/MirrorFit%20AI/backend/app/vton/model/pipeline.py)）：
  - 新增 `prepare_person_canvas`：竖屏照片采用左右补边进入 `768×1024` 推理并在输出时裁回原比例，完整保留头、腰与整条长袖到袖口；
  - 新增 `trim_garment_margins`：自动裁掉服装图四周过大纯白留白边；
  - 新增 `blend_with_feathered_mask`：羽化融合掩码边缘，掩码外人脸与背景 100% 保持拍摄原图清晰度；
  - 优先离线加载本地 `models/sd-vae-ft-mse`，增加 `threading.Lock` 防止 8 GB 显存并发 OOM，推理步数提升至 40 步。

### 3. 前端竖屏摄像头适配与交互升级
- 更新 [frontend/src/App.tsx](file:///d:/MirrorFit%20AI/frontend/src/App.tsx) 与 [frontend/src/App.css](file:///d:/MirrorFit%20AI/frontend/src/App.css)：
  - 支持物理竖装摄像头画面旋转（`0° / 90° / 180° / 270°`，自动持久化到 `localStorage`），实时预览改为隐藏 `<video>` + `<canvas>` 逐帧绘制，彻底解决 Windows 浏览器 CSS 旋转 `<video>` 在 `90°/270°` 下黑屏的问题；
  - 新增「阿里云百炼 / CatVTON 本地」引擎切换与「上装 / 下装 / 全身」部位选择；
  - 支持 3 秒倒计时拍照、请求超时与手动取消（`AbortController`）、结果页「对比原图」与 PNG 一键下载；
  - 清理已废弃的 `resultMock` / `.mock-badge` 代码。

### 4. 本地持久化电子衣柜与竖屏大屏优化
- **本地电子衣柜**（[backend/app/wardrobe.py](file:///d:/MirrorFit%20AI/backend/app/wardrobe.py)、[backend/app/main.py](file:///d:/MirrorFit%20AI/backend/app/main.py)、[backend/tests/test_wardrobe.py](file:///d:/MirrorFit%20AI/backend/tests/test_wardrobe.py)）：
  - 上传服装持久化保存至 `data/garments/`（图片 + `index.json`，已在 `.gitignore` 排除），刷新页面或重启服务不丢失；
  - 自动纠正 EXIF 旋转并将透明 PNG 铺白底，提供 `GET/POST /garments`、`PATCH/DELETE /garments/{id}`、`GET /garments/files/{filename}` 完整 CRUD 接口；
  - 前端支持按「全部 / 我的衣柜 / 上装 / 下装 / 全身」筛选、点击服装自动联动部位、弹窗重命名与改分类、以及确认删除。
- **竖屏大屏专属布局**（[frontend/src/App.tsx](file:///d:/MirrorFit%20AI/frontend/src/App.tsx)、[frontend/src/App.css](file:///d:/MirrorFit%20AI/frontend/src/App.css)）：
  - 针对 `1080×1920` / `720×1280` 竖屏试衣镜重构排版：选衣页改为上下分层（上半区人物照 + 下半区全宽多列衣柜），结果页最大化镜面视野，底部控制栏改为双列等宽网格并放大高分大屏字号与按钮高度；
  - 新增顶部 3 步进度条、一键「全屏 / 退出全屏」按钮以及 `Space` 快捷拍照 / `Esc` 关弹窗快捷键。
- **防原衣字母/印花残留修复**：
  - [backend/app/dashscope_engine.py](file:///d:/MirrorFit%20AI/backend/app/dashscope_engine.py) 强化提示词与反向提示词，禁止原衣文字/印花透传到新服装；
  - [backend/app/vton/masking.py](file:///d:/MirrorFit%20AI/backend/app/vton/masking.py) 移除 `Bag` 保护，防止胸前黑框字母被 `SCHP-ATR` 误判成胸包而在掩码中间挖洞。

### 5. 冗余文件清理与测试覆盖
- 删除废弃的 `backend/scripts/spike_catvton.py`、空占位文件 `backend/.gitkeep` 与 `docs/.gitkeep`、空目录 `frontend/src/assets/`，以及 `data/output/` 下的临时调试产物；
- 完善 [backend/requirements.txt](file:///d:/MirrorFit%20AI/backend/requirements.txt) 与 [README.md](file:///d:/MirrorFit%20AI/README.md)；
- 后端单元测试与 API 测试（[test_api.py](file:///d:/MirrorFit%20AI/backend/tests/test_api.py)、[test_dashscope_engine.py](file:///d:/MirrorFit%20AI/backend/tests/test_dashscope_engine.py)、[test_vton_units.py](file:///d:/MirrorFit%20AI/backend/tests/test_vton_units.py)、[test_wardrobe.py](file:///d:/MirrorFit%20AI/backend/tests/test_wardrobe.py)）共 22 项全部通过。
