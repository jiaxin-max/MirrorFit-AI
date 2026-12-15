"""轻量环境配置读取（支持系统环境变量与项目 `.env` 文件）。"""

import os
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]


def _read_text_compat(path: Path) -> str:
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "gbk"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="ignore")


def read_dotenv() -> dict[str, str]:
    """读取项目根目录或 backend 目录下的 `.env` 文件。"""
    values: dict[str, str] = {}
    for env_path in (PROJECT_ROOT / ".env", PROJECT_ROOT / "backend" / ".env"):
        if not env_path.is_file():
            continue
        try:
            for raw_line in _read_text_compat(env_path).splitlines():
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, val = line.split("=", 1)
                key = key.strip()
                val = val.strip().strip('"').strip("'")
                if key:
                    values[key] = val
        except OSError:
            continue
    return values


def get_config_value(name: str, default: str = "") -> str:
    env_val = os.environ.get(name, "").strip()
    if env_val:
        return env_val
    return read_dotenv().get(name, default).strip()
