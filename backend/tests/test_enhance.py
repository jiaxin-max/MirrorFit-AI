"""摄像头计算摄影画质增强（image_enhance 与 /enhance 接口）单元测试。"""

import base64
import io
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

BACKEND_DIR = str(Path(__file__).resolve().parents[1])
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from app import main as app_main  # noqa: E402
from app.image_enhance import enhance_portrait_photo  # noqa: E402


def _make_jpeg_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=90)
    return buf.getvalue()


class TestImageEnhance(unittest.TestCase):
    def test_enhance_preserves_size_and_lifts_dark_image(self) -> None:
        rng = np.random.default_rng(42)
        # 模拟室内暗光偏黄且带噪点的图像
        base = np.zeros((240, 180, 3), dtype=np.float32)
        base[:, :, 0] = 75.0
        base[:, :, 1] = 66.0
        base[:, :, 2] = 48.0
        noise = rng.normal(0.0, 8.0, size=base.shape)
        dark_noisy = np.clip(base + noise, 0, 255).astype(np.uint8)
        pil_in = Image.fromarray(dark_noisy, mode="RGB")

        pil_out = enhance_portrait_photo(pil_in)
        self.assertEqual(pil_out.size, pil_in.size)
        self.assertEqual(pil_out.mode, "RGB")

        out_arr = np.array(pil_out, dtype=np.float32)
        # 暗图应得到温和提亮，且黄偏色（R-B 差值）有所收敛
        self.assertGreater(out_arr.mean(), dark_noisy.mean())
        raw_rb_gap = float(dark_noisy[:, :, 0].mean() - dark_noisy[:, :, 2].mean())
        out_rb_gap = float(out_arr[:, :, 0].mean() - out_arr[:, :, 2].mean())
        self.assertLess(out_rb_gap, raw_rb_gap)

    def test_enhance_reduces_flat_region_chroma_noise(self) -> None:
        rng = np.random.default_rng(7)
        flat = np.full((160, 160, 3), 135.0, dtype=np.float32)
        chroma_noise = rng.normal(0.0, 14.0, size=flat.shape)
        noisy = np.clip(flat + chroma_noise, 0, 255).astype(np.uint8)

        out = np.array(enhance_portrait_photo(Image.fromarray(noisy, mode="RGB")), dtype=np.float32)
        raw_std = float(noisy.astype(np.float32).std())
        out_std = float(out.std())
        self.assertLess(out_std, raw_std * 0.4)

    def test_enhance_api_endpoint_returns_data_url(self) -> None:
        sample = Image.new("RGB", (120, 160), (70, 62, 52))
        payload = _make_jpeg_bytes(sample)

        with patch.object(app_main.engine, "load", return_value=None):
            with TestClient(app_main.app) as client:
                resp = client.post(
                    "/enhance",
                    files={"image": ("capture.jpg", payload, "image/jpeg")},
                )

        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertTrue(body["enhanced_image"].startswith("data:image/jpeg;base64,"))
        raw_b64 = body["enhanced_image"].split(",", 1)[1]
        decoded = Image.open(io.BytesIO(base64.b64decode(raw_b64)))
        self.assertEqual(decoded.size, (120, 160))

    def test_enhance_api_rejects_empty_and_corrupt_image(self) -> None:
        with patch.object(app_main.engine, "load", return_value=None):
            with TestClient(app_main.app) as client:
                r1 = client.post("/enhance", files={"image": ("empty.jpg", b"", "image/jpeg")})
                r2 = client.post("/enhance", files={"image": ("bad.jpg", b"not-an-image", "image/jpeg")})

        self.assertEqual(r1.status_code, 400)
        self.assertEqual(r2.status_code, 400)


if __name__ == "__main__":
    unittest.main()
