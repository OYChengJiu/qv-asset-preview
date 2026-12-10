"""先用 npm 构建 dist。使用 PATH 中的 fnpack 1.3.4 或更高版本，也可用 --fnpack 指定路径。"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import shutil
import struct
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
ENTRY = "preview.html"
ENTRY_URL = "/app/prismstudio/" + ENTRY
PICKER_CALLBACK = "pick_texture.html"
UNITY_ENTRY = "/app/prismstudio/unity-package"
MAIN_FILE_TYPES = {"fbx", "obj", "glb", "gltf", "sbsar", "spsm", "png", "jpg", "jpeg", "webp", "bmp", "avif", "gif",
                   "3dm", "3ds", "3mf", "amf", "stl", "step", "stp",
                   "tga", "dds", "psd", "hdr", "exr", "wav", "ogg", "mp3", "flac", "midi", "mid"}


# 重写归档权限并替换指定条目的内容。
def rewrite_tar(source, replacements=None, outer=False):
    # Windows 版 fnpack 将普通文件写为 0666，生命周期脚本也受影响。
    # 统一修正内外两层归档中的 Unix 权限，确保安装后的脚本可以执行。
    output = io.BytesIO()
    with tarfile.open(fileobj=source) as src, tarfile.open(
            fileobj=output, mode="w:gz", compresslevel=6) as dest:
        for entry in src:
            stream = src.extractfile(entry) if entry.isfile() else None
            entry.mode = 0o755 if entry.isdir() or (outer and entry.name.startswith("cmd/")) else 0o644
            if replacements and entry.name in replacements:
                data = replacements[entry.name]
                entry.size, stream = len(data), io.BytesIO(data)
            dest.addfile(entry, stream)
    return output.getvalue()


# 准备飞牛安装目录并打包校验后输出 FPK。
def build(fnpack, dist, result):
    if not (dist / "index.html").is_file():
        raise SystemExit("Missing dist/index.html. Run npm ci and npm run build first.")
    # 确认专用解码器的线程和离线 WASM 都随前端构建产出。
    for pattern in ("assets/rhino3dm-*.js", "assets/rhino3dm-*.wasm", "assets/occt-import-js-*.js",
                    "assets/occt-import-js-*.wasm", "assets/texture2ddecoder-*.js", "assets/texture2ddecoder-*.wasm",
                    "assets/image-decode.worker-*.js", "assets/midi-preview.worker-*.js", "engine/step.js"):
        if not any(dist.glob(pattern)):
            raise SystemExit("Missing offline preview asset: " + pattern)
    with tempfile.TemporaryDirectory(prefix="prism-fpk-") as temp:
        stage = Path(temp) / "prismstudio"
        shutil.copytree(ROOT / "fnos", stage, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        (stage / "wizard").mkdir(exist_ok=True)
        for file in (stage / "cmd").iterdir():
            file.chmod(0o755)
        shutil.copytree(dist, stage / "app/www")
        subprocess.run([str(fnpack), "build", "--nosign"], cwd=stage, check=True)
        original = stage / "prismstudio.fpk"
        with tarfile.open(original) as src:
            payload = rewrite_tar(src.extractfile("app.tgz"))
            # 改过权限的 app.tgz 要重新算校验和，飞牛安装时会核对。
            checksum = hashlib.md5(payload).hexdigest().encode()
            manifest, count = re.subn(rb"(?m)^(checksum\s*=\s*)[0-9a-f]{32}",
                                      lambda m: m.group(1) + checksum, src.extractfile("manifest").read())
            if count != 1:
                raise ValueError("Unsupported fnpack manifest checksum")
        with original.open("rb") as src:
            archive = rewrite_tar(src, {"manifest": manifest, "app.tgz": payload}, outer=True)
        # 校验生命周期脚本、fnpack 校验和以及前端文件内容。
        with tarfile.open(fileobj=io.BytesIO(archive)) as outer:
            assert outer.getmember("cmd/main").mode == 0o755
            data = outer.extractfile("app.tgz").read()
            resources = json.load(outer.extractfile("config/resource"))
            installed = {}
            for line in outer.extractfile("manifest").read().decode().splitlines():
                key, sep, value = line.partition("=")
                if sep:
                    installed[key.strip()] = value.strip()
            assert installed.get("version") == json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
            assert installed.get("checksum") == hashlib.md5(data).hexdigest()
            if installed.get("display_name") != "QV素材预览":
                raise ValueError("Incorrect App Center display name")
            if installed.get("desktop_applaunchname") or installed.get("ctl_stop") != "true":
                raise ValueError("Unexpected App Center launch target or disabled service controls")
            if installed.get("appname") != "prismstudio" or installed.get("desktop_uidir") != "ui":
                raise ValueError("Incorrect package identity or file association directory")
            with tarfile.open(fileobj=io.BytesIO(data)) as inner:
                config = json.load(inner.extractfile("ui/config"))
                entries = config[".url"]
                if any(entry.get("icon") != "images/icon_{0}.png" for entry in entries.values()):
                    raise ValueError("Incorrect fnOS entry icon")
                for size, filename in ((64, "ICON.PNG"), (256, "ICON_256.PNG")):
                    icon = outer.extractfile(filename).read()
                    assert icon.startswith(b"\x89PNG\r\n\x1a\n")
                    assert struct.unpack(">II", icon[16:24]) == (size, size)
                    assert inner.extractfile(f"ui/images/icon_{size}.png").read() == icon
                assert inner.extractfile("www/qv_icon.png").read() == outer.extractfile("ICON.PNG").read()
                if any(entry.get("title") != "QV素材预览" for entry in entries.values()):
                    raise ValueError("Incorrect fnOS entry display name")
                main = entries["prismstudio.main"]
                if main["url"] != ENTRY_URL or main.get("allUsers") is not True:
                    raise ValueError("Incorrect fnOS file association entry")
                if any(entry.get("noDisplay") is not True for entry in entries.values()):
                    raise ValueError("Every entry must be hidden from the fnOS desktop")
                if set(main.get("fileTypes", [])) != MAIN_FILE_TYPES:
                    raise ValueError("Preview file associations differ from the expected set")
                unity = entries["prismstudio.unitypackage"]
                if (unity.get("fileTypes") != ["unitypackage"] or unity.get("allUsers") is not True or
                        unity.get("url") != UNITY_ENTRY or unity.get("gatewayPrefix") != UNITY_ENTRY or
                        unity.get("gatewaySocket") != main.get("gatewaySocket")):
                    raise ValueError("Incorrect dedicated Unity package association")
                if "trim.file.userAccess" not in resources.get("api-scope", []):
                    raise ValueError("Missing fnOS file-manager automatic authorization scope")
                index = inner.extractfile("www/index.html").read()
                if "<title>QV素材预览</title>".encode() not in index or b'id="app-version"' not in index:
                    raise ValueError("Incorrect viewer display name or missing version label")
                if b'href="./qv_icon.png"' not in index:
                    raise ValueError("Incorrect browser icon")
                assets = re.findall(rb'(?:src|href)="\./(assets/[^"]+)"', index)
                if not any(ref.endswith(b".js") for ref in assets) or not any(ref.endswith(b".css") for ref in assets):
                    raise ValueError("Expected Vite JS and CSS assets in the published HTML")
                for ref in assets:
                    inner.getmember("www/" + ref.decode())
                main_scripts = re.findall(rb'<script\b[^>]*\bsrc="\./(assets/[^\"]+\.js)"', index)
                if not any(installed["version"].encode() in inner.extractfile("www/" + ref.decode()).read()
                           for ref in main_scripts):
                    raise ValueError("Published frontend version differs from the manifest")
                picker_page = inner.extractfile("www/" + PICKER_CALLBACK).read()
                if b'./pick_texture_return.js' not in picker_page:
                    raise ValueError("Texture selection callback script missing")
                inner.getmember("www/pick_texture_return.js")
                scripts = (m for m in inner if m.isfile() and m.name.startswith("www/assets/")
                           and m.name.endswith(".js"))
                callbacks = {ENTRY_URL.encode(), ("/app/prismstudio/" + PICKER_CALLBACK).encode()}
                for script in scripts:
                    js = inner.extractfile(script).read()
                    callbacks = {url for url in callbacks if url not in js}
                    if not callbacks:
                        break
                if callbacks:
                    raise ValueError("Published JS lacks this release's authorization return URLs; rebuild dist")
                for file in dist.rglob("*"):
                    if file.is_file():
                        key = "www/" + file.relative_to(dist).as_posix()
                        assert inner.extractfile(key).read() == file.read_bytes(), key
        result.write_bytes(archive)
        print(f"{result} ({len(archive):,} bytes)")
        print("SHA-256", hashlib.sha256(archive).hexdigest())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fnpack", default=shutil.which("fnpack"))
    parser.add_argument("--dist", type=Path, default=ROOT / "dist")
    parser.add_argument("--out", type=Path, default=ROOT / "QV素材预览.fpk")
    args = parser.parse_args()
    if not args.fnpack:
        parser.error("Pass --fnpack PATH or put the official fnpack tool on PATH.")
    build(Path(args.fnpack).resolve(), args.dist.resolve(), args.out.resolve())
