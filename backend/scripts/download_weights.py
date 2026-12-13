"""下载 CatVTON 推理所需权重（通过 hf-mirror 镜像）。

下载内容：
- booksforcharlie/stable-diffusion-inpainting  (SD 1.5 inpainting 基座)
- stabilityai/sd-vae-ft-mse                    (VAE)
- zhengchong/CatVTON 的 mix-48k-1024 注意力权重

说明：SCHP 人体解析权重需确保存在于 models/catvton/SCHP/exp-schp-201908301523-atr.pth。

用法：.venv/Scripts/python.exe backend/scripts/download_weights.py
"""

import os
from pathlib import Path

os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")

from huggingface_hub import snapshot_download

PROJECT_ROOT = Path(__file__).resolve().parents[2]
MODELS_DIR = Path(os.environ.get("MIRRORFIT_MODELS_DIR", PROJECT_ROOT / "models"))

DOWNLOADS = [
    ("booksforcharlie/stable-diffusion-inpainting", "stable-diffusion-inpainting", None),
    ("stabilityai/sd-vae-ft-mse", "sd-vae-ft-mse", None),
    ("zhengchong/CatVTON", "catvton", ["mix-48k-1024/*"]),
]


def main() -> None:
    for repo_id, name, allow_patterns in DOWNLOADS:
        target = MODELS_DIR / name
        print(f"[download] {repo_id} -> {target} (patterns={allow_patterns})", flush=True)
        snapshot_download(
            repo_id=repo_id,
            local_dir=str(target),
            allow_patterns=allow_patterns,
        )
        print(f"[done] {name}", flush=True)

    schp_ckpt = MODELS_DIR / "catvton" / "SCHP" / "exp-schp-201908301523-atr.pth"
    if not schp_ckpt.is_file():
        print(f"[warn] 未检测到 SCHP ATR 权重：{schp_ckpt}", flush=True)


if __name__ == "__main__":
    main()
