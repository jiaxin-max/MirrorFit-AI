"""下载 CatVTON 推理所需权重（通过 hf-mirror 镜像）。

下载内容：
- booksforcharlie/stable-diffusion-inpainting  (SD 1.5 inpainting 基座)
- stabilityai/sd-vae-ft-mse                    (VAE)
- zhengchong/CatVTON 的 mix-48k-1024 注意力权重（跳过 DensePose/SCHP/Flux）

用法：.venv/Scripts/python.exe backend/scripts/download_weights.py
"""

import os

os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")

from huggingface_hub import snapshot_download

MODELS_DIR = r"d:/MirrorFit AI/models"

DOWNLOADS = [
    ("booksforcharlie/stable-diffusion-inpainting", "stable-diffusion-inpainting", None),
    ("stabilityai/sd-vae-ft-mse", "sd-vae-ft-mse", None),
    ("zhengchong/CatVTON", "catvton", ["mix-48k-1024/*"]),
    # MaskFree 版本（无需掩码，集成更简单）
    ("timbrooks/instruct-pix2pix", "instruct-pix2pix", None),
    ("zhengchong/CatVTON-MaskFree", "catvton-maskfree", ["mix-48k-1024/*"]),
]


def main() -> None:
    for repo_id, name, allow_patterns in DOWNLOADS:
        target = os.path.join(MODELS_DIR, name)
        print(f"[download] {repo_id} -> {target} (patterns={allow_patterns})", flush=True)
        snapshot_download(
            repo_id=repo_id,
            local_dir=target,
            allow_patterns=allow_patterns,
        )
        print(f"[done] {name}", flush=True)


if __name__ == "__main__":
    main()
