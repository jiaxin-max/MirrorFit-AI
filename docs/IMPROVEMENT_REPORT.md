# MirrorFit AI 项目改进总结报告

## 一、核心升级概览

本项目围绕 **商场竖屏大屏顾客端重设计、商户商品管理后台与自动同步、物理竖装摄像头支持、本地 CatVTON 试穿质量优化、阿里云百炼云端双引擎接入以及代码清理与测试覆盖** 完成了多轮完整升级。

---

## 二、具体改动清单

### 1. 顾客端浅色轻奢重设计与竖屏体验优化
- 重构 [frontend/index.html](file:///d:/MirrorFit%20AI/frontend/index.html)、[frontend/src/index.css](file:///d:/MirrorFit%20AI/frontend/src/index.css)、[frontend/src/App.tsx](file:///d:/MirrorFit%20AI/frontend/src/App.tsx) 与 [frontend/src/App.css](file:///d:/MirrorFit%20AI/frontend/src/App.css)：
  - 全面重构为暖米白/瓷白轻奢试衣镜视觉体系，面向商场普通逛街顾客去技术化，保留「镜前拍照 → 挑选款式 → 试穿效果」清晰三步流程；
  - 移除 4 张内置示例服装图片（`frontend/public/garments/`）以及顾客端的服装上传/编辑/删除入口，顾客端专注浏览与试穿门店商品；
  - 挑选款式页取消冗余的手动「试穿部位」切换，选中商品后自动按商品品类匹配 `上装`、`下装` 或 `全身/套装/连衣裙`，并支持纵向顺滑滚动卡片网格（修复竖屏窄高视口下卡片被挤压折叠的问题）；
  - 为各阶段切换、快门倒计时、加载等待卡片以及结果页「对比原图」加入平滑过渡动效（点击「对比原图」动态平滑展开拍摄原图并排对比）；
  - 结果图上方新增文字提示 `部分场景下模型推理可能失误，模型准确率0.857`，下方新增 `内容由AI生成，请注意甄别`；
  - 支持物理竖装摄像头画面旋转（`0° / 90° / 180° / 270°` 并记忆设置），采用隐藏 `<video>` + `<canvas>` 逐帧绘制彻底解决 Windows 浏览器 CSS 旋转 `<video>` 在 `90°/270°` 下黑屏的问题。

### 2. 门店设备设置安全锁（页面内置触控数字键盘）
- 更新 [frontend/src/App.tsx](file:///d:/MirrorFit%20AI/frontend/src/App.tsx) 与 [frontend/src/App.css](file:///d:/MirrorFit%20AI/frontend/src/App.css)：
  - 将摄像头切换、物理画面旋转、试衣引擎切换、全屏模式与商户后台入口统一收纳至右上角「门店设备设置」弹窗；
  - 点击设置先弹出无物理键盘依赖的**页面内置触控数字键盘**（`0–9`、`清空`、`退格`、`确定`，默认密码 `1`），防止顾客在商场大屏误改设备配置；
  - 试衣引擎选项选中后明确展示「当前选择」文字标记，避免仅靠高亮难以辨认。

### 3. 商户商品管理后台与实时自动同步
- 新增 [frontend/src/RootRouter.tsx](file:///d:/MirrorFit%20AI/frontend/src/RootRouter.tsx)、[frontend/src/garmentTypes.ts](file:///d:/MirrorFit%20AI/frontend/src/garmentTypes.ts)、[frontend/src/MerchantApp.tsx](file:///d:/MirrorFit%20AI/frontend/src/MerchantApp.tsx) 与 [frontend/src/MerchantApp.css](file:///d:/MirrorFit%20AI/frontend/src/MerchantApp.css)：
  - 独立商户后台路由 `/merchant`（兼容 `#/merchant`），支持商品上传预览、品类设置（`上装` / `下装` / `全身/套装/连衣裙`）、按品类与关键词筛选、在线编辑与删除；
  - 支持预设标签（`新品`、`热销`、`店长推荐`、`折扣` 等）与自定义标签，支持设置原价、折后价、快捷折扣换算、自定义折扣标签与折扣活动时间；
  - 商户端每次新增/编辑/删除通过 `BroadcastChannel` 广播，配合顾客端窗口聚焦监听与 5 秒版本号轮询实现商品与促销信息自动同步。
- 扩展 [backend/app/wardrobe.py](file:///d:/MirrorFit%20AI/backend/app/wardrobe.py)、[backend/app/main.py](file:///d:/MirrorFit%20AI/backend/app/main.py) 与 [backend/tests/test_wardrobe.py](file:///d:/MirrorFit%20AI/backend/tests/test_wardrobe.py)：
  - 本地商品库持久化存储至 `data/garments/`（图片 + `index.json`，已在 `.gitignore` 排除），扩展 `tags`、`original_price`、`sale_price`、`discount_label`、`discount_period` 及递增同步 `version` 字段；
  - 自动纠正 EXIF 旋转并将透明 PNG 铺白底，提供完整 `GET/POST /garments`、`PATCH/DELETE /garments/{id}`、`GET /garments/files/{filename}` 接口。

### 4. 阿里云百炼新一代试衣引擎（云端）
- 新增 [backend/app/dashscope_engine.py](file:///d:/MirrorFit%20AI/backend/app/dashscope_engine.py) 与 [backend/app/config.py](file:///d:/MirrorFit%20AI/backend/app/config.py)：
  - 接入阿里云百炼官方新一代多图图像编辑模型 **`qwen-image-3.0`**（支持配置为 `qwen-image-3.0-pro`），调用 `/api/v1/services/aigc/multimodal-generation/generation`；
  - 人物图与去白边服装图采用 Base64 直传，自动按拍摄原图比例计算合法输出分辨率（如 `9:16` 竖屏输出 `720*1280`），强化防原衣文字/印花透传提示词与反向提示词；
  - 兼容读取系统环境变量及项目根目录 `.env`（支持 UTF-8 / UTF-8-BOM / GBK 编码），修改 Key 无需重启服务。

### 5. 本地 CatVTON 推理与画质优化
- **双模型 SCHP 联合掩码**（[backend/app/vton/masking.py](file:///d:/MirrorFit%20AI/backend/app/vton/masking.py)、[backend/app/vton/model/SCHP/__init__.py](file:///d:/MirrorFit%20AI/backend/app/vton/model/SCHP/__init__.py)）：
  - 修复 PIL 输入的 RGB→BGR 转换与 `torch.no_grad()` 推理；
  - 联合加载 `SCHP-ATR` + `SCHP-LIP`（支持外套 `Coat`、连体衣 `Jumpsuits`），将手臂/腿部纳入对应重绘区，收紧外扩幅度贴合真实肩宽与衣袖轮廓；
  - 使用精确的 `LIP Face` 做人脸二次扣回保护，并移除 `Bag` 保护以防胸前印花/字母被误判成胸包在掩码中间挖洞。
- **竖屏不裁切、服装去白边与羽化回贴**（[backend/app/vton_engine.py](file:///d:/MirrorFit%20AI/backend/app/vton_engine.py)、[backend/app/vton/model/pipeline.py](file:///d:/MirrorFit%20AI/backend/app/vton/model/pipeline.py)）：
  - 新增 `prepare_person_canvas`（竖屏左右补边推理后裁回原比例）、`trim_garment_margins`（自动裁去白边）与 `blend_with_feathered_mask`（羽化融合保留掩码外清晰度）；
  - 优先离线加载本地 `models/sd-vae-ft-mse`，增加 `threading.Lock` 防止 8 GB 显存并发 OOM，推理步数提升至 40 步。

### 6. 冗余文件清理与测试覆盖
- 清理 `frontend/public/garments/` 示例服装图、`frontend/README.md` 模板说明、`backend/scripts/spike_schp_mask.py` 早期冒烟脚本、旧测试目录 `data/input/` 与 `data/output/`，以及遗留的 `.codeartsdoer/` 与 `.security/` 目录；
- 更新 [README.md](file:///d:/MirrorFit%20AI/README.md) 与 [.gitignore](file:///d:/MirrorFit%20AI/.gitignore)；
- 后端单元测试与 API 测试（[test_api.py](file:///d:/MirrorFit%20AI/backend/tests/test_api.py)、[test_dashscope_engine.py](file:///d:/MirrorFit%20AI/backend/tests/test_dashscope_engine.py)、[test_vton_units.py](file:///d:/MirrorFit%20AI/backend/tests/test_vton_units.py)、[test_wardrobe.py](file:///d:/MirrorFit%20AI/backend/tests/test_wardrobe.py)）以及前端 `oxlint` 与 `tsc -b && vite build` 均验证通过。
