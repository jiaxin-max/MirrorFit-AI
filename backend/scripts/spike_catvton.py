"""CatVTON 冒烟测试：验证在 8GB 显存上能否完成一次生成。

用法：.venv/Scripts/python.exe backend/scripts/spike_catvton.py
"""

import os
import sys
import time
from pathlib import Path

os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")

import numpy as np
import torch
from PIL import Image

BASE = str(Path(__file__).resolve().parents[2])
sys.path.insert(0, os.path.join(BASE, "backend", "app", "vton"))

from model.pipeline import CatVTONPipeline
from utils import resize_and_crop, resize_and_padding


def make_upper_mask(w: int, h: int) -> Image.Image:
    """占位掩码：覆盖上半身区域（后续用真实人体解析替换）。"""
    mask = np.zeros((h, w), dtype=np.uint8)
    mask[int(h * 0.12):int(h * 0.72), int(w * 0.12):int(w * 0.88)] = 255
    return Image.fromarray(mask)


def main() -> None:
    models_dir = os.path.join(BASE, "models")
    person_path = os.path.join(BASE, "data", "input", "person.png")
    cloth_path = os.path.join(BASE, "data", "input", "cloth.jpg")
    out_path = os.path.join(BASE, "data", "output", "spike_result.png")

    print("loading CatVTON pipeline (bf16) ...", flush=True)
    t0 = time.time()
    pipeline = CatVTONPipeline(
        base_ckpt=os.path.join(models_dir, "stable-diffusion-inpainting"),
        attn_ckpt=os.path.join(models_dir, "catvton"),
        attn_ckpt_version="mix",
        weight_dtype=torch.bfloat16,
        device="cuda",
        skip_safety_check=True,
        use_tf32=True,
    )
    print(f"loaded in {time.time() - t0:.1f}s, VRAM={torch.cuda.max_memory_allocated() / 1024**3:.2f} GB", flush=True)

    W, H = 768, 1024
    person = resize_and_crop(Image.open(person_path).convert("RGB"), (W, H))
    cloth = resize_and_padding(Image.open(cloth_path).convert("RGB"), (W, H))
    mask = make_upper_mask(W, H)

    generator = torch.Generator(device="cuda").manual_seed(42)
    torch.cuda.reset_peak_memory_stats()

    print(f"generating {W}x{H}, 30 steps ...", flush=True)
    t1 = time.time()
    result = pipeline(
        image=person,
        condition_image=cloth,
        mask=mask,
        num_inference_steps=30,
        guidance_scale=2.5,
        height=H,
        width=W,
        generator=generator,
    )
    torch.cuda.synchronize()
    dt = time.time() - t1

    result[0].save(out_path)
    print(f"done in {dt:.1f}s, peak VRAM={torch.cuda.max_memory_allocated() / 1024**3:.2f} GB", flush=True)
    print(f"saved -> {out_path}", flush=True)


if __name__ == "__main__":
    main()
