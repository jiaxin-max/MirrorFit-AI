"""CatVTON 推理引擎：加载模型并执行虚拟试衣。

模型在服务启动时加载一次，之后复用。
"""

import os
import sys
import threading
import time
from pathlib import Path

import cv2
import numpy as np
import torch
from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parents[2]
VTON_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "vton")
if VTON_DIR not in sys.path:
    sys.path.insert(0, VTON_DIR)

from model.pipeline import CatVTONPipeline
from masking import SCHPMasker, VALID_MASK_TYPES
from utils import resize_and_crop, resize_and_padding

MODELS_DIR = os.environ.get("MIRRORFIT_MODELS_DIR", str(PROJECT_ROOT / "models"))


def trim_garment_margins(
    cloth: Image.Image,
    white_thresh: int = 245,
    pad_ratio: float = 0.05,
) -> Image.Image:
    """裁掉服装图四周过大的纯白留白边，避免服装在条件图中占比过小导致颜色和细节丢失。"""
    rgb = cloth.convert("RGB")
    arr = np.asarray(rgb)
    non_white = np.any(arr < white_thresh, axis=2)
    ys, xs = np.where(non_white)
    if len(xs) == 0 or len(ys) == 0:
        return rgb

    h, w = arr.shape[:2]
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    fg_ratio = ((x1 - x0) * (y1 - y0)) / max(1, w * h)
    if fg_ratio > 0.85:
        return rgb

    pad_x = int((x1 - x0) * pad_ratio)
    pad_y = int((y1 - y0) * pad_ratio)
    x0 = max(0, x0 - pad_x)
    y0 = max(0, y0 - pad_y)
    x1 = min(w, x1 + pad_x)
    y1 = min(h, y1 + pad_y)
    return rgb.crop((x0, y0, x1, y1))


def prepare_person_canvas(
    person: Image.Image,
    target_size: tuple[int, int],
) -> tuple[Image.Image, tuple[int, int, int, int]]:
    """将人物图适配到目标推理尺寸，返回 (适配后图, 有效内容区域框 (left, top, right, bottom))。

    - 若人物图比目标更窄高（如竖屏 9:16 拍摄）：左右补边保留完整身高与袖口，推理后再裁回原比例；
    - 若人物图比目标更宽（如横屏 16:9 拍摄）：居中裁剪左右多余背景，保留完整垂直身高。
    """
    rgb = person.convert("RGB")
    w, h = rgb.size
    target_w, target_h = target_size
    if w / h < target_w / target_h:
        new_h = target_h
        new_w = max(1, round(w * target_h / h))
        resized = rgb.resize((new_w, new_h), Image.LANCZOS)
        left = (target_w - new_w) // 2
        canvas = Image.new("RGB", target_size, (240, 240, 240))
        canvas.paste(resized, (left, 0))
        return canvas, (left, 0, left + new_w, new_h)

    cropped = resize_and_crop(rgb, target_size)
    return cropped, (0, 0, target_w, target_h)


def blend_with_feathered_mask(
    generated: Image.Image,
    original: Image.Image,
    mask: Image.Image,
    feather_px: int = 11,
) -> Image.Image:
    """仅替换掩码内区域，边缘轻微羽化，掩码外完全保留原图人脸与背景清晰度。"""
    gen_arr = np.asarray(generated, dtype=np.float32)
    orig_arr = np.asarray(original, dtype=np.float32)
    mask_arr = np.asarray(mask.convert("L"), dtype=np.float32)

    k = max(3, feather_px if feather_px % 2 == 1 else feather_px + 1)
    dilate_k = max(3, (k // 2) | 1)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (dilate_k, dilate_k))
    soft = cv2.dilate(mask_arr, kernel, iterations=1)
    soft = cv2.GaussianBlur(soft, (k, k), 0)
    alpha = np.clip(soft / 255.0, 0.0, 1.0)[..., None]

    blended = gen_arr * alpha + orig_arr * (1.0 - alpha)
    return Image.fromarray(np.clip(blended, 0, 255).astype(np.uint8))


class VtonEngine:
    def __init__(self, device: str = "cuda", dtype: str = "bf16", width: int = 768, height: int = 1024):
        self.device = device
        self.width = width
        self.height = height
        self.weight_dtype = {"bf16": torch.bfloat16, "fp16": torch.float16, "fp32": torch.float32}[dtype]
        self.masker: SCHPMasker | None = None
        self.pipeline: CatVTONPipeline | None = None
        self._lock = threading.Lock()

    @property
    def is_loaded(self) -> bool:
        return self.masker is not None and self.pipeline is not None

    def load(self) -> None:
        with self._lock:
            if self.is_loaded:
                return
            os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
            t0 = time.time()
            local_vae = os.path.join(MODELS_DIR, "sd-vae-ft-mse")
            vae_ckpt = local_vae if os.path.isdir(local_vae) else "stabilityai/sd-vae-ft-mse"
            self.masker = SCHPMasker(
                schp_ckpt_dir=os.path.join(MODELS_DIR, "catvton", "SCHP"),
                device=self.device,
            )
            self.pipeline = CatVTONPipeline(
                base_ckpt=os.path.join(MODELS_DIR, "stable-diffusion-inpainting"),
                attn_ckpt=os.path.join(MODELS_DIR, "catvton"),
                attn_ckpt_version="mix",
                weight_dtype=self.weight_dtype,
                device=self.device,
                skip_safety_check=True,
                use_tf32=True,
                vae_ckpt=vae_ckpt,
            )
            print(f"[vton] models loaded in {time.time() - t0:.1f}s", flush=True)

    def run(
        self,
        person: Image.Image,
        cloth: Image.Image,
        mask_type: str = "upper",
        steps: int = 40,
        seed: int | None = None,
    ) -> Image.Image:
        if mask_type not in VALID_MASK_TYPES:
            raise ValueError(f"不支持的 mask_type: {mask_type!r}，可选值：{', '.join(VALID_MASK_TYPES)}")

        if not self.is_loaded:
            self.load()

        person_canvas, content_box = prepare_person_canvas(person, (self.width, self.height))
        cloth_trimmed = trim_garment_margins(cloth)
        cloth_canvas = resize_and_padding(cloth_trimmed, (self.width, self.height))

        with self._lock:
            assert self.masker is not None and self.pipeline is not None
            mask = self.masker(person_canvas, mask_type=mask_type)
            mask = resize_and_crop(mask, (self.width, self.height))

            # 确保左右补边区域绝不被纳入重绘掩码
            left, top, right, bottom = content_box
            if left > 0 or right < self.width or top > 0 or bottom < self.height:
                mask_arr = np.array(mask, dtype=np.uint8)
                valid = np.zeros_like(mask_arr)
                valid[top:bottom, left:right] = 255
                mask = Image.fromarray(np.minimum(mask_arr, valid))

            generator = torch.Generator(device=self.device)
            if seed is not None:
                generator = generator.manual_seed(seed)

            result = self.pipeline(
                image=person_canvas,
                condition_image=cloth_canvas,
                mask=mask,
                num_inference_steps=steps,
                guidance_scale=2.5,
                height=self.height,
                width=self.width,
                generator=generator,
            )
            blended = blend_with_feathered_mask(result[0], person_canvas, mask)
            return blended.crop(content_box)
