# MirrorFit AI

AI 智能试衣镜（虚拟试衣）项目原型。

## 简介

摄像头采集人物画面 → 用户选择服装图片 → AI 虚拟试衣模型生成换装结果 → 大屏展示。

第一版聚焦「拍照后生成」的完整闭环，不做实时视频逐帧换装。

## 技术栈

- 前端：React + Vite + TypeScript
- 后端：Python 3.12 + FastAPI
- 摄像头：浏览器 `getUserMedia`（预览/拍照）；后端 OpenCV 仅做图片预处理
- AI 模型：CatVTON（优先评估，备选 IDM-VTON）

## 目录结构

```text
frontend/   # React 前端
backend/    # FastAPI 后端
models/     # 模型权重（不提交到 Git）
data/       # 测试输入 / 生成结果
docs/       # 文档
```

## 环境要求

- Windows 11
- NVIDIA RTX 5060 Laptop 8GB（或满足模型要求的 GPU）
- Python 3.12、Node.js、npm、Git

## 快速开始

（待补充）

## 状态

阶段 0（环境检查）已完成，正在推进阶段 1。
