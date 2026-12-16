"""本地电子衣柜持久化存储（保存在 data/garments/ 目录）。

支持商户端上传保存、列表读取、完整商品信息编辑（名称、部位、自定义标签、价格与折扣信息）以及删除操作。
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


def _normalize_tags(raw_tags: list[str] | str | None) -> list[str]:
    if raw_tags is None:
        return []
    if isinstance(raw_tags, str):
        text = raw_tags.strip()
        if not text:
            return []
        try:
            parsed = json.loads(text)
            if isinstance(parsed, list):
                items = [str(x) for x in parsed]
            else:
                items = [text]
        except json.JSONDecodeError:
            items = [part for part in text.replace("，", ",").split(",")]
    else:
        items = [str(x) for x in raw_tags]

    cleaned: list[str] = []
    seen: set[str] = set()
    for tag in items:
        t = tag.strip()[:20]
        if t and t not in seen:
            seen.add(t)
            cleaned.append(t)
        if len(cleaned) >= 8:
            break
    return cleaned


def _normalize_price(raw_val: float | int | str | None, field_label: str) -> float | None:
    if raw_val is None:
        return None
    if isinstance(raw_val, str):
        s = raw_val.strip()
        if not s:
            return None
        try:
            num = float(s)
        except ValueError as exc:
            raise ValueError(f"{field_label}格式不正确") from exc
    else:
        num = float(raw_val)

    if num < 0 or num > 999999:
        raise ValueError(f"{field_label}超出合理范围")
    return round(num, 2)


def _normalize_short_text(raw_val: str | None, max_len: int = 40) -> str:
    if raw_val is None:
        return ""
    return str(raw_val).strip()[:max_len]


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
        self._version = int(time.time() * 1000)

    @property
    def version(self) -> int:
        return self._version

    def _bump_version(self) -> None:
        now_ms = int(time.time() * 1000)
        self._version = max(self._version + 1, now_ms)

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
        self._bump_version()

    @staticmethod
    def _to_public(item: dict) -> dict:
        return {
            "id": item["id"],
            "name": item["name"],
            "mask_type": item.get("mask_type", "upper"),
            "image": f"/garments/files/{item['filename']}",
            "tags": item.get("tags") if isinstance(item.get("tags"), list) else [],
            "original_price": item.get("original_price"),
            "sale_price": item.get("sale_price"),
            "discount_label": item.get("discount_label") or "",
            "discount_period": item.get("discount_period") or "",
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
        tags: list[str] | str | None = None,
        original_price: float | int | str | None = None,
        sale_price: float | int | str | None = None,
        discount_label: str | None = None,
        discount_period: str | None = None,
    ) -> dict:
        if mask_type not in VALID_MASK_TYPES:
            raise ValueError(f"不支持的 mask_type: {mask_type!r}，可选值：{', '.join(VALID_MASK_TYPES)}")
        if not image_bytes:
            raise ValueError("服装图片为空")

        norm_tags = _normalize_tags(tags)
        norm_orig = _normalize_price(original_price, "原价")
        norm_sale = _normalize_price(sale_price, "折后价")
        norm_disc = _normalize_short_text(discount_label, 30)
        norm_period = _normalize_short_text(discount_period, 50)

        try:
            rgb = _flatten_to_rgb_white(Image.open(io.BytesIO(image_bytes)))
        except Exception as exc:  # noqa: BLE001
            raise ValueError(f"图片解析失败：{exc}") from exc

        clean_name = name.strip() or "未命名服装"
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
                "tags": norm_tags,
                "original_price": norm_orig,
                "sale_price": norm_sale,
                "discount_label": norm_disc,
                "discount_period": norm_period,
                "created_at": int(time.time()),
            }
            items.insert(0, record)
            self._save_index_unlocked(items)
            return self._to_public(record)

    def update_item(
        self,
        garment_id: str,
        *,
        name: str | None = None,
        mask_type: str | None = None,
        tags: list[str] | str | None = None,
        original_price: float | int | str | None = None,
        sale_price: float | int | str | None = None,
        discount_label: str | None = None,
        discount_period: str | None = None,
        fields_set: set[str] | None = None,
    ) -> dict | None:
        if mask_type is not None and mask_type not in VALID_MASK_TYPES:
            raise ValueError(f"不支持的 mask_type: {mask_type!r}，可选值：{', '.join(VALID_MASK_TYPES)}")

        def _has(field: str, val: object) -> bool:
            return (field in fields_set) if fields_set is not None else (val is not None)

        with self._lock:
            items = self._load_index_unlocked()
            for item in items:
                if item["id"] == garment_id:
                    if _has("name", name):
                        clean = (name or "").strip()
                        if not clean:
                            raise ValueError("服装名称不能为空")
                        item["name"] = clean[:60]
                    if _has("mask_type", mask_type) and mask_type is not None:
                        item["mask_type"] = mask_type
                    if _has("tags", tags):
                        item["tags"] = _normalize_tags(tags)
                    if _has("original_price", original_price):
                        item["original_price"] = _normalize_price(original_price, "原价")
                    if _has("sale_price", sale_price):
                        item["sale_price"] = _normalize_price(sale_price, "折后价")
                    if _has("discount_label", discount_label):
                        item["discount_label"] = _normalize_short_text(discount_label, 30)
                    if _has("discount_period", discount_period):
                        item["discount_period"] = _normalize_short_text(discount_period, 50)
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
