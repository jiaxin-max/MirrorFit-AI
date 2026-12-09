"""MirrorFit AI 后端服务。

提供健康检查和虚拟试衣接口。模型在服务启动时加载。
"""

import base64
import io
from contextlib import asynccontextmanager

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image
from starlette.concurrency import run_in_threadpool

from app.vton_engine import VtonEngine

engine = VtonEngine()


@asynccontextmanager
async def lifespan(app: FastAPI):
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
    return {"status": "ok"}


@app.post("/tryon")
async def tryon(
    person_image: UploadFile = File(...),
    garment_image: UploadFile = File(...),
    mask_type: str = Form("upper"),
) -> dict:
    """虚拟试衣：接收人物图和服装图，返回生成结果（base64 PNG）。"""
    person_bytes = await person_image.read()
    garment_bytes = await garment_image.read()

    if not person_bytes:
        raise HTTPException(status_code=400, detail="人物图片为空")
    if not garment_bytes:
        raise HTTPException(status_code=400, detail="服装图片为空")

    try:
        person = Image.open(io.BytesIO(person_bytes)).convert("RGB")
        cloth = Image.open(io.BytesIO(garment_bytes)).convert("RGB")
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"图片解析失败：{exc}") from exc

    try:
        result = await run_in_threadpool(engine.run, person, cloth, mask_type)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"试穿生成失败：{exc}") from exc

    buf = io.BytesIO()
    result.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    return {
        "result_image": f"data:image/png;base64,{b64}",
        "mock": False,
    }
