"""MirrorFit AI 后端服务。

阶段 M4：提供健康检查和虚拟试衣接口骨架。
/tryon 目前返回模拟结果（回显人物图片），真实 AI 换装将在 M5 接入。
"""

import base64

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

app = FastAPI(title="MirrorFit AI Backend")

# 开发阶段放开跨域；部署时应收紧为前端实际域名。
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
) -> dict:
    """虚拟试衣接口。当前为模拟实现：回显人物图片作为结果。"""
    person = await person_image.read()
    garment = await garment_image.read()

    if not person:
        raise HTTPException(status_code=400, detail="人物图片为空")
    if not garment:
        raise HTTPException(status_code=400, detail="服装图片为空")

    mime = person_image.content_type or "image/jpeg"
    if not mime.startswith("image/"):
        mime = "image/jpeg"

    result_b64 = base64.b64encode(person).decode("ascii")

    return {
        "result_image": f"data:{mime};base64,{result_b64}",
        "mock": True,
        "message": "模拟结果（AI 换装尚未接入）",
    }
