"""MirrorFit AI 后端服务。

提供健康检查和虚拟试衣接口，支持阿里云百炼 AI 试衣与本地 CatVTON 双引擎切换。
"""

import base64
import io
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image, ImageOps
from starlette.concurrency import run_in_threadpool

from app.dashscope_engine import DashScopeVtonEngine
from app.vton_engine import VALID_MASK_TYPES, VtonEngine

VALID_ENGINES = ("dashscope", "catvton")

engine = VtonEngine()
dashscope_engine = DashScopeVtonEngine()


@asynccontextmanager
async def lifespan(app: FastAPI):
    if os.environ.get("MIRRORFIT_SKIP_LOCAL_LOAD", "").strip().lower() not in ("1", "true", "yes"):
        engine.load()
    yield


app = FastAPI(title="MirrorFit AI Backend", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health() -> dict:
    dashscope_ready = dashscope_engine.is_configured
    return {
        "status": "ok",
        "model_loaded": engine.is_loaded,
        "default_engine": "dashscope" if dashscope_ready else "catvton",
        "engines": {
            "dashscope": {
                "available": dashscope_ready,
                "model": dashscope_engine.model,
                "label": "阿里云百炼 AI 试衣",
            },
            "catvton": {
                "available": True,
                "loaded": engine.is_loaded,
                "label": "CatVTON（本地 GPU）",
            },
        },
    }


@app.post("/tryon")
async def tryon(
    person_image: UploadFile = File(...),
    garment_image: UploadFile = File(...),
    mask_type: str = Form("upper"),
    tryon_engine: str = Form("catvton", alias="engine"),
) -> dict:
    """虚拟试衣：接收人物图和服装图，按选定引擎返回生成结果（base64 PNG）。"""
    if mask_type not in VALID_MASK_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"不支持的 mask_type: {mask_type}，可选值：{', '.join(VALID_MASK_TYPES)}",
        )
    if tryon_engine not in VALID_ENGINES:
        raise HTTPException(
            status_code=400,
            detail=f"不支持的 engine: {tryon_engine}，可选值：{', '.join(VALID_ENGINES)}",
        )

    person_bytes = await person_image.read()
    garment_bytes = await garment_image.read()

    if not person_bytes:
        raise HTTPException(status_code=400, detail="人物图片为空")
    if not garment_bytes:
        raise HTTPException(status_code=400, detail="服装图片为空")

    try:
        person = ImageOps.exif_transpose(Image.open(io.BytesIO(person_bytes))).convert("RGB")
        cloth = ImageOps.exif_transpose(Image.open(io.BytesIO(garment_bytes))).convert("RGB")
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"图片解析失败：{exc}") from exc

    if tryon_engine == "dashscope" and not dashscope_engine.is_configured:
        raise HTTPException(
            status_code=400,
            detail="阿里云百炼引擎尚未配置 DASHSCOPE_API_KEY，请在项目根目录 .env 文件中填入后重试。",
        )

    try:
        if tryon_engine == "dashscope":
            result = await run_in_threadpool(dashscope_engine.run, person, cloth, mask_type)
        else:
            result = await run_in_threadpool(engine.run, person, cloth, mask_type)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"试穿生成失败：{exc}") from exc

    buf = io.BytesIO()
    result.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    return {
        "result_image": f"data:image/png;base64,{b64}",
        "mock": False,
        "engine": tryon_engine,
    }
