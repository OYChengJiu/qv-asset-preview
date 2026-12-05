"""fnOS unified gateway. Serves the bundled viewer and read-only, ACL-checked assets."""
import http.client
import errno
import hashlib
import hmac
import itertools
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
import socket
import socketserver
import stat
import struct
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, unquote, urlsplit
from texture_preview_v21 import texture_preview

APP = "prismstudio"
PREFIX = "/app/" + APP
API_SOCKET = "/var/run/trim_open_gateway_apiscope.socket"
DEST = Path(__file__).resolve().parent
WWW = DEST / "www"
IMAGES = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif"}
FILE_ENTRY_TYPES = IMAGES | {".fbx", ".obj", ".glb", ".gltf", ".sbsar", ".spsm", ".unitypackage"}
TYPES = FILE_ENTRY_TYPES | {".mtl", ".bin", ".ktx2"}
MAX_FILE = 512 * 1024 * 1024
MAX_UNITY_PACKAGE = 4 * 1024 ** 3
CHANNELS = {"preview", "thumbnail", "basecolor", "basecolour", "diffuse", "color", "albedo",
            "normal", "normalgl", "normaldx", "normalopengl", "normaldirectx",
            "roughness", "metallic", "metalness", "ao", "ambientocclusion",
            "emissive", "emission", "orm", "occlusionroughnessmetallic", "basemap", "metallicsmoothness"}
APP_PRIVATE = {"@appcenter", "@appconf", "@appdata", "@apptemp", "@apphome"}
FBX_CHANNELS = CHANNELS | {"compmask", "comemask"}
DIRECTORY_SOURCES = IMAGES | {".obj", ".fbx", ".gltf", ".glb", ".sbsar", ".spsm"}
PAGE_SCAN = 128
ACL_BATCH = 32
CURSOR_KEY = os.urandom(32)


class AccessError(Exception):
    messages = {
        "PATH": (400, "仅支持存储卷中的素材文件及已授权的挂载目录。请检查路径、扩展名和链接目标。"),
        "NOT_FOUND": (404, "文件不存在或已移动，请重新选择。"),
        "PACKAGE_DENIED": (403, "应用账号无法读取此文件或其上级目录，请在飞牛中授权后重试。"),
        "GRANT_REQUIRED": (403, "外接或远程挂载的素材需要先授权所在目录。"),
        "DIRECTORY_GRANT_REQUIRED": (403, "请授权当前浏览的目录，以便选择其中的贴图。"),
        "USER_ACL": (403, "飞牛未确认当前账号可读取所选素材，请检查账号权限和应用授权。"),
        "GATEWAY_IDENTITY": (403, "无法确认飞牛网关的登录身份，请从飞牛桌面重新打开。"),
        "RUNTIME_IDENTITY": (503, "应用运行身份异常，请检查QV素材预览的启动状态。"),
        "PLATFORM_API": (503, "无法查询飞牛文件权限，请检查系统版本与应用运行状态。"),
        "CHANGED": (409, "素材路径在读取时发生变化，请重新打开。"),
        "UNITY_PACKAGE_TOO_LARGE": (413, "Unity 资源包的压缩文件大小上限为 4 GiB。"),
        "TOO_LARGE": (413, "单文件超过 512 MiB，请拆分或压缩后预览。"),
    }

    def __init__(self, code):
        self.status, message = self.messages[code]
        self.code = code
        super().__init__(message)


def fail(code):
    raise AccessError(code)


class APIConnection(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(6)
        self.sock.connect(API_SOCKET)


def fnos(method, data):
    token = os.environ.get("TRIM_API_TOKEN")
    if not token:
        fail("PLATFORM_API")
    conn = APIConnection("localhost")
    try:
        body = json.dumps({"req": "trim.file." + method, "appName": APP, "data": data})
        conn.request("POST", "/api/v1/trimapp", body=body, headers={
            "Content-Type": "application/json", "Authorization": "Bearer " + token})
        response = conn.getresponse()
        result = json.loads(response.read(1024 * 1024))
        if response.status != 200 or not isinstance(result, dict) or result.get("code") != 0:
            fail("PLATFORM_API")
        return result["data"]
    except (OSError, ValueError, KeyError, http.client.HTTPException):
        fail("PLATFORM_API")
    finally:
        conn.close()


def acl(uid, paths):
    rows = fnos("checkUserACL", {"uid": uid, "path": [str(p) for p in paths]})
    if not isinstance(rows, list):
        fail("PLATFORM_API")
    return {row["path"] for row in rows if isinstance(row, dict) and isinstance(row.get("path"), str)
            and row.get("readable") is True}


def configured_root(uid, logical, real):
    # An alias under a grant must resolve inside the same grant. Ignore stale mounts.
    for req, data in (("getSharedAccessibleFolders", {}), ("getUserAccessibleFolders", {"uid": uid})):
        result = fnos(req, data)
        if not isinstance(result, dict) or not isinstance(result.get("paths"), list):
            fail("PLATFORM_API")
        for value in result["paths"]:
            if not isinstance(value, str) or not value.startswith("/"):
                continue
            root = Path(value)
            try:
                canonical = root.resolve(strict=True)
            except (OSError, RuntimeError):
                continue
            if canonical == Path("/") or not real.is_relative_to(canonical):
                continue
            if logical.is_relative_to(root):
                return root
            if logical.is_relative_to(canonical):
                return canonical
    return None


def volume_root(path):
    return Path("/", path.parts[1]) if len(path.parts) >= 2 and re.fullmatch(r"vol[0-9]+", path.parts[1]) else None


def external_mount(path):
    # Require an actual storage mount; the root filesystem is not a fallback.
    if not any(path.is_relative_to(p) for p in ("/mnt", "/media", "/run/media")):
        return False
    with open("/proc/self/mountinfo", encoding="utf-8", errors="surrogateescape") as info:
        for row in info:
            fields = row.split()
            if len(fields) < 7:
                continue
            point = Path(re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), fields[4]))
            if point not in (Path("/"), Path("/run")) and path.is_relative_to(point):
                return True
    return False


def parse_path(value, folder=False):
    p = Path(value)
    if (not value.startswith("/") or value.startswith("//") or "\x00" in value or ".." in p.parts
            or (not folder and p.suffix.lower() not in TYPES)):
        fail("PATH")
    if not (volume_root(p) or any(p.is_relative_to(d) for d in ("/mnt", "/media", "/run/media"))):
        fail("PATH")
    return p


def storage_target(uid, logical, folder=False):
    real = logical.resolve(strict=True)
    if not folder and real.suffix.lower() not in TYPES:
        fail("PATH")
    vol = volume_root(logical)
    if vol:
        boundary = vol.resolve(strict=True)
        if not real.is_relative_to(boundary):
            fail("PATH")
        suffix = real.relative_to(boundary).parts
        if suffix and suffix[0] in APP_PRIVATE:
            fail("PATH")
        if boundary != vol and not (volume_root(boundary) or external_mount(boundary)):
            fail("PATH")
    elif not external_mount(real):
        fail("PATH")
    else:
        # fnOS file-manager opens can grant just the file. This permission
        # never appears in the folder grant lists. For a direct file entry,
        # authorize_fd verifies effective package access and the user's ACL.
        # Directory opens, importer-only sidecars and aliases retain their
        # existing requirement for an explicitly configured root.
        direct_file = not folder and logical == real and real.suffix.lower() in FILE_ENTRY_TYPES
        if not direct_file and not configured_root(uid, logical, real):
            fail("GRANT_REQUIRED")
    return real


def check_runtime_user():
    import pwd
    try:
        expected = pwd.getpwnam(APP).pw_uid
    except KeyError:
        fail("RUNTIME_IDENTITY")
    if expected == 0 or os.geteuid() != expected:
        fail("RUNTIME_IDENTITY")


def open_pinned(real, folder):
    # Resolve preceding directory components through pinned fds rather than traversing
    # the absolute string again. A replaced component cannot redirect this open.
    directory_flags = os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW
    parent = os.open("/", directory_flags)
    try:
        for part in real.parts[1:-1]:
            child = os.open(part, directory_flags, dir_fd=parent)
            os.close(parent)
            parent = child
        flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW
        if folder:
            flags |= os.O_DIRECTORY
        return os.open(real.name, flags, dir_fd=parent)
    finally:
        os.close(parent)


def authorize_fd(uid, logical, folder=False):
    check_runtime_user()
    real = storage_target(uid, logical, folder)
    fd = open_pinned(real, folder)
    try:
        info = os.fstat(fd)
        if not (stat.S_ISDIR(info.st_mode) if folder else stat.S_ISREG(info.st_mode)):
            fail("PATH")
        if os.readlink(f"/proc/self/fd/{fd}") != str(real):
            fail("CHANGED")
        # fnOS documents file grants via the real app user's read permission; only
        # directory grants are returned by the accessible-folders APIs.
        checks = [logical]
        vol = volume_root(logical)
        # A simple mount-root alias is the same kernel path. For a symlink beneath
        # a grant, also check the target's own fnOS ACL so the alias cannot elevate access.
        if logical != real:
            root = vol or configured_root(uid, logical, real)
            if not root or root.resolve() / logical.relative_to(root) != real:
                checks.append(real)
        if not set(map(str, checks)).issubset(acl(uid, checks)):
            fail("USER_ACL")
        if (logical.resolve(strict=True) != real or not os.path.samestat(info, logical.stat())
                or os.fstat(fd).st_ctime_ns != info.st_ctime_ns):
            fail("CHANGED")
        return fd, info.st_size
    except BaseException:
        os.close(fd)
        raise


def related_name(primary, candidate, model):
    stem, name = primary.stem.casefold(), candidate.stem.casefold()
    if name == stem:
        return True
    if not name.startswith(stem):
        return False
    suffix = name[len(stem):]
    channels = FBX_CHANNELS if model else CHANNELS
    if re.sub(r"[. _-]", "", suffix) in channels:
        return True
    # Exporters often add the material-slot name between the model stem and channel.
    return model and suffix[0] in " ._-" and re.split(r"[. _-]+", suffix)[-1] in channels


def matching_images(uid, primary, directory, model, children=False):
    if not configured_root(uid, directory, directory.resolve(strict=True)):
        return [], []
    fd, _ = authorize_fd(uid, directory, folder=True)
    try:
        candidates = []
        folders = []
        with os.scandir(fd) as entries:
            for entry in entries:
                p = directory / entry.name
                if children and entry.name.casefold() == "textures" and entry.is_dir(follow_symlinks=False):
                    folders.append(p)
                    continue
                if p.suffix.lower() not in IMAGES or not entry.is_file(follow_symlinks=False):
                    continue
                if len(candidates) < 40 and related_name(primary, p, model):
                    candidates.append(p)
        allowed = acl(uid, candidates) if candidates else set()
        if not os.path.samestat(os.fstat(fd), directory.stat()):
            fail("CHANGED")
        return [p for p in candidates if str(p) in allowed], sorted(folders)[:4]
    finally:
        os.close(fd)


def material_companions(uid, path):
    if path.suffix.lower() not in (".sbsar", ".spsm", ".fbx"):
        return []
    model = path.suffix.lower() == ".fbx"
    assets, folders = matching_images(uid, path, path.parent, model, children=model)
    for folder in folders:
        try:
            extra, _ = matching_images(uid, path, folder, model)
        except (AccessError, PermissionError, FileNotFoundError):
            continue
        assets.extend(extra)
    return sorted(str(p.relative_to(path.parent)) for p in assets)[:80]


def valid_segment(name):
    return (name not in ("", ".", "..") and "\\" not in name and "/" not in name
            and all(ord(c) >= 32 and ord(c) != 127 and not 0xd800 <= ord(c) <= 0xdfff for c in name))


def directory_cursor(uid, directory, info, offset):
    # Bind the pagination position to this directory snapshot and authenticated user.
    body = json.dumps([uid, str(directory), info.st_dev, info.st_ino, info.st_ctime_ns, offset]).encode()
    return f"{offset:x}." + hmac.digest(CURSOR_KEY, body, "sha256").hex()[:24]


def model_directory(uid, model, model_fd, relative, cursor):
    if model.suffix.lower() not in DIRECTORY_SOURCES:
        fail("PATH")
    parts = relative.split("/") if relative else []
    if len(relative.encode()) > 4096 or not all(valid_segment(name) for name in parts):
        fail("PATH")
    # A volume's mount-root alias is recognized by fnOS. Disallow symlinks below
    # the mount, including symlinked model files or any selected subdirectory.
    vol = volume_root(model)
    actual_model = Path(os.readlink(f"/proc/self/fd/{model_fd}"))
    expected_model = vol.resolve(strict=True) / model.relative_to(vol) if vol else model
    if actual_model != expected_model or not os.path.samestat(os.fstat(model_fd), model.stat()):
        fail("PATH")
    parent, real_parent = model.parent, actual_model.parent
    directory = parent.joinpath(*parts)
    real = real_parent.joinpath(*parts)
    if directory.resolve(strict=True) != real:
        fail("PATH")
    granted = configured_root(uid, directory, real)
    if not granted:
        fail("DIRECTORY_GRANT_REQUIRED")
    # Check ancestors inside the granted subtree. Granting Textures alone does
    # not grant listing the model's parent, or require granting that parent.
    if parts:
        ancestors = []
        ancestor = parent
        for name in parts:
            if ancestor.is_relative_to(granted):
                ancestors.append(ancestor)
            ancestor /= name
        for i in range(0, len(ancestors), ACL_BATCH):
            batch = ancestors[i:i + ACL_BATCH]
            if not set(map(str, batch)).issubset(acl(uid, batch)):
                fail("USER_ACL")
    fd, _ = authorize_fd(uid, directory, folder=True)
    try:
        if os.readlink(f"/proc/self/fd/{fd}") != str(real):
            fail("CHANGED")
        info = os.fstat(fd)
        offset = 0
        if cursor:
            if not re.fullmatch(r"[0-9a-f]{1,16}\.[0-9a-f]{24}", cursor):
                fail("PATH")
            offset = int(cursor.split(".")[0], 16)
            if not hmac.compare_digest(cursor, directory_cursor(uid, directory, info, offset)):
                fail("CHANGED")
        candidates = []
        with os.scandir(fd) as scan:
            # Resume the same snapshot in filesystem iteration order. Skipped
            # entries receive no stat, ACL request, file open or data read.
            page = list(itertools.islice(scan, offset, offset + PAGE_SCAN + 1))
            for entry in page[:PAGE_SCAN]:
                if not valid_segment(entry.name) or (directory == vol and entry.name in APP_PRIVATE):
                    continue
                child = directory / entry.name
                is_dir = entry.is_dir(follow_symlinks=False)
                if is_dir or (child.suffix.lower() in IMAGES and entry.is_file(follow_symlinks=False)):
                    candidates.append((child, is_dir))
        allowed = set()
        for i in range(0, len(candidates), ACL_BATCH):
            allowed.update(acl(uid, [child for child, _ in candidates[i:i + ACL_BATCH]]))
        if (directory.resolve(strict=True) != real or not os.path.samestat(info, directory.stat())
                or os.fstat(fd).st_ctime_ns != info.st_ctime_ns):
            fail("CHANGED")
        entries = [{"name": child.name, "directory": is_dir} for child, is_dir in candidates if str(child) in allowed]
        more = len(page) > PAGE_SCAN
        return {"entries": entries, "nextCursor": directory_cursor(uid, directory, info, offset + PAGE_SCAN) if more else None}
    finally:
        os.close(fd)


def trusted_proxy(peer):
    # The official OpenAPI socket is owned by the system. Its live peer identifies
    # the gateway account on systems that use the same service for both sockets.
    if peer == 0:
        return True
    import pwd
    for name in ("www-data", "nginx"):
        try:
            if pwd.getpwnam(name).pw_uid == peer and 0 < peer < 1000:
                return True
        except KeyError:
            pass
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as api:
            api.settimeout(2)
            api.connect(API_SOCKET)
            _, gateway, _ = struct.unpack("3i", api.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            return peer == gateway
    except OSError:
        return False


def gateway_uid(conn, headers):
    ids = headers.get_all("X-Trim-Userid") or []
    if (len(ids) != 1 or not re.fullmatch(r"[1-9][0-9]{0,9}", ids[0])
            or int(ids[0]) >= 2**32 - 1):
        fail("GATEWAY_IDENTITY")
    _, peer, _ = struct.unpack("3i", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    if not trusted_proxy(peer):
        fail("GATEWAY_IDENTITY")
    return int(ids[0])



class Handler(BaseHTTPRequestHandler):
    def address_string(self):
        return "local"

    def log_request(self, code="-", size="-"):
        pass  # File names are private, and startup errors go to the lifecycle log.

    def headers_for(self, code, mime, size, *, cache="private, no-store", etag=None):
        self.send_response(code)
        if code not in (204, 304):
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", cache)
        if etag:
            self.send_header("ETag", etag)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        self.end_headers()

    def reply(self, code, data):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.headers_for(code, "application/json;charset=utf-8", len(body))
        self.wfile.write(body)

    def do_GET(self):
        try:
            url = urlsplit(self.path)
            path = unquote(url.path)
            if path in (PREFIX, PREFIX + "/unity-package/"):
                target = PREFIX + "/" if path == PREFIX else PREFIX + "/unity-package"
                self.send_response(307)
                self.send_header("Location", target + ("?" + url.query if url.query else ""))
                self.end_headers()
                return
            if not path.startswith(PREFIX + "/"):
                return self.reply(404, {"error": "入口不存在"})
            rel = path[len(PREFIX) + 1:] or "index.html"
            if rel == "unity-package":
                rel = "index.html"
            if rel in ("api/file", "api/companions", "api/model-directory"):
                uid = gateway_uid(self.connection, self.headers)
                query = parse_qs(url.query)
                asset = parse_path(query.get("path", [""])[0])
                fd, size = authorize_fd(uid, asset)
                with os.fdopen(fd, "rb") as source:
                    if rel == "api/model-directory":
                        return self.reply(200, model_directory(uid, asset, fd,
                            query.get("folder", [""])[0], query.get("cursor", [""])[0]))
                    if rel == "api/companions":
                        return self.reply(200, material_companions(uid, asset))
                    # Unity package listings stream to the worker, which skips asset bodies.
                    if asset.suffix.lower() == ".unitypackage":
                        if size > MAX_UNITY_PACKAGE:
                            fail("UNITY_PACKAGE_TOO_LARGE")
                    elif size > MAX_FILE:
                        fail("TOO_LARGE")
                    # The descriptor and both permission checks precede revalidation, even for a 304.
                    info = os.fstat(fd)
                    stamp = f"{info.st_dev}:{info.st_ino}:{info.st_size}:{info.st_mtime_ns}:{info.st_ctime_ns}"
                    preview = query.get("preview", [""])[0]
                    if preview:
                        if preview not in ("96", "512") or asset.suffix.lower() not in IMAGES:
                            fail("PATH")
                        data = texture_preview(source, stamp, int(preview))
                        if data is None:
                            return self.headers_for(204, None, None)
                        self.headers_for(200, "image/png", len(data))
                        self.wfile.write(data)
                        return
                    etag = '"' + hashlib.blake2s(stamp.encode(), digest_size=16).hexdigest() + '"'
                    validators = (v.strip().removeprefix("W/") for v in self.headers.get("If-None-Match", "").split(","))
                    if any(v in (etag, "*") for v in validators):
                        return self.headers_for(304, None, None, etag=etag)
                    self.headers_for(200, "application/octet-stream", size, etag=etag)
                    shutil.copyfileobj(source, self.wfile, 128 * 1024)
                return
            static = (WWW / rel).resolve()
            if not static.is_relative_to(WWW) or not static.is_file():
                return self.reply(404, {"error": "资源不存在"})
            mime = {".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm"}.get(
                static.suffix, mimetypes.guess_type(static.name)[0] or "application/octet-stream")
            with static.open("rb") as source:
                # Vite puts a content hash in these filenames. Entry pages stay fresh after upgrades.
                immutable = re.fullmatch(r"assets/[^/]+-[A-Za-z0-9_-]{8}\.(?:js|css|wasm)", rel)
                self.headers_for(200, mime, os.fstat(source.fileno()).st_size,
                                 cache="private, max-age=31536000, immutable" if immutable else "private, no-store")
                shutil.copyfileobj(source, self.wfile, 128 * 1024)
        except (BrokenPipeError, ConnectionResetError):
            return
        except AccessError as exc:
            self.reply(exc.status, {"code": exc.code, "error": str(exc)})
        except (OSError, ValueError, RuntimeError) as exc:
            if isinstance(exc, PermissionError):
                code = "PACKAGE_DENIED"
            elif isinstance(exc, OSError) and exc.errno in (errno.ENOENT, errno.ENOTDIR):
                code = "NOT_FOUND"
            else:
                code = "PATH"
            detail = AccessError(code)
            self.reply(detail.status, {"code": detail.code, "error": str(detail)})


if __name__ == "__main__":
    class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
        daemon_threads = True
        request_queue_size = 32

    socket_path = DEST / "app.sock"
    socket_path.unlink(missing_ok=True)
    with Server(str(socket_path), Handler) as server:
        os.chmod(socket_path, 0o666)
        server.serve_forever()
