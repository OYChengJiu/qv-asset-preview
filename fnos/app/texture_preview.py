"""从已授权且已打开的文件生成小尺寸无损预览图。"""
import io
import platform
import sys
from collections import OrderedDict
from pathlib import Path
from threading import BoundedSemaphore, Lock

vendor = Path(__file__).resolve().parent / "texture_vendor" / platform.machine()
if vendor.is_dir():
    sys.path.insert(0, str(vendor))
try:
    from PIL import Image
except ImportError:
    Image = None

_jobs = BoundedSemaphore(2)
_cache_lock = Lock()
_cache = OrderedDict()
_cache_bytes = 0


# 从已授权的文件生成小尺寸无损贴图预览。
def texture_preview(source, stamp, edge):
    global _cache_bytes
    if Image is None:
        return None
    key = stamp, edge
    with _cache_lock:
        saved = _cache.get(key)
        if saved is not None:
            _cache.move_to_end(key)
            return saved
    if not _jobs.acquire(timeout=2):
        return None
    try:
        with Image.open(source) as picture:
            width, height = picture.size
            longest = max(width, height)
            if longest <= edge or width * height > 64 * 1024 * 1024:
                return None
            if getattr(picture, "is_animated", False):
                return None
            size = (max(1, round(width * edge / longest)), max(1, round(height * edge / longest)))
            mode = "RGBA" if "A" in picture.getbands() or "transparency" in picture.info else "RGB"
            if picture.mode in ("1", "L") and mode != "RGBA":
                mode = "L"
            image = picture.convert(mode)
            if mode == "RGBA":
                # 打包贴图中透明度为零的像素仍可能包含非零的 RGB 数据。
                image = Image.merge(mode, [band.resize(size, Image.Resampling.BOX) for band in image.split()])
            else:
                image = image.resize(size, Image.Resampling.BOX)
            output = io.BytesIO()
            image.save(output, format="PNG", compress_level=1)
            data = output.getvalue()
    except (OSError, ValueError, Image.DecompressionBombError):
        return None
    finally:
        _jobs.release()
    with _cache_lock:
        if key not in _cache:
            _cache[key] = data
            _cache_bytes += len(data)
            while _cache_bytes > 32 * 1024 * 1024 or len(_cache) > 96:
                _cache_bytes -= len(_cache.popitem(last=False)[1])
    return data
