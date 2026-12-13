"""VtonEngine 与 SCHP 单元测试。"""

import os
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import torch
from PIL import Image

BACKEND_DIR = Path(__file__).resolve().parents[1]
VTON_DIR = BACKEND_DIR / "app" / "vton"
for p in (str(BACKEND_DIR), str(VTON_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

from app.vton_engine import VtonEngine  # noqa: E402
from masking import SCHPMasker, VALID_MASK_TYPES  # noqa: E402
from model.SCHP import SCHP  # noqa: E402


class TestVtonUnits(unittest.TestCase):
    def test_vton_engine_rejects_invalid_mask_type(self) -> None:
        engine = VtonEngine(device="cpu", dtype="fp32")
        person = Image.new("RGB", (64, 64))
        cloth = Image.new("RGB", (64, 64))
        with self.assertRaises(ValueError):
            engine.run(person, cloth, mask_type="hat")

    def test_vton_engine_serializes_concurrent_runs(self) -> None:
        engine = VtonEngine(device="cpu", dtype="fp32", width=64, height=64)
        active = 0
        max_active = 0
        counter_lock = threading.Lock()

        def fake_masker(img, mask_type="upper"):
            return Image.new("L", img.size, 255)

        def fake_pipeline(**kwargs):
            nonlocal active, max_active
            with counter_lock:
                active += 1
                max_active = max(max_active, active)
            time.sleep(0.05)
            with counter_lock:
                active -= 1
            return [Image.new("RGB", (64, 64), (1, 2, 3))]

        engine.masker = fake_masker  # type: ignore[assignment]
        engine.pipeline = fake_pipeline  # type: ignore[assignment]

        person = Image.new("RGB", (64, 64))
        cloth = Image.new("RGB", (64, 64))
        threads = [
            threading.Thread(target=engine.run, args=(person, cloth, "upper"))
            for _ in range(3)
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertEqual(max_active, 1)

    def test_schp_preprocess_converts_pil_rgb_to_bgr(self) -> None:
        schp = SCHP.__new__(SCHP)
        schp.device = "cpu"
        schp.input_size = [64, 64]
        schp.aspect_ratio = 1.0
        from torchvision import transforms

        # 仅保留 ToTensor（0~1），验证通道顺序为 BGR（红色 PIL 图应落在第 2 通道）
        schp.transform = transforms.ToTensor()

        red_pil = Image.new("RGB", (64, 64), (255, 0, 0))
        tensor, _ = schp.preprocess(red_pil)
        self.assertEqual(tuple(tensor.shape), (1, 3, 64, 64))
        # BGR: channel 0 (B) ~ 0, channel 1 (G) ~ 0, channel 2 (R) ~ 1
        self.assertLess(float(tensor[0, 0].mean()), 0.05)
        self.assertLess(float(tensor[0, 1].mean()), 0.05)
        self.assertGreater(float(tensor[0, 2].mean()), 0.95)

    def test_schp_call_runs_without_grad(self) -> None:
        schp = SCHP.__new__(SCHP)
        schp.device = "cpu"
        schp.input_size = [64, 64]
        schp.aspect_ratio = 1.0
        schp.palette = [0] * (18 * 3)
        from torchvision import transforms

        schp.transform = transforms.ToTensor()
        schp.upsample = torch.nn.Upsample(size=[64, 64], mode="bilinear", align_corners=True)

        grad_enabled_during_forward = None

        def fake_model(x):
            nonlocal grad_enabled_during_forward
            grad_enabled_during_forward = torch.is_grad_enabled()
            return torch.zeros((x.shape[0], 18, 16, 16), dtype=torch.float32)

        schp.model = fake_model
        out = schp(Image.new("RGB", (64, 64), (10, 20, 30)))
        self.assertFalse(grad_enabled_during_forward)
        self.assertEqual(out.size, (64, 64))

    def test_schp_masker_fallback_when_no_cloth_detected(self) -> None:
        masker = SCHPMasker.__new__(SCHPMasker)
        masker.label_id = {
            name: i
            for i, name in enumerate(
                [
                    "Background", "Hat", "Hair", "Sunglasses", "Upper-clothes", "Skirt", "Pants",
                    "Dress", "Belt", "Left-shoe", "Right-shoe", "Face", "Left-leg", "Right-leg",
                    "Left-arm", "Right-arm", "Bag", "Scarf",
                ]
            )
        }
        # 全背景解析图，应触发回退躯干掩码而不报错
        masker.schp = MagicMock(return_value=Image.fromarray(np.zeros((100, 80), dtype=np.uint8)))
        for mask_type in VALID_MASK_TYPES:
            mask = masker(Image.new("RGB", (80, 100)), mask_type=mask_type)
            self.assertEqual(mask.size, (80, 100))
            self.assertGreater(np.array(mask).sum(), 0)


if __name__ == "__main__":
    unittest.main()
