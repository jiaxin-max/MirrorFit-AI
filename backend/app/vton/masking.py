"""基于 SCHP 人体解析的服装掩码生成（简化版，不依赖 detectron2/DensePose）。

使用 SCHP ATR 解析结果，提取服装区域作为试衣掩码，并保护脸部/手部/头发等
不应被替换的区域。
"""

import os

import cv2
import numpy as np
from PIL import Image

from model.SCHP import SCHP

ATR_LABELS = [
    "Background", "Hat", "Hair", "Sunglasses", "Upper-clothes", "Skirt", "Pants",
    "Dress", "Belt", "Left-shoe", "Right-shoe", "Face", "Left-leg", "Right-leg",
    "Left-arm", "Right-arm", "Bag", "Scarf",
]

CLOTH_PARTS = {
    "upper": ["Upper-clothes", "Dress"],
    "lower": ["Pants", "Skirt", "Dress"],
    "overall": ["Upper-clothes", "Pants", "Skirt", "Dress"],
}

VALID_MASK_TYPES = tuple(CLOTH_PARTS.keys())

PROTECT_PARTS = [
    "Hat", "Hair", "Sunglasses", "Face", "Left-shoe", "Right-shoe",
    "Left-arm", "Right-arm", "Left-leg", "Right-leg", "Bag", "Scarf",
]


def _convex_hull(mask: np.ndarray) -> np.ndarray:
    """对掩码做凸包，扩展覆盖范围。"""
    cnts, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    hull = np.zeros_like(mask)
    for c in cnts:
        if len(c) >= 3:
            cv2.fillConvexPoly(hull, cv2.convexHull(c), 255)
    return hull


class SCHPMasker:
    def __init__(self, schp_ckpt_dir: str, device: str = "cuda"):
        self.schp = SCHP(
            ckpt_path=os.path.join(schp_ckpt_dir, "exp-schp-201908301523-atr.pth"),
            device=device,
        )
        self.label_id = {name: i for i, name in enumerate(ATR_LABELS)}

    def _parts(self, parse: np.ndarray, names) -> np.ndarray:
        ids = [self.label_id[n] for n in names if n in self.label_id]
        return np.isin(parse, ids)

    def __call__(self, image: Image.Image, mask_type: str = "upper") -> Image.Image:
        parse = np.array(self.schp(image))
        h, w = parse.shape

        cloth = self._parts(parse, CLOTH_PARTS[mask_type]).astype(np.uint8)
        protect = self._parts(parse, PROTECT_PARTS).astype(np.uint8)
        cloth = (cloth & ~protect).astype(np.uint8)

        if cloth.sum() == 0:
            # 解析不到服装时，回退到躯干大致范围
            cloth = np.zeros((h, w), np.uint8)
            cloth[int(h * 0.2):int(h * 0.75), int(w * 0.15):int(w * 0.85)] = 1

        mask = _convex_hull(cloth * 255)

        k = max(h, w) // 25
        k = k if k % 2 == 1 else k + 1
        mask = cv2.GaussianBlur(mask.astype(np.uint8), (k, k), 0)
        mask = (mask >= 25).astype(np.uint8) * 255

        return Image.fromarray(mask)
