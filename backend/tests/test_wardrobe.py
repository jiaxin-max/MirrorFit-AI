"""本地电子衣柜存储与 FastAPI CRUD 接口测试。"""

import io
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

BACKEND_DIR = str(Path(__file__).resolve().parents[1])
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from app import main as app_main  # noqa: E402
from app.wardrobe import WardrobeStore  # noqa: E402


def _make_rgba_png(size: tuple[int, int] = (80, 80)) -> bytes:
    img = Image.new("RGBA", size, (0, 0, 0, 0))
    # 中心画一个红色不透明方块，验证透明背景铺白底
    for y in range(20, 60):
        for x in range(20, 60):
            img.putpixel((x, y), (220, 40, 40, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


class TestWardrobeApi(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp_dir.cleanup)
        self.store = WardrobeStore(base_dir=Path(self.tmp_dir.name))

        self.load_patcher = patch.object(app_main.engine, "load", return_value=None)
        self.store_patcher = patch.object(app_main, "wardrobe", self.store)
        self.load_patcher.start()
        self.store_patcher.start()
        self.addCleanup(self.load_patcher.stop)
        self.addCleanup(self.store_patcher.stop)

    def test_upload_list_fetch_update_and_delete_garment(self) -> None:
        png_bytes = _make_rgba_png()
        with TestClient(app_main.app) as client:
            # 1. 初始为空
            res_empty = client.get("/garments")
            self.assertEqual(res_empty.status_code, 200)
            self.assertEqual(res_empty.json()["items"], [])

            # 2. 商户端上传保存（含自定义标签与价格折扣字段）
            res_add = client.post(
                "/garments",
                files={"image": ("my_jacket.png", png_bytes, "image/png")},
                data={
                    "name": "my_jacket.png",
                    "mask_type": "upper",
                    "tags": '["新品", "店长推荐", "纯棉"]',
                    "original_price": "599",
                    "sale_price": "479",
                    "discount_label": "8折",
                    "discount_period": "12.16 - 12.31",
                },
            )
            self.assertEqual(res_add.status_code, 200)
            v1 = res_add.json()["version"]
            item = res_add.json()["item"]
            self.assertEqual(item["name"], "my_jacket")
            self.assertEqual(item["mask_type"], "upper")
            self.assertEqual(item["tags"], ["新品", "店长推荐", "纯棉"])
            self.assertEqual(item["original_price"], 599.0)
            self.assertEqual(item["sale_price"], 479.0)
            self.assertEqual(item["discount_label"], "8折")
            self.assertEqual(item["discount_period"], "12.16 - 12.31")
            self.assertTrue(item["image"].startswith("/garments/files/"))

            # 3. 通过静态文件接口读取图片，确认铺白底成功
            res_img = client.get(item["image"])
            self.assertEqual(res_img.status_code, 200)
            saved_img = Image.open(io.BytesIO(res_img.content))
            self.assertEqual(saved_img.mode, "RGB")
            corner = saved_img.getpixel((2, 2))
            self.assertGreater(corner[0], 240)
            self.assertGreater(corner[1], 240)
            self.assertGreater(corner[2], 240)

            # 4. 重建 WardrobeStore 模拟页面刷新/服务重启，仍可读到
            reloaded = WardrobeStore(base_dir=Path(self.tmp_dir.name))
            self.assertEqual(len(reloaded.list_items()), 1)
            self.assertEqual(reloaded.list_items()[0]["id"], item["id"])

            # 5. 修改名称、部位分类、自定义标签及价格折扣（验证版本号递增与价格可清空）
            res_upd = client.patch(
                f"/garments/{item['id']}",
                json={
                    "name": "薄荷蓝运动外套",
                    "mask_type": "overall",
                    "tags": ["热销", "限时折扣"],
                    "original_price": 699,
                    "sale_price": None,
                    "discount_label": "立减¥100",
                    "discount_period": "本周末限定",
                },
            )
            self.assertEqual(res_upd.status_code, 200)
            self.assertGreater(res_upd.json()["version"], v1)
            updated = res_upd.json()["item"]
            self.assertEqual(updated["name"], "薄荷蓝运动外套")
            self.assertEqual(updated["mask_type"], "overall")
            self.assertEqual(updated["tags"], ["热销", "限时折扣"])
            self.assertEqual(updated["original_price"], 699.0)
            self.assertIsNone(updated["sale_price"])
            self.assertEqual(updated["discount_label"], "立减¥100")
            self.assertEqual(updated["discount_period"], "本周末限定")

            # 6. 非法路径穿越应返回 404
            res_bad = client.get("/garments/files/..%5Cindex.json")
            self.assertEqual(res_bad.status_code, 404)

            # 7. 删除并验证磁盘文件已清理
            res_del = client.delete(f"/garments/{item['id']}")
            self.assertEqual(res_del.status_code, 200)
            self.assertEqual(client.get("/garments").json()["items"], [])
            self.assertEqual(client.get(item["image"]).status_code, 404)
            self.assertEqual(client.delete(f"/garments/{item['id']}").status_code, 404)

    def test_upload_rejects_corrupt_image_and_invalid_mask_type(self) -> None:
        with TestClient(app_main.app) as client:
            res_bad_img = client.post(
                "/garments",
                files={"image": ("broken.jpg", b"not-an-image", "image/jpeg")},
                data={"mask_type": "upper"},
            )
            self.assertEqual(res_bad_img.status_code, 400)

            res_bad_type = client.post(
                "/garments",
                files={"image": ("ok.png", _make_rgba_png(), "image/png")},
                data={"mask_type": "shoes"},
            )
            self.assertEqual(res_bad_type.status_code, 400)


if __name__ == "__main__":
    unittest.main()
