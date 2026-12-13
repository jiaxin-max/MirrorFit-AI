"""CatVTON 推理引擎：加载模型并执行虚拟试衣。

模型在服务启动时加载一次，之后复用。
"""

import os
import sys
import threading
import time
from pathlib import Path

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
        steps: int = 30,
        seed: int | None = None,
    ) -> Image.Image:
        if mask_type not in VALID_MASK_TYPES:
            raise ValueError(f"不支持的 mask_type: {mask_type!r}，可选值：{', '.join(VALID_MASK_TYPES)}")

        if not self.is_loaded:
            self.load()

        person = resize_and_crop(person.convert("RGB"), (self.width, self.height))
        cloth = resize_and_padding(cloth.convert("RGB"), (self.width, self.height))

        with self._lock:
            assert self.masker is not None and self.pipeline is not None
            mask = self.masker(person, mask_type=mask_type)
            mask = resize_and_crop(mask, (self.width, self.height))

            generator = torch.Generator(device=self.device)
            if seed is not None:
                generator = generator.manual_seed(seed)

            result = self.pipeline(
                image=person,
                condition_image=cloth,
                mask=mask,
                num_inference_steps=steps,
                guidance_scale=2.5,
                height=self.height,
                width=self.width,
                generator=generator,
            )
            return result[0]
