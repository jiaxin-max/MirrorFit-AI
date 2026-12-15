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

from app.vton_engine import (  # noqa: E402
    VtonEngine,
    blend_with_feathered_mask,
    prepare_person_canvas,
    trim_garment_margins,
)
from masking import ATR_LABELS, LIP_LABELS, SCHPMasker, VALID_MASK_TYPES  # noqa: E402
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
        masker.schp_lip = None
        for mask_type in VALID_MASK_TYPES:
            mask = masker(Image.new("RGB", (80, 100)), mask_type=mask_type)
            self.assertEqual(mask.size, (80, 100))
            self.assertGreater(np.array(mask).sum(), 0)

    def test_schp_masker_upper_includes_arms_and_protects_face(self) -> None:
        masker = SCHPMasker.__new__(SCHPMasker)
        masker.label_id = {name: i for i, name in enumerate(ATR_LABELS)}
        masker.lip_label_id = {name: i for i, name in enumerate(LIP_LABELS)}

        parse_atr = np.zeros((120, 100), dtype=np.uint8)
        parse_atr[10:28, 40:60] = masker.label_id["Face"]
        parse_atr[35:80, 30:70] = masker.label_id["Upper-clothes"]
        parse_atr[40:95, 18:28] = masker.label_id["Left-arm"]
        parse_atr[82:118, 30:70] = masker.label_id["Pants"]

        masker.schp = MagicMock(return_value=Image.fromarray(parse_atr))
        masker.schp_lip = None

        mask = np.array(masker(Image.new("RGB", (100, 120)), mask_type="upper"))
        # 躯干和手臂区域应被纳入掩码
        self.assertEqual(mask[55, 50], 255)
        self.assertEqual(mask[70, 23], 255)
        # 脸部和裤子应严格保持 0（不被替换）
        self.assertEqual(mask[18, 50], 0)
        self.assertEqual(mask[100, 50], 0)

    def test_blend_with_feathered_mask_preserves_unmasked_pixels(self) -> None:
        generated = Image.new("RGB", (80, 80), (255, 0, 0))
        original = Image.new("RGB", (80, 80), (0, 0, 255))
        mask_arr = np.zeros((80, 80), dtype=np.uint8)
        mask_arr[30:50, 30:50] = 255
        mask = Image.fromarray(mask_arr)

        blended = np.array(blend_with_feathered_mask(generated, original, mask, feather_px=7))
        # 掩码中心应为生成图颜色（红），远离掩码的角落应完全保持原图颜色（蓝）
        self.assertGreater(int(blended[40, 40, 0]), 240)
        self.assertLess(int(blended[40, 40, 2]), 15)
        self.assertEqual(tuple(blended[5, 5]), (0, 0, 255))

    def test_trim_garment_margins_crops_excess_white_border(self) -> None:
        img = Image.new("RGB", (400, 400), (255, 255, 255))
        # 在中间画一块 100x120 的蓝色衣服
        arr = np.array(img)
        arr[140:260, 150:250] = (40, 120, 200)
        trimmed = trim_garment_margins(Image.fromarray(arr))
        self.assertLess(trimmed.size[0], 150)
        self.assertLess(trimmed.size[1], 160)

    def test_prepare_person_canvas_preserves_portrait_height_without_cropping(self) -> None:
        portrait = Image.new("RGB", (1080, 1920), (100, 120, 140))
        canvas, box = prepare_person_canvas(portrait, (768, 1024))
        self.assertEqual(canvas.size, (768, 1024))
        left, top, right, bottom = box
        self.assertEqual(top, 0)
        self.assertEqual(bottom, 1024)
        self.assertGreater(left, 0)
        self.assertEqual(right - left, 576)


if __name__ == "__main__":
    unittest.main()
