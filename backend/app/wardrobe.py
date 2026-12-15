"""本地电子衣柜持久化存储（保存在 data/garments/ 目录）。

支持上传保存、列表读取、重命名/修改部位分类以及删除操作。
"""

import io
import json
import os
import threading
import time
import uuid
from pathlib import Path

from PIL import Image, ImageOps

from app.vton.masking import VALID_MASK_TYPES

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_GARMENTS_DIR = PROJECT_ROOT / "data" / "garments"


def _flatten_to_rgb_white(image: Image.Image) -> Image.Image:
    """将图片纠正 EXIF 方向并转为 RGB（透明背景铺白底，更利于试衣模型识别）。"""
    img = ImageOps.exif_transpose(image)
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        bg = Image.new("RGB", rgba.size, (255, 255, 255))
        bg.paste(rgba, mask=rgba.split()[3])
        return bg
    return img.convert("RGB")


class WardrobeStore:
    def __init__(self, base_dir: Path | str | None = None):
        env_dir = os.environ.get("MIRRORFIT_GARMENTS_DIR", "").strip()
        if base_dir is not None:
            self.base_dir = Path(base_dir)
        elif env_dir:
            self.base_dir = Path(env_dir)
        else:
            self.base_dir = DEFAULT_GARMENTS_DIR
        self.index_path = self.base_dir / "index.json"
        self._lock = threading.Lock()

    def _ensure_dir(self) -> None:
        self.base_dir.mkdir(parents=True, exist_ok=True)

    def _load_index_unlocked(self) -> list[dict]:
        if not self.index_path.is_file():
            return []
        try:
            data = json.loads(self.index_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return []
        if not isinstance(data, list):
            return []
        # 自动过滤磁盘上已不存在的条目
        valid_items: list[dict] = []
        for item in data:
            if not isinstance(item, dict):
                continue
            filename = item.get("filename")
            if isinstance(filename, str) and (self.base_dir / filename).is_file():
                valid_items.append(item)
        return valid_items

    def _save_index_unlocked(self, items: list[dict]) -> None:
        self._ensure_dir()
        tmp_path = self.base_dir / "index.json.tmp"
        tmp_path.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp_path, self.index_path)

    @staticmethod
    def _to_public(item: dict) -> dict:
        return {
            "id": item["id"],
            "name": item["name"],
            "mask_type": item.get("mask_type", "upper"),
            "image": f"/garments/files/{item['filename']}",
            "created_at": item.get("created_at", 0),
        }

    def list_items(self) -> list[dict]:
        with self._lock:
            items = self._load_index_unlocked()
            return [self._to_public(item) for item in items]

    def add_item(
        self,
        image_bytes: bytes,
        name: str,
        mask_type: str = "upper",
    ) -> dict:
        if mask_type not in VALID_MASK_TYPES:
            raise ValueError(f"不支持的 mask_type: {mask_type!r}，可选值：{', '.join(VALID_MASK_TYPES)}")
        if not image_bytes:
            raise ValueError("服装图片为空")

        try:
            rgb = _flatten_to_rgb_white(Image.open(io.BytesIO(image_bytes)))
        except Exception as exc:  # noqa: BLE001
            raise ValueError(f"图片解析失败：{exc}") from exc

        clean_name = name.strip() or "未命名服装"
        # 去掉常见图片扩展名，让展示名称更干净
        for ext in (".jpg", ".jpeg", ".png", ".webp", ".bmp"):
            if clean_name.lower().endswith(ext) and len(clean_name) > len(ext):
                clean_name = clean_name[: -len(ext)]
                break

        item_id = f"g-{uuid.uuid4().hex[:10]}"
        filename = f"{item_id}.jpg"

        with self._lock:
            self._ensure_dir()
            target_path = self.base_dir / filename
            rgb.save(target_path, format="JPEG", quality=92)

            items = self._load_index_unlocked()
            record = {
                "id": item_id,
                "name": clean_name[:60],
                "mask_type": mask_type,
                "filename": filename,
                "created_at": int(time.time()),
            }
            items.insert(0, record)
            self._save_index_unlocked(items)
            return self._to_public(record)

    def update_item(
        self,
        garment_id: str,
        name: str | None = None,
        mask_type: str | None = None,
    ) -> dict | None:
        if mask_type is not None and mask_type not in VALID_MASK_TYPES:
            raise ValueError(f"不支持的 mask_type: {mask_type!r}，可选值：{', '.join(VALID_MASK_TYPES)}")

        with self._lock:
            items = self._load_index_unlocked()
            for item in items:
                if item["id"] == garment_id:
                    if name is not None:
                        clean = name.strip()
                        if not clean:
                            raise ValueError("服装名称不能为空")
                        item["name"] = clean[:60]
                    if mask_type is not None:
                        item["mask_type"] = mask_type
                    self._save_index_unlocked(items)
                    return self._to_public(item)
            return None

    def delete_item(self, garment_id: str) -> bool:
        with self._lock:
            items = self._load_index_unlocked()
            remaining: list[dict] = []
            removed: dict | None = None
            for item in items:
                if item["id"] == garment_id:
                    removed = item
                else:
                    remaining.append(item)
            if removed is None:
                return False
            self._save_index_unlocked(remaining)
            file_path = self.base_dir / removed["filename"]
            if file_path.is_file():
                try:
                    file_path.unlink()
                except OSError:
                    pass
            return True

    def resolve_file(self, filename: str) -> Path | None:
        if not filename or Path(filename).name != filename:
            return None
        candidate = (self.base_dir / filename).resolve()
        base_resolved = self.base_dir.resolve()
        if candidate.parent != base_resolved or not candidate.is_file():
            return None
        return candidate
