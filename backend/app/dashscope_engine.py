"""阿里云百炼（DashScope）AI 试衣引擎（支持 qwen-image-3.0 / qwen-image-3.0-pro）。

通过 `/api/v1/services/aigc/multimodal-generation/generation` 传入人物图、服装图与中文试衣指令，
直接生成高保真试穿图并下载返回 PIL.Image。
"""

import base64
import io

import requests
from PIL import Image

from app.config import get_config_value
from app.vton.masking import VALID_MASK_TYPES
from app.vton_engine import trim_garment_margins

DEFAULT_DASHSCOPE_API_BASE = "https://dashscope.aliyuncs.com"
DEFAULT_DASHSCOPE_MODEL = "qwen-image-3.0"
DEFAULT_DASHSCOPE_PRO_MODEL = "qwen-image-3.0-pro"

MASK_TYPE_PROMPTS = {
    "upper": (
        "将图1中人物身上的上装完全替换为图2中的服装。"
        "必须彻底清除图1原上装上的所有原有字母、文字、Logo、几何线条和印花，严禁将图1原衣服的任何文字或图案残留、叠加到新服装上。"
        "严格保留图1中人物的五官、长相、表情、发型、性别、真实体型肩宽、姿势、手部、下装以及完整背景和拍摄构图不变；"
        "仅保留并高度还原图2服装自身的真实颜色、领口、袖长（若为长袖需自然覆盖至手腕袖口）、条纹、Logo、拉链/纽扣及面料质感，"
        "结合图1光线自然贴合身形与褶皱，输出一张真实自然的单张实拍照片，不要拼接或添加文字边框。"
    ),
    "lower": (
        "将图1中人物身上的下装（裤子或裙子）完全替换为图2中的服装，彻底清除原下装的原有图案与文字。"
        "严格保留图1中人物的五官、发型、性别、体型、上装、鞋子、姿势及完整背景和构图不变；"
        "高度还原图2下装的真实颜色、版型、长度与面料质感，自然融合光线与褶皱，输出单张真实照片。"
    ),
    "overall": (
        "将图1中人物身上的整套服装完全替换为图2中的服装/连衣裙，彻底清除图1原衣服上的所有原有字母、文字、Logo与印花，严禁图案残留。"
        "严格保留图1中人物的五官、长相、表情、发型、性别、真实体型、姿势、手部及完整背景和构图不变；"
        "仅还原图2服装自身的真实颜色、袖长、版型、细节图案与面料质感，自然融合光线与褶皱，输出单张真实照片。"
    ),
}

DEFAULT_NEGATIVE_PROMPT = (
    "原衣服字母残留, 原衣文字, 原衣印花, 图案叠加, 双重图案, 变形, 模糊, 人脸改变, 性别改变, 体型发胖, 裁切, 拼图, 多余文字, 水印, 塑料质感"
)


def _encode_data_uri(image: Image.Image, max_side: int = 1536) -> str:
    rgb = image.convert("RGB")
    w, h = rgb.size
    longest = max(w, h)
    if longest > max_side:
        scale = max_side / longest
        rgb = rgb.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)
    buf = io.BytesIO()
    rgb.save(buf, format="JPEG", quality=92)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/jpeg;base64,{b64}"


def compute_output_size(size: tuple[int, int], target_long_side: int = 1280) -> str:
    """按原图比例计算合法的输出分辨率（宽高均在 [512, 2048] 内且为 16 的倍数）。"""
    w, h = size
    if w <= 0 or h <= 0:
        return "960*1280"
    scale = target_long_side / max(w, h)
    out_w = max(512, min(2048, round(w * scale / 16) * 16))
    out_h = max(512, min(2048, round(h * scale / 16) * 16))
    return f"{out_w}*{out_h}"


class DashScopeVtonEngine:
    def __init__(self, timeout: float = 150.0):
        self.timeout = timeout

    @property
    def api_key(self) -> str:
        return get_config_value("DASHSCOPE_API_KEY")

    @property
    def model(self) -> str:
        val = get_config_value("DASHSCOPE_MODEL", DEFAULT_DASHSCOPE_MODEL) or DEFAULT_DASHSCOPE_MODEL
        # 自动兼容已下线的旧版 aitryon 配置
        if val.startswith("aitryon"):
            return DEFAULT_DASHSCOPE_MODEL
        return val

    @property
    def pro_model(self) -> str:
        val = (
            get_config_value("DASHSCOPE_PRO_MODEL", DEFAULT_DASHSCOPE_PRO_MODEL)
            or DEFAULT_DASHSCOPE_PRO_MODEL
        )
        if val.startswith("aitryon"):
            return DEFAULT_DASHSCOPE_PRO_MODEL
        return val

    @property
    def api_base(self) -> str:
        base = get_config_value("DASHSCOPE_API_BASE", DEFAULT_DASHSCOPE_API_BASE) or DEFAULT_DASHSCOPE_API_BASE
        return base.rstrip("/")

    @property
    def is_configured(self) -> bool:
        return bool(self.api_key)

    def run(
        self,
        person: Image.Image,
        cloth: Image.Image,
        mask_type: str = "upper",
        model: str | None = None,
    ) -> Image.Image:
        if mask_type not in VALID_MASK_TYPES:
            raise ValueError(f"不支持的 mask_type: {mask_type!r}，可选值：{', '.join(VALID_MASK_TYPES)}")

        key = self.api_key
        if not key:
            raise RuntimeError("未配置 DASHSCOPE_API_KEY，请在项目根目录 .env 文件中设置后重试。")

        selected_model = (model or "").strip() or self.model
        person_rgb = person.convert("RGB")
        cloth_trimmed = trim_garment_margins(cloth)
        out_size = compute_output_size(person_rgb.size)

        payload = {
            "model": selected_model,
            "input": {
                "messages": [
                    {
                        "role": "user",
                        "content": [
                            {"image": _encode_data_uri(person_rgb)},
                            {"image": _encode_data_uri(cloth_trimmed)},
                            {"text": MASK_TYPE_PROMPTS[mask_type]},
                        ],
                    }
                ]
            },
            "parameters": {
                "n": 1,
                "size": out_size,
                "negative_prompt": DEFAULT_NEGATIVE_PROMPT,
                "prompt_extend": False,
                "watermark": False,
            },
        }

        url = f"{self.api_base}/api/v1/services/aigc/multimodal-generation/generation"
        try:
            resp = requests.post(
                url,
                headers={
                    "Authorization": f"Bearer {key}",
                    "Content-Type": "application/json",
                },
                json=payload,
                timeout=self.timeout,
            )
        except requests.RequestException as exc:
            raise RuntimeError(f"连接阿里云百炼 API 失败：{exc}") from exc

        if not resp.ok:
            err_msg = resp.text[:400]
            try:
                err_json = resp.json()
                if err_json.get("message"):
                    err_msg = f"{err_json.get('code', '')}: {err_json['message']}".strip(": ")
            except ValueError:
                pass
            raise RuntimeError(f"阿里云百炼生成失败（HTTP {resp.status_code}）：{err_msg}")

        data = resp.json()
        choices = (data.get("output") or {}).get("choices") or []
        image_url = None
        for choice in choices:
            content = (choice.get("message") or {}).get("content") or []
            for item in content:
                if isinstance(item, dict) and item.get("image"):
                    image_url = str(item["image"])
                    break
            if image_url:
                break

        if not image_url:
            raise RuntimeError(f"阿里云百炼未返回生成图片：{resp.text[:300]}")

        try:
            img_resp = requests.get(image_url, timeout=60)
            if not img_resp.ok:
                raise RuntimeError(f"下载百炼试衣结果图失败（HTTP {img_resp.status_code}）")
            return Image.open(io.BytesIO(img_resp.content)).convert("RGB")
        except requests.RequestException as exc:
            raise RuntimeError(f"下载百炼试衣结果图失败：{exc}") from exc
