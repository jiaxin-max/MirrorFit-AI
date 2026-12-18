"""阿里云百炼（DashScope）AI 试衣引擎单元测试（Mock HTTP，无需真实 API Key）。"""

import io
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from PIL import Image

BACKEND_DIR = str(Path(__file__).resolve().parents[1])
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from app.dashscope_engine import DashScopeVtonEngine, compute_output_size  # noqa: E402


def _make_png_bytes(size: tuple[int, int] = (720, 1280), color: tuple[int, int, int] = (120, 210, 200)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


class TestDashScopeEngine(unittest.TestCase):
    def test_compute_output_size_preserves_aspect_ratio(self) -> None:
        self.assertEqual(compute_output_size((1080, 1920)), "720*1280")
        self.assertEqual(compute_output_size((768, 1024)), "960*1280")
        self.assertEqual(compute_output_size((1920, 1080)), "1280*720")

    def test_missing_api_key_raises(self) -> None:
        engine = DashScopeVtonEngine()
        with patch("app.dashscope_engine.get_config_value", return_value=""):
            with self.assertRaises(RuntimeError) as ctx:
                engine.run(Image.new("RGB", (100, 150)), Image.new("RGB", (100, 100)), "upper")
        self.assertIn("DASHSCOPE_API_KEY", str(ctx.exception))

    def test_retired_aitryon_model_falls_back_to_qwen_image_3(self) -> None:
        engine = DashScopeVtonEngine()
        with patch("app.dashscope_engine.get_config_value", return_value="aitryon-plus"):
            self.assertEqual(engine.model, "qwen-image-3.0")

    def test_multimodal_generation_and_download_flow(self) -> None:
        engine = DashScopeVtonEngine(timeout=30.0)
        result_png = _make_png_bytes((720, 1280))

        gen_resp = MagicMock(ok=True, status_code=200)
        gen_resp.json.return_value = {
            "output": {
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {
                            "role": "assistant",
                            "content": [{"image": "https://example.oss/qwen_result.png"}],
                        },
                    }
                ]
            }
        }
        download_resp = MagicMock(ok=True, status_code=200, content=result_png)

        def fake_cfg(name: str, default: str = "") -> str:
            return {
                "DASHSCOPE_API_KEY": "sk-test-dashscope",
                "DASHSCOPE_MODEL": "qwen-image-3.0",
                "DASHSCOPE_API_BASE": "https://dashscope.aliyuncs.com",
            }.get(name, default)

        with (
            patch("app.dashscope_engine.get_config_value", side_effect=fake_cfg),
            patch("app.dashscope_engine.requests.post", return_value=gen_resp) as mock_post,
            patch("app.dashscope_engine.requests.get", return_value=download_resp) as mock_get,
        ):
            out = engine.run(
                Image.new("RGB", (1080, 1920), (50, 60, 70)),
                Image.new("RGB", (100, 100), (150, 220, 210)),
                mask_type="upper",
            )

        self.assertEqual(out.size, (720, 1280))
        mock_post.assert_called_once()
        mock_get.assert_called_once_with("https://example.oss/qwen_result.png", timeout=60)
        self.assertTrue(
            mock_post.call_args.args[0].endswith("/api/v1/services/aigc/multimodal-generation/generation")
        )
        body = mock_post.call_args.kwargs["json"]
        self.assertEqual(body["model"], "qwen-image-3.0")
        self.assertEqual(body["parameters"]["size"], "720*1280")
        content = body["input"]["messages"][0]["content"]
        self.assertTrue(content[0]["image"].startswith("data:image/jpeg;base64,"))
        self.assertTrue(content[1]["image"].startswith("data:image/jpeg;base64,"))
        self.assertIn("上装", content[2]["text"])

    def test_run_supports_explicit_pro_model_override(self) -> None:
        engine = DashScopeVtonEngine(timeout=30.0)
        result_png = _make_png_bytes((720, 1280))

        gen_resp = MagicMock(ok=True, status_code=200)
        gen_resp.json.return_value = {
            "output": {
                "choices": [
                    {
                        "message": {
                            "content": [{"image": "https://example.oss/qwen_pro_result.png"}],
                        }
                    }
                ]
            }
        }
        download_resp = MagicMock(ok=True, status_code=200, content=result_png)

        def fake_cfg(name: str, default: str = "") -> str:
            return {
                "DASHSCOPE_API_KEY": "sk-test-dashscope",
                "DASHSCOPE_MODEL": "qwen-image-3.0",
                "DASHSCOPE_API_BASE": "https://dashscope.aliyuncs.com",
            }.get(name, default)

        with (
            patch("app.dashscope_engine.get_config_value", side_effect=fake_cfg),
            patch("app.dashscope_engine.requests.post", return_value=gen_resp) as mock_post,
            patch("app.dashscope_engine.requests.get", return_value=download_resp),
        ):
            out = engine.run(
                Image.new("RGB", (1080, 1920), (50, 60, 70)),
                Image.new("RGB", (100, 100), (150, 220, 210)),
                mask_type="upper",
                model="qwen-image-3.0-pro",
            )

        self.assertEqual(out.size, (720, 1280))
        self.assertEqual(mock_post.call_args.kwargs["json"]["model"], "qwen-image-3.0-pro")


if __name__ == "__main__":
    unittest.main()
