"""飞牛统一网关，提供随应用部署的预览页面和经过访问权限校验的只读素材。"""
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
from texture_preview import texture_preview

APP = "prismstudio"
PREFIX = "/app/" + APP
API_SOCKET = "/var/run/trim_open_gateway_apiscope.socket"
DEST = Path(__file__).resolve().parent
WWW = DEST / "www"
IMAGES = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif"}
MODELS = {".fbx", ".obj", ".glb", ".gltf", ".3dm", ".3ds", ".3mf", ".amf", ".stl", ".step", ".stp"}
DIRECTORY_SOURCES = IMAGES | MODELS | {".sbsar", ".spsm"}
FILE_ENTRY_TYPES = DIRECTORY_SOURCES | {".unitypackage", ".tga", ".dds", ".psd", ".hdr", ".exr",
                                        ".wav", ".ogg", ".mp3", ".flac", ".midi", ".mid"}
TYPES = FILE_ENTRY_TYPES | {".mtl", ".bin", ".ktx2"}
MAX_FILE = 512 * 1024 * 1024
MAX_UNITY_PACKAGE = 4 * 1024 ** 3
CHANNELS = {"preview", "thumbnail", "basecolor", "basecolour", "diffuse", "color", "albedo",
            "normal", "normalgl", "normaldx", "normalopengl", "normaldirectx",
            "roughness", "metallic", "metalness", "ao", "ambientocclusion",
            "emissive", "emission", "orm", "occlusionroughnessmetallic", "basemap", "metallicsmoothness"}
APP_PRIVATE = {"@appcenter", "@appconf", "@appdata", "@apptemp", "@apphome"}
FBX_CHANNELS = CHANNELS | {"compmask", "comemask"}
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

    # 保留权限错误代码和对应的响应状态。
    def __init__(self, code):
        self.status, message = self.messages[code]
        self.code = code
        super().__init__(message)


# 抛出统一格式的访问错误。
def fail(code):
    raise AccessError(code)


class APIConnection(http.client.HTTPConnection):
    # 通过本地 Unix 套接字连接飞牛接口。
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(6)
        self.sock.connect(API_SOCKET)


# 向飞牛接口发送请求并读取返回结果。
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


# 查询用户对指定路径的访问权限。
def acl(uid, paths):
    rows = fnos("checkUserACL", {"uid": uid, "path": [str(p) for p in paths]})
    if not isinstance(rows, list):
        fail("PLATFORM_API")
    return {row["path"] for row in rows if isinstance(row, dict) and isinstance(row.get("path"), str)
            and row.get("readable") is True}


# 查找覆盖当前路径的已授权目录。
def configured_root(uid, logical, real):
    # 授权目录下的别名必须解析回同一授权范围，失效的挂载直接跳过。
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


# 取得路径所在的存储卷根目录。
def volume_root(path):
    return Path("/", path.parts[1]) if len(path.parts) >= 2 and re.fullmatch(r"vol[0-9]+", path.parts[1]) else None


# 识别已挂载的外部存储路径。
def external_mount(path):
    # 要求路径位于实际存储挂载中，不能用根文件系统代替。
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


# 校验来自请求的飞牛文件或目录路径。
def parse_path(value, folder=False):
    p = Path(value)
    if (not value.startswith("/") or value.startswith("//") or "\x00" in value or ".." in p.parts
            or (not folder and p.suffix.lower() not in TYPES)):
        fail("PATH")
    if not (volume_root(p) or any(p.is_relative_to(d) for d in ("/mnt", "/media", "/run/media"))):
        fail("PATH")
    return p


# 将逻辑路径解析为允许访问的存储位置。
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
        # 从飞牛文件管理打开时，系统可以只授予单个文件的访问权限。
        # 这类授权不会出现在目录授权列表里。
        # 从文件入口读取时，重新校验应用的实际访问权限与用户 ACL。
        # 打开目录、读取仅供导入使用的配套文件或解析别名时，
        # 仍要求显式配置的授权根目录。
        direct_file = not folder and logical == real and real.suffix.lower() in FILE_ENTRY_TYPES
        if not direct_file and not configured_root(uid, logical, real):
            fail("GRANT_REQUIRED")
    return real


# 核对进程是否以预期的应用账户运行。
def check_runtime_user():
    import pwd
    try:
        expected = pwd.getpwnam(APP).pw_uid
    except KeyError:
        fail("RUNTIME_IDENTITY")
    if expected == 0 or os.geteuid() != expected:
        fail("RUNTIME_IDENTITY")


# 通过已打开的目录描述符逐级打开目标。
def open_pinned(real, folder):
    # 逐级从已经固定的目录描述符解析路径，
    # 即使其中一段被替换，也无法把当前打开操作重定向。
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


# 打开文件后复核应用及当前用户的读取权限。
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
        # 飞牛通过应用实际运行账户的读取权限体现文件授权。
        # 可访问目录接口只会返回目录授权。
        checks = [logical]
        vol = volume_root(logical)
        # 挂载根的简单别名在内核中对应同一路径。
        # 若授权目录下有符号链接，还须检查链接目标自己的飞牛 ACL。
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


# 按名称判断图片是否可能是当前素材的配套贴图。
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
    # 导出器常在模型文件名与贴图通道后缀之间加入材质槽名称。
    return model and suffix[0] in " ._-" and re.split(r"[. _-]+", suffix)[-1] in channels


# 在同一目录中查找用户可读的配套图片。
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


# 收集与选中材质相关的同目录文件。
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


# 验证请求中的单段目录或文件名。
def valid_segment(name):
    return (name not in ("", ".", "..") and "\\" not in name and "/" not in name
            and all(ord(c) >= 32 and ord(c) != 127 and not 0xd800 <= ord(c) <= 0xdfff for c in name))


# 生成绑定到当前用户和目录状态的分页游标。
def directory_cursor(uid, directory, info, offset, kind="texture"):
    # 把分页位置绑定到当前目录快照和已验证身份的用户。
    body = json.dumps([uid, str(directory), info.st_dev, info.st_ino, info.st_ctime_ns, offset, kind]).encode()
    return f"{offset:x}." + hmac.digest(CURSOR_KEY, body, "sha256").hex()[:24]


# 读取模型附近的目录并按权限返回一页结果。
def model_directory(uid, model, model_fd, relative, cursor, kind="texture"):
    if model.suffix.lower() not in DIRECTORY_SOURCES or kind not in {"texture", "asset-texture", "animation"}:
        fail("PATH")
    extensions = {".fbx"} if kind == "animation" else IMAGES
    parts = relative.split("/") if relative else []
    if len(relative.encode()) > 4096 or not all(valid_segment(name) for name in parts):
        fail("PATH")
    # 飞牛可以识别存储卷根挂载的别名。
    # 挂载点以下的文件和子目录均禁止通过符号链接进入。
    vol = volume_root(model)
    actual_model = Path(os.readlink(f"/proc/self/fd/{model_fd}"))
    expected_model = vol.resolve(strict=True) / model.relative_to(vol) if vol else model
    if actual_model != expected_model or not os.path.samestat(os.fstat(model_fd), model.stat()):
        fail("PATH")
    parent, real_parent = model.parent, actual_model.parent
    # 只允许已有素材目录中的 FBX 子文件夹上移一级，不把存储卷根目录当作素材目录。
    if kind == "asset-texture":
        if not vol or model.suffix.lower() != ".fbx" or parent.name.lower() != "fbx" or parent.parent == vol:
            fail("PATH")
        parent, real_parent = parent.parent, real_parent.parent
    directory = parent.joinpath(*parts)
    real = real_parent.joinpath(*parts)
    if directory.resolve(strict=True) != real:
        fail("PATH")
    granted = configured_root(uid, directory, real)
    if not granted:
        fail("DIRECTORY_GRANT_REQUIRED")
    # 仅检查授权子树范围内的上级目录。单独授权贴图目录
    # 既无需授权模型所在目录，也不允许列出那个目录。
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
            if not hmac.compare_digest(cursor, directory_cursor(uid, directory, info, offset, kind)):
                fail("CHANGED")
        candidates = []
        with os.scandir(fd) as scan:
            # 以文件系统的遍历顺序继续读取同一目录快照。
            # 跳过的条目不查询状态、不检查 ACL，也不打开或读取内容。
            page = list(itertools.islice(scan, offset, offset + PAGE_SCAN + 1))
            for entry in page[:PAGE_SCAN]:
                if not valid_segment(entry.name) or (directory == vol and entry.name in APP_PRIVATE):
                    continue
                child = directory / entry.name
                is_dir = entry.is_dir(follow_symlinks=False)
                if is_dir or (child.suffix.lower() in extensions and (kind != "animation" or child != model)
                              and entry.is_file(follow_symlinks=False)):
                    candidates.append((child, is_dir))
        allowed = set()
        for i in range(0, len(candidates), ACL_BATCH):
            allowed.update(acl(uid, [child for child, _ in candidates[i:i + ACL_BATCH]]))
        if (directory.resolve(strict=True) != real or not os.path.samestat(info, directory.stat())
                or os.fstat(fd).st_ctime_ns != info.st_ctime_ns):
            fail("CHANGED")
        entries = [{"name": child.name, "directory": is_dir} for child, is_dir in candidates if str(child) in allowed]
        more = len(page) > PAGE_SCAN
        return {"entries": entries, "nextCursor": directory_cursor(uid, directory, info, offset + PAGE_SCAN, kind) if more else None}
    finally:
        os.close(fd)


# 核验本地连接的对端是否为可信网关。
def trusted_proxy(peer):
    # 官方 OpenAPI 套接字归系统所有。若两个套接字由同一服务管理，
    # 可通过该套接字的在线对端识别网关账户。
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


# 从可信网关传入的信息获取用户身份。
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
    # 直接使用连接地址作为请求来源。
    def address_string(self):
        return "local"

    # 避免通过默认请求日志记录用户文件名。
    def log_request(self, code="-", size="-"):
        pass  # 请求日志应保护文件名，启动错误记录在应用生命周期日志中。

    # 写入响应的类型、长度和缓存头。
    def headers_for(self, code, mime, size, *, cache="private, no-store", etag=None, modified=None):
        self.send_response(code)
        if code not in (204, 304):
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", cache)
        if etag:
            self.send_header("ETag", etag)
        if modified is not None:
            self.send_header("Last-Modified", self.date_time_string(modified))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        self.end_headers()

    # 将结果写回为 JSON 响应。
    def reply(self, code, data):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.headers_for(code, "application/json;charset=utf-8", len(body))
        self.wfile.write(body)

    # 分发静态资源、已授权文件和目录读取请求。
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
            # 升级前登记的预览与授权地址仍能找到同一份静态文件。
            rel = re.sub(r"^(preview|pick_texture)_v\d+(?=\.html$)", r"\1", rel, flags=re.ASCII)
            rel = re.sub(r"^pick_texture_return_v\d+\.js$", "pick_texture_return.js", rel, flags=re.ASCII)
            if rel in ("unity-package", "preview.html"):
                rel = "index.html"
            if rel in ("api/file", "api/companions", "api/model-directory"):
                uid = gateway_uid(self.connection, self.headers)
                query = parse_qs(url.query)
                asset = parse_path(query.get("path", [""])[0])
                fd, size = authorize_fd(uid, asset)
                with os.fdopen(fd, "rb") as source:
                    if rel == "api/model-directory":
                        return self.reply(200, model_directory(uid, asset, fd,
                            query.get("folder", [""])[0], query.get("cursor", [""])[0], query.get("kind", ["texture"])[0]))
                    if rel == "api/companions":
                        return self.reply(200, material_companions(uid, asset))
                    # 浏览器在工作线程中扫描资源包，按需读取选中的模型及贴图。
                    if asset.suffix.lower() == ".unitypackage":
                        if size > MAX_UNITY_PACKAGE:
                            fail("UNITY_PACKAGE_TOO_LARGE")
                    elif size > MAX_FILE:
                        fail("TOO_LARGE")
                    # 返回 304 前也要先打开文件描述符并完成两项权限检查。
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
                    self.headers_for(200, "application/octet-stream", size, etag=etag, modified=info.st_mtime)
                    shutil.copyfileobj(source, self.wfile, 128 * 1024)
                return
            static = (WWW / rel).resolve()
            if not static.is_relative_to(WWW) or not static.is_file():
                return self.reply(404, {"error": "资源不存在"})
            mime = {".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm"}.get(
                static.suffix, mimetypes.guess_type(static.name)[0] or "application/octet-stream")
            with static.open("rb") as source:
                # Vite 将内容哈希写进资源文件名，入口页面仍须在升级后及时刷新。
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
