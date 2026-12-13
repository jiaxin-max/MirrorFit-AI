"""CatVTON 与 SCHP 推理子模块。"""

import os
import sys

_VTON_DIR = os.path.dirname(os.path.abspath(__file__))
if _VTON_DIR not in sys.path:
    sys.path.insert(0, _VTON_DIR)
