"""FastAPI 接口单元测试（Mock VtonEngine，无需加载 GPU 大模型）。"""

import base64
import io
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

BACKEND_DIR = str(Path(__file__).resolve().parents[1])
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from app import main as app_main  # noqa: E402


def _make_png_bytes(size: tuple[int, int] = (64, 64), color: tuple[int, int, int] = (120, 180, 220)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


class TestTryOnApi(unittest.TestCase):
    def setUp(self) -> None:
        self.load_patcher = patch.object(app_main.engine, "load", return_value=None)
        self.load_patcher.start()
        self.addCleanup(self.load_patcher.stop)

    def test_health(self) -> None:
        with TestClient(app_main.app) as client:
            resp = client.get("/health")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["status"], "ok")
        self.assertIn("model_loaded", data)
        self.assertIn("engines", data)
        self.assertIn("dashscope", data["engines"])
        self.assertIn("dashscope_pro", data["engines"])
        self.assertIn("catvton", data["engines"])
        self.assertNotIn("gemini", data["engines"])

    def test_tryon_routes_to_dashscope_engine(self) -> None:
        person_bytes = _make_png_bytes((108, 192))
        cloth_bytes = _make_png_bytes((80, 80))
        fake_output = Image.new("RGB", (108, 192), (100, 200, 190))

        with (
            patch.object(type(app_main.dashscope_engine), "is_configured", new_callable=lambda: property(lambda self: True)),
            patch.object(app_main.dashscope_engine, "run", return_value=fake_output) as mock_ds,
        ):
            with TestClient(app_main.app) as client:
                resp = client.post(
                    "/tryon",
                    files={
                        "person_image": ("person.png", person_bytes, "image/png"),
                        "garment_image": ("cloth.png", cloth_bytes, "image/png"),
                    },
                    data={"mask_type": "upper", "engine": "dashscope"},
                )

        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["engine"], "dashscope")
        self.assertTrue(body["result_image"].startswith("data:image/png;base64,"))
        mock_ds.assert_called_once()

    def test_tryon_routes_to_dashscope_pro_engine(self) -> None:
        person_bytes = _make_png_bytes((108, 192))
        cloth_bytes = _make_png_bytes((80, 80))
        fake_output = Image.new("RGB", (108, 192), (100, 200, 190))

        with (
            patch.object(type(app_main.dashscope_engine), "is_configured", new_callable=lambda: property(lambda self: True)),
            patch.object(app_main.dashscope_engine, "run", return_value=fake_output) as mock_ds,
        ):
            with TestClient(app_main.app) as client:
                resp = client.post(
                    "/tryon",
                    files={
                        "person_image": ("person.png", person_bytes, "image/png"),
                        "garment_image": ("cloth.png", cloth_bytes, "image/png"),
                    },
                    data={"mask_type": "upper", "engine": "dashscope_pro"},
                )

        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["engine"], "dashscope_pro")
        self.assertTrue(body["result_image"].startswith("data:image/png;base64,"))
        mock_ds.assert_called_once()
        self.assertEqual(mock_ds.call_args.args[3], app_main.dashscope_engine.pro_model)

    def test_invalid_engine_returns_400(self) -> None:
        img = _make_png_bytes()
        with TestClient(app_main.app) as client:
            resp = client.post(
                "/tryon",
                files={
                    "person_image": ("person.png", img, "image/png"),
                    "garment_image": ("cloth.png", img, "image/png"),
                },
                data={"engine": "unknown_engine"},
            )
        self.assertEqual(resp.status_code, 400)
        self.assertIn("engine", resp.json()["detail"])

    def test_invalid_mask_type_returns_400(self) -> None:
        img = _make_png_bytes()
        with TestClient(app_main.app) as client:
            resp = client.post(
                "/tryon",
                files={
                    "person_image": ("person.png", img, "image/png"),
                    "garment_image": ("cloth.png", img, "image/png"),
                },
                data={"mask_type": "invalid_part"},
            )
        self.assertEqual(resp.status_code, 400)
        self.assertIn("mask_type", resp.json()["detail"])

    def test_empty_image_returns_400(self) -> None:
        img = _make_png_bytes()
        with TestClient(app_main.app) as client:
            resp = client.post(
                "/tryon",
                files={
                    "person_image": ("person.png", b"", "image/png"),
                    "garment_image": ("cloth.png", img, "image/png"),
                },
            )
        self.assertEqual(resp.status_code, 400)

    def test_corrupt_image_returns_400(self) -> None:
        img = _make_png_bytes()
        with TestClient(app_main.app) as client:
            resp = client.post(
                "/tryon",
                files={
                    "person_image": ("person.png", b"not-an-image", "image/png"),
                    "garment_image": ("cloth.png", img, "image/png"),
                },
            )
        self.assertEqual(resp.status_code, 400)

    def test_tryon_success_and_forwards_mask_type(self) -> None:
        person_bytes = _make_png_bytes((120, 160), (200, 100, 50))
        cloth_bytes = _make_png_bytes((80, 80), (20, 40, 200))
        fake_output = Image.new("RGB", (768, 1024), (10, 20, 30))

        with patch.object(app_main.engine, "run", return_value=fake_output) as mock_run:
            with TestClient(app_main.app) as client:
                resp = client.post(
                    "/tryon",
                    files={
                        "person_image": ("person.png", person_bytes, "image/png"),
                        "garment_image": ("cloth.png", cloth_bytes, "image/png"),
                    },
                    data={"mask_type": "lower"},
                )

        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertFalse(body["mock"])
        self.assertTrue(body["result_image"].startswith("data:image/png;base64,"))

        mock_run.assert_called_once()
        _, _, called_mask_type = mock_run.call_args.args
        self.assertEqual(called_mask_type, "lower")

        b64_payload = body["result_image"].split(",", 1)[1]
        decoded = Image.open(io.BytesIO(base64.b64decode(b64_payload)))
        self.assertEqual(decoded.size, (768, 1024))


if __name__ == "__main__":
    unittest.main()
