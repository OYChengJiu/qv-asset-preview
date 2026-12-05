"""Download and verify the two Pillow wheels used by the fnOS package."""
import hashlib
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

PILLOW_VERSION = "13.0.0"
WHEELS = {
    "x86_64": "42d63be3af4f9b951b199b0a9d23365d37ab14687e6d77b74940432c8515c4ca",
    "aarch64": "8bf295fe459343bc6093c8e5e0df60bfa189e0fcb775a22e2c2488fdeccc6c0d",
}
DEST = Path(__file__).resolve().parents[1] / "fnos/app/texture_vendor"

with TemporaryDirectory(prefix="qv-pillow-") as temp:
    for architecture, expected in WHEELS.items():
        download = Path(temp) / architecture
        download.mkdir()
        subprocess.run([
            sys.executable, "-m", "pip", "download", "--index-url", "https://pypi.org/simple",
            "--only-binary=:all:", "--no-deps", "--platform", f"manylinux_2_28_{architecture}",
            "--python-version", "3.12", "--implementation", "cp", "--abi", "cp312",
            "--dest", str(download), f"Pillow=={PILLOW_VERSION}",
        ], check=True)
        wheel, = download.glob("*.whl")
        with wheel.open("rb") as handle:
            digest = hashlib.file_digest(handle, "sha256").hexdigest()
        if digest != expected:
            raise SystemExit(f"Unexpected checksum for {wheel.name}")
        with ZipFile(wheel) as archive:
            archive.extractall(DEST / architecture)
