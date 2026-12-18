"""MirrorFit AI 后端服务。

提供健康检查、商品目录管理和虚拟试衣接口，支持阿里云百炼 3.0 / 3.0 Pro 与本地 CatVTON 三引擎切换。
"""

import base64
import io
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from PIL import Image, ImageOps
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from app.dashscope_engine import DashScopeVtonEngine
from app.image_enhance import enhance_portrait_photo
from app.vton_engine import VALID_MASK_TYPES, VtonEngine
from app.wardrobe import WardrobeStore

VALID_ENGINES = ("dashscope", "dashscope_pro", "catvton")

engine = VtonEngine()
dashscope_engine = DashScopeVtonEngine()
wardrobe = WardrobeStore()


class GarmentUpdateRequest(BaseModel):
    name: str | None = None
    mask_type: str | None = None
    tags: list[str] | None = None
    original_price: float | None = None
    sale_price: float | None = None
    discount_label: str | None = None
    discount_period: str | None = None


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
                "label": "阿里云百炼 3.0",
            },
            "dashscope_pro": {
                "available": dashscope_ready,
                "model": dashscope_engine.pro_model,
                "label": "阿里云百炼 3.0 Pro",
            },
            "catvton": {
                "available": True,
                "loaded": engine.is_loaded,
                "label": "CatVTON（本地 GPU）",
            },
        },
    }


@app.get("/garments")
def list_garments() -> dict:
    """获取本地持久化衣柜中的所有服装（含同步版本号）。"""
    return {"items": wardrobe.list_items(), "version": wardrobe.version}


@app.post("/garments")
async def upload_garment(
    image: UploadFile = File(...),
    name: str = Form(""),
    mask_type: str = Form("upper"),
    tags: str = Form("[]"),
    original_price: str = Form(""),
    sale_price: str = Form(""),
    discount_label: str = Form(""),
    discount_period: str = Form(""),
) -> dict:
    """商户端上传并持久化保存一件服装（含标签与价格折扣信息）。"""
    raw = await image.read()
    display_name = name.strip() or (image.filename or "未命名服装")
    try:
        item = wardrobe.add_item(
            raw,
            name=display_name,
            mask_type=mask_type,
            tags=tags,
            original_price=original_price,
            sale_price=sale_price,
            discount_label=discount_label,
            discount_period=discount_period,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"item": item, "version": wardrobe.version}


@app.patch("/garments/{garment_id}")
def update_garment(garment_id: str, body: GarmentUpdateRequest) -> dict:
    """商户端修改服装名称、适用部位、自定义标签及价格折扣信息。"""
    try:
        item = wardrobe.update_item(
            garment_id,
            name=body.name,
            mask_type=body.mask_type,
            tags=body.tags,
            original_price=body.original_price,
            sale_price=body.sale_price,
            discount_label=body.discount_label,
            discount_period=body.discount_period,
            fields_set=set(body.model_fields_set),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if item is None:
        raise HTTPException(status_code=404, detail="服装不存在")
    return {"item": item, "version": wardrobe.version}


@app.delete("/garments/{garment_id}")
def delete_garment(garment_id: str) -> dict:
    """商户端删除一件服装。"""
    if not wardrobe.delete_item(garment_id):
        raise HTTPException(status_code=404, detail="服装不存在")
    return {"deleted": True, "id": garment_id, "version": wardrobe.version}


@app.get("/garments/files/{filename}")
def get_garment_file(filename: str) -> FileResponse:
    """返回本地衣柜中保存的服装图片文件。"""
    path = wardrobe.resolve_file(filename)
    if path is None:
        raise HTTPException(status_code=404, detail="服装图片不存在")
    return FileResponse(path, media_type="image/jpeg")


@app.post("/enhance")
async def enhance_photo(image: UploadFile = File(...)) -> dict:
    """摄像头拍照后画质增强：柔和白平衡 + 保边降噪 + 自适应亮度与轻度锐化。"""
    raw = await image.read()
    if not raw:
        raise HTTPException(status_code=400, detail="待增强图片为空")

    try:
        pil_img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"图片解析失败：{exc}") from exc

    try:
        enhanced = await run_in_threadpool(enhance_portrait_photo, pil_img)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"画质增强失败：{exc}") from exc

    buf = io.BytesIO()
    enhanced.save(buf, format="JPEG", quality=93)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return {"enhanced_image": f"data:image/jpeg;base64,{b64}"}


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

    if tryon_engine in ("dashscope", "dashscope_pro") and not dashscope_engine.is_configured:
        raise HTTPException(
            status_code=400,
            detail="阿里云百炼引擎尚未配置 DASHSCOPE_API_KEY，请在项目根目录 .env 文件中填入后重试。",
        )

    try:
        if tryon_engine == "dashscope":
            result = await run_in_threadpool(dashscope_engine.run, person, cloth, mask_type)
        elif tryon_engine == "dashscope_pro":
            result = await run_in_threadpool(
                dashscope_engine.run, person, cloth, mask_type, dashscope_engine.pro_model
            )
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
