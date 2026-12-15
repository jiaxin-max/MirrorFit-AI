"""基于 SCHP（ATR + LIP 双模型联合）的人体解析服装掩码生成。

特点：
1. 联合使用 SCHP-ATR 与 SCHP-LIP（若权重存在），支持识别外套（Coat）、连体衣（Jumpsuits）等。
2. 换上装/全身时将双臂纳入重绘区，避免长袖变无袖或袖口畸形；换下装时将双腿纳入重绘区。
3. 掩码膨胀/填洞后强制二次扣回人脸、头发、帽子及非目标服装区域，防止串色和脸部变形。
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

LIP_LABELS = [
    "Background", "Hat", "Hair", "Glove", "Sunglasses", "Upper-clothes", "Dress", "Coat",
    "Socks", "Pants", "Jumpsuits", "Scarf", "Skirt", "Face", "Left-arm", "Right-arm",
    "Left-leg", "Right-leg", "Left-shoe", "Right-shoe",
]

# 躯干/主要衣物部位（可做局部凸包填补领口/V领空隙）
TORSO_PARTS = {
    "upper": {
        "atr": ["Upper-clothes", "Dress"],
        "lip": ["Upper-clothes", "Coat", "Dress", "Jumpsuits"],
    },
    "lower": {
        "atr": ["Pants", "Skirt", "Dress", "Belt"],
        "lip": ["Pants", "Skirt", "Dress"],
    },
    "overall": {
        "atr": ["Upper-clothes", "Pants", "Skirt", "Dress", "Belt"],
        "lip": ["Upper-clothes", "Coat", "Pants", "Skirt", "Dress", "Jumpsuits"],
    },
}

# 肢体部位（直接并入掩码后形态学平滑，不做全局凸包以免跨越人脸或胯部）
LIMB_PARTS = {
    "upper": {
        "atr": ["Left-arm", "Right-arm"],
        "lip": ["Left-arm", "Right-arm"],
    },
    "lower": {
        "atr": ["Left-leg", "Right-leg"],
        "lip": ["Left-leg", "Right-leg"],
    },
    "overall": {
        "atr": ["Left-arm", "Right-arm", "Left-leg", "Right-leg"],
        "lip": ["Left-arm", "Right-arm", "Left-leg", "Right-leg"],
    },
}

# 始终严格保护的部位（膨胀后二次扣回）
HEAD_PROTECT_PARTS = {
    "atr": ["Face", "Hair", "Hat", "Sunglasses"],
    "lip": ["Face", "Hair", "Hat", "Sunglasses"],
}

# 不同试衣类型额外需要严格保护的非目标部位（不保护 Bag，避免胸前大块印花/字母被 ATR 误判成胸包而在掩码中间挖洞）
EXTRA_PROTECT_PARTS = {
    "upper": {
        "atr": ["Pants", "Skirt", "Left-leg", "Right-leg", "Left-shoe", "Right-shoe"],
        "lip": ["Pants", "Skirt", "Left-leg", "Right-leg", "Left-shoe", "Right-shoe", "Socks"],
    },
    "lower": {
        "atr": ["Upper-clothes", "Left-arm", "Right-arm", "Left-shoe", "Right-shoe", "Scarf"],
        "lip": ["Upper-clothes", "Coat", "Left-arm", "Right-arm", "Left-shoe", "Right-shoe", "Socks", "Glove", "Scarf"],
    },
    "overall": {
        "atr": ["Left-shoe", "Right-shoe"],
        "lip": ["Left-shoe", "Right-shoe", "Socks"],
    },
}

VALID_MASK_TYPES = tuple(TORSO_PARTS.keys())


def _convex_hull(mask: np.ndarray) -> np.ndarray:
    """对掩码外轮廓做凸包，填补领口/V领凹陷区域。"""
    cnts, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    hull = np.zeros_like(mask, dtype=np.uint8)
    for c in cnts:
        if len(c) >= 3:
            cv2.fillConvexPoly(hull, cv2.convexHull(c), 255)
    return hull


def _ellipse_kernel(size: int) -> np.ndarray:
    k = max(3, size if size % 2 == 1 else size + 1)
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))


class SCHPMasker:
    def __init__(self, schp_ckpt_dir: str, device: str = "cuda"):
        atr_path = os.path.join(schp_ckpt_dir, "exp-schp-201908301523-atr.pth")
        lip_path = os.path.join(schp_ckpt_dir, "exp-schp-201908261155-lip.pth")

        self.schp = SCHP(ckpt_path=atr_path, device=device)
        self.schp_lip = SCHP(ckpt_path=lip_path, device=device) if os.path.isfile(lip_path) else None

        self.label_id = {name: i for i, name in enumerate(ATR_LABELS)}
        self.lip_label_id = {name: i for i, name in enumerate(LIP_LABELS)}

    @staticmethod
    def _parts_from_map(parse: np.ndarray, label_map: dict[str, int], names: list[str]) -> np.ndarray:
        ids = [label_map[n] for n in names if n in label_map]
        if not ids:
            return np.zeros(parse.shape, dtype=bool)
        return np.isin(parse, ids)

    def _union_parts(
        self,
        parse_atr: np.ndarray,
        parse_lip: np.ndarray | None,
        spec: dict[str, list[str]],
    ) -> np.ndarray:
        mask = self._parts_from_map(parse_atr, self.label_id, spec["atr"])
        if parse_lip is not None:
            lip_map = getattr(self, "lip_label_id", {name: i for i, name in enumerate(LIP_LABELS)})
            mask = mask | self._parts_from_map(parse_lip, lip_map, spec["lip"])
        return mask

    def __call__(self, image: Image.Image, mask_type: str = "upper") -> Image.Image:
        if mask_type not in VALID_MASK_TYPES:
            raise ValueError(f"不支持的 mask_type: {mask_type!r}，可选值：{', '.join(VALID_MASK_TYPES)}")

        parse_atr = np.array(self.schp(image))
        schp_lip = getattr(self, "schp_lip", None)
        parse_lip = np.array(schp_lip(image)) if schp_lip is not None else None
        h, w = parse_atr.shape

        torso = self._union_parts(parse_atr, parse_lip, TORSO_PARTS[mask_type]).astype(np.uint8)
        limbs = self._union_parts(parse_atr, parse_lip, LIMB_PARTS[mask_type]).astype(np.uint8)
        # ATR 的 Face 常把脖子与上胸皮肤也标为 Face，会挖空领口；有 LIP 时人脸保护只取更精确的 LIP Face
        if parse_lip is not None:
            lip_map = getattr(self, "lip_label_id", {name: i for i, name in enumerate(LIP_LABELS)})
            face_protect = self._parts_from_map(parse_lip, lip_map, ["Face"])
            other_head = self._union_parts(
                parse_atr,
                parse_lip,
                {"atr": ["Hair", "Hat", "Sunglasses"], "lip": ["Hair", "Hat", "Sunglasses"]},
            )
            head_protect = (face_protect | other_head).astype(np.uint8)
        else:
            head_protect = self._union_parts(parse_atr, None, HEAD_PROTECT_PARTS).astype(np.uint8)

        extra_protect = self._union_parts(parse_atr, parse_lip, EXTRA_PROTECT_PARTS[mask_type]).astype(np.uint8)

        # 头部区域略微外扩，严格防止掩码侵蚀脸部、下巴和头发
        head_kernel = _ellipse_kernel(max(5, max(h, w) // 160))
        strict_protect = cv2.dilate(head_protect * 255, head_kernel, iterations=1) > 0
        strict_protect = strict_protect | (extra_protect > 0)

        torso = (torso & ~strict_protect.astype(np.uint8)).astype(np.uint8)
        limbs = (limbs & ~strict_protect.astype(np.uint8)).astype(np.uint8)

        if torso.sum() == 0 and limbs.sum() == 0:
            # 解析不到服装时，回退到躯干大致范围
            fallback = np.zeros((h, w), dtype=np.uint8)
            fallback[int(h * 0.2):int(h * 0.75), int(w * 0.15):int(w * 0.85)] = 255
            mask = fallback
        else:
            # 仅对躯干做凸包（填补低领/V领/背心凹陷），再并入手臂/腿部，避免跨越人脸或胯部
            torso_hull = _convex_hull(torso * 255) if torso.sum() > 0 else np.zeros((h, w), dtype=np.uint8)
            combined = np.maximum(torso_hull, limbs * 255)

            # 适度闭运算与小幅外扩：弥合肩袖细缝，但不向外膨胀破坏真实肩宽和体型
            close_kernel = _ellipse_kernel(max(7, max(h, w) // 64))
            dilate_kernel = _ellipse_kernel(max(9, max(h, w) // 55))
            mask = cv2.morphologyEx(combined, cv2.MORPH_CLOSE, close_kernel)
            mask = cv2.dilate(mask, dilate_kernel, iterations=1)

            # 高斯平滑边缘后二值化，得到贴合体型的自然轮廓
            blur_k = max(h, w) // 50
            blur_k = blur_k if blur_k % 2 == 1 else blur_k + 1
            mask = cv2.GaussianBlur(mask, (blur_k, blur_k), 0)
            mask = (mask >= 100).astype(np.uint8) * 255

        # 二次扣回保护区（脸部/头发/非目标服装）
        mask[strict_protect] = 0

        return Image.fromarray(mask)
