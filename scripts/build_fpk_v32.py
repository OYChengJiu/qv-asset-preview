"""Build dist with npm first. Use fnpack 1.3.4+ from PATH or --fnpack PATH."""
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
ENTRY = "preview_v32.html"
ENTRY_ALIASES = (ENTRY, "preview_v31.html", "preview_v30.html", "preview_v29.html", "preview_v28.html", "preview_v27.html", "preview_v26.html", "preview_v25.html", "preview_v24.html", "preview_v23.html", "preview_v22.html", "preview_v21.html", "preview_v20.html", "preview_v19.html", "preview_v18.html", "preview_v17.html", "preview_v16.html", "preview_v15.html", "preview_v14.html", "preview_v13.html", "preview_v12.html", "preview_v11.html", "preview_v10.html", "preview_v09.html", "preview_v08.html", "preview_v07.html", "preview_v06.html", "preview_v05.html")
ENTRY_URL = "/app/prismstudio/" + ENTRY
PICKER_CALLBACK = "pick_texture_v32.html"
LEGACY_PICKER_VERSIONS = ("v06", "v07", "v08", "v09", "v10", "v11", "v12", "v13", "v14", "v15", "v16", "v17", "v18", "v19", "v20", "v21", "v22", "v23", "v24", "v25", "v26", "v27", "v28", "v29", "v30", "v31")
UNITY_ENTRY = "/app/prismstudio/unity-package"
MAIN_FILE_TYPES = {"fbx", "obj", "glb", "gltf", "sbsar", "spsm", "png", "jpg", "jpeg", "webp", "bmp", "avif", "gif"}


def rewrite_tar(source, replacements=None, outer=False):
    # fnpack on Windows emits 0666 regular files, including lifecycle scripts.
    # Normalize both archives so the installed files have their intended Unix modes.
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


def build(fnpack, dist, result):
    if not (dist / "index.html").is_file():
        raise SystemExit("Missing dist/index.html. Run npm ci and npm run build first.")
    with tempfile.TemporaryDirectory(prefix="prism-fpk-") as temp:
        stage = Path(temp) / "prismstudio"
        shutil.copytree(ROOT / "fnos", stage, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        (stage / "wizard").mkdir(exist_ok=True)
        for file in (stage / "cmd").iterdir():
            file.chmod(0o755)
        shutil.copytree(dist, stage / "app/www")
        # Current and earlier file associations and pending grant callbacks load one build.
        www = stage / "app/www"
        for name in ENTRY_ALIASES:
            shutil.copyfile(www / "index.html", www / name)
        # Older viewers can finish a pending texture grant during an upgrade.
        for version in LEGACY_PICKER_VERSIONS:
            shutil.copyfile(www / PICKER_CALLBACK, www / f"pick_texture_{version}.html")
            shutil.copyfile(www / "pick_texture_return_v32.js", www / f"pick_texture_return_{version}.js")
        subprocess.run([str(fnpack), "build", "--nosign"], cwd=stage, check=True)
        original = stage / "prismstudio.fpk"
        with tarfile.open(original) as src:
            payload = rewrite_tar(src.extractfile("app.tgz"))
            checksum = hashlib.md5(payload).hexdigest().encode()
            manifest, count = re.subn(rb"(?m)^(checksum\s*=\s*)[0-9a-f]{32}",
                                      lambda m: m.group(1) + checksum, src.extractfile("manifest").read())
            if count != 1:
                raise ValueError("Unsupported fnpack manifest checksum")
        with original.open("rb") as src:
            archive = rewrite_tar(src, {"manifest": manifest, "app.tgz": payload}, outer=True)
        # Verify package scripts, fnpack's checksum and every byte of the frontend.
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
                if any(entry.get("icon") != "images/icon_v13_{0}.png" for entry in entries.values()):
                    raise ValueError("Incorrect fnOS entry icon")
                for size, filename in ((64, "ICON.PNG"), (256, "ICON_256.PNG")):
                    icon = outer.extractfile(filename).read()
                    assert icon.startswith(b"\x89PNG\r\n\x1a\n")
                    assert struct.unpack(">II", icon[16:24]) == (size, size)
                    for prefix in ("icon_v13", "icon"):
                        assert inner.extractfile(f"ui/images/{prefix}_{size}.png").read() == icon
                assert inner.extractfile("www/qv_icon_v13.png").read() == outer.extractfile("ICON.PNG").read()
                if any(entry.get("title") != "QV素材预览" for entry in entries.values()):
                    raise ValueError("Incorrect fnOS entry display name")
                main = entries["prismstudio.main"]
                if main["url"] != ENTRY_URL or main.get("allUsers") is not True:
                    raise ValueError("Incorrect fnOS file association entry")
                if any(entry.get("noDisplay") is not True for entry in entries.values()):
                    raise ValueError("Every entry must be hidden from the fnOS desktop")
                if set(main.get("fileTypes", [])) != MAIN_FILE_TYPES:
                    raise ValueError("Model, texture or material associations changed")
                unity = entries["prismstudio.unitypackage"]
                if (unity.get("fileTypes") != ["unitypackage"] or unity.get("allUsers") is not True or
                        unity.get("url") != UNITY_ENTRY or unity.get("gatewayPrefix") != UNITY_ENTRY or
                        unity.get("gatewaySocket") != main.get("gatewaySocket")):
                    raise ValueError("Incorrect dedicated Unity package association")
                if "trim.file.userAccess" not in resources.get("api-scope", []):
                    raise ValueError("Missing fnOS file-manager automatic authorization scope")
                index = inner.extractfile("www/index.html").read()
                if "<title>QV素材预览</title>".encode() not in index or (
                        f"QV素材预览 · {installed['version']}（v32）".encode() not in index):
                    raise ValueError("Incorrect viewer display name or version")
                if b'href="./qv_icon_v13.png"' not in index:
                    raise ValueError("Incorrect browser icon")
                for name in ENTRY_ALIASES:
                    if inner.extractfile("www/" + name).read() != index:
                        raise ValueError("Registered and legacy HTML entry contents differ: " + name)
                assets = re.findall(rb'(?:src|href)="\./(assets/[^"]+)"', index)
                if not any(ref.endswith(b".js") for ref in assets) or not any(ref.endswith(b".css") for ref in assets):
                    raise ValueError("Expected Vite JS and CSS assets in the published HTML")
                for ref in assets:
                    inner.getmember("www/" + ref.decode())
                picker_page = inner.extractfile("www/" + PICKER_CALLBACK).read()
                if b'./pick_texture_return_v32.js' not in picker_page:
                    raise ValueError("Texture selection callback script missing")
                for version in LEGACY_PICKER_VERSIONS:
                    if (inner.extractfile(f"www/pick_texture_{version}.html").read() != picker_page or
                            inner.extractfile(f"www/pick_texture_return_{version}.js").read() !=
                            inner.extractfile("www/pick_texture_return_v32.js").read()):
                        raise ValueError(f"Missing {version} texture picker compatibility")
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
    parser.add_argument("--out", type=Path, default=ROOT / "QV素材预览_v32.fpk")
    args = parser.parse_args()
    if not args.fnpack:
        parser.error("Pass --fnpack PATH or put the official fnpack tool on PATH.")
    build(Path(args.fnpack).resolve(), args.dist.resolve(), args.out.resolve())
