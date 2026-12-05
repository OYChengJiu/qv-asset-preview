"""Run with python scripts/test_access_v02.py. The fnOS ACL service is simulated."""
import contextlib
from email.message import Message
import http.client
import http.server
import io
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import socket
import struct
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs
from PIL import Image

module = Path(__file__).resolve().parents[1] / "fnos/app/server_v02.py"
sys.path.insert(0, str(module.parent))
spec = importlib.util.spec_from_file_location("prism_server", module)
s = importlib.util.module_from_spec(spec)
spec.loader.exec_module(s)


class AccessTests(unittest.TestCase):
    def setUp(self):
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        self.root = Path(self.stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        self.file = self.root / "WorldCup_Football_HerculesCup.fbx"
        self.file.write_bytes(b"model data")

    def mock(self, obj, name, **kwargs):
        return self.stack.enter_context(patch.object(obj, name, **kwargs))

    def code(self, expected, call, *args):
        with self.assertRaises(s.AccessError) as raised:
            call(*args)
        self.assertEqual(raised.exception.code, expected)

    def prepare_asset(self, allowed, *, use_storage_target=False):
        self.mock(s, "check_runtime_user")
        if not use_storage_target:
            self.mock(s, "storage_target", return_value=self.file)
        if not sys.platform.startswith("linux"):
            self.mock(s, "open_pinned", side_effect=lambda path, folder: os.open(path, os.O_RDONLY))
            self.mock(os, "readlink", return_value=str(self.file))
        self.mock(s, "fnos", side_effect=lambda method, data: [
            {"path": p, "readable": bool(allowed and data["uid"] == 1000)}
            for p in data["path"]] if method == "checkUserACL" else self.fail(method))

    def test_auto_granted_file_with_no_directory_grant(self):
        self.prepare_asset(True)
        fd, count = s.authorize_fd(1000, self.file)
        with os.fdopen(fd, "rb") as f:
            self.assertEqual((count, f.read()), (10, b"model data"))

    def test_other_user_is_denied_even_for_readable_file(self):
        self.prepare_asset(True)
        self.code("USER_ACL", s.authorize_fd, 1001, self.file)

    def test_effective_package_open_is_required(self):
        self.prepare_asset(True)
        self.mock(s, "open_pinned", side_effect=PermissionError("denied"))
        with self.assertRaises(PermissionError):
            s.authorize_fd(1000, self.file)

    def test_replacement_between_open_and_acl(self):
        self.prepare_asset(True)
        self.mock(os.path, "samestat", return_value=False)
        self.code("CHANGED", s.authorize_fd, 1000, self.file)

    def test_invalid_storage_paths(self):
        self.mock(s, "Path", new=PurePosixPath)
        for bad in ("/etc/face.png", "/volume-fake/face.png", "/vol1/../etc/face.png",
                    "//vol1/a.fbx", "/vol1/a.txt", "rel.obj"):
            self.code("PATH", s.parse_path, bad)
        for name in ("a.fbx", "项目.unitypackage", "project.UNITYPACKAGE"):
            path = "/vol1/data/" + name
            self.assertEqual(str(s.parse_path(path)), path)

    def test_external_direct_file_uses_effective_rights_without_directory_grant(self):
        self.prepare_asset(True, use_storage_target=True)
        self.mock(s, "volume_root", return_value=None)
        self.mock(s, "external_mount", return_value=True)
        self.mock(s, "configured_root", side_effect=AssertionError("file grants cannot be queried as directories"))
        fd, size = s.authorize_fd(1000, self.file)
        with os.fdopen(fd, "rb") as handle:
            self.assertEqual((size, handle.read()), (10, b"model data"))
        self.code("USER_ACL", s.authorize_fd, 1001, self.file)
        self.mock(s, "open_pinned", side_effect=PermissionError("package access revoked"))
        with self.assertRaises(PermissionError):
            s.authorize_fd(1000, self.file)

    def test_external_direct_file_types_match_registered_open_with_types(self):
        config = json.loads((module.parent / "ui/config").read_text(encoding="utf-8"))
        registered = {"." + ext.lower() for entry in config[".url"].values()
                      for ext in entry.get("fileTypes", [])}
        self.assertEqual(s.FILE_ENTRY_TYPES, registered)

    def test_external_folder_sidecar_and_alias_still_require_a_configured_root(self):
        self.mock(s, "volume_root", return_value=None)
        self.mock(s, "external_mount", return_value=True)
        grant = self.mock(s, "configured_root", return_value=None)
        self.code("GRANT_REQUIRED", s.storage_target, 1000, self.root, True)
        sidecar = self.root / "mesh.bin"
        sidecar.touch()
        self.code("GRANT_REQUIRED", s.storage_target, 1000, sidecar)
        alias = self.root / "model-alias.fbx"
        # Mimic a Windows/Linux symlink without requiring Windows symlink privileges.
        with patch.object(type(alias), "resolve", return_value=self.file):
            self.code("GRANT_REQUIRED", s.storage_target, 1000, alias)
        grant.return_value = self.root
        self.assertEqual(s.storage_target(1000, self.root, True), self.root)
        self.assertEqual(s.storage_target(1000, sidecar), sidecar)

    def test_verified_external_mount_and_single_url_decoding(self):
        self.mock(s, "Path", new=PurePosixPath)
        mounts = "26 1 0:25 / / rw - ext4 /dev/sys rw\n50 26 8:1 / /mnt/My\\040USB rw - exfat /dev/usb rw\n"
        with patch("builtins.open", side_effect=lambda *a, **k: io.StringIO(mounts)):
            self.assertTrue(s.external_mount(PurePosixPath("/mnt/My USB/model.fbx")))
            self.assertFalse(s.external_mount(PurePosixPath("/mnt/My USB-not-a-mount/model.fbx")))
            self.assertFalse(s.external_mount(PurePosixPath("/mnt/elsewhere/model.fbx")))
        traversal = parse_qs("path=%2Fmnt%2FMy%20USB%2F%2e%2e%2Fother%2Fmodel.fbx")["path"][0]
        self.code("PATH", s.parse_path, traversal)
        literal = parse_qs("path=%2Fmnt%2FMy%20USB%2F%252e%252e%2Fmodel.fbx")["path"][0]
        self.assertEqual(s.parse_path(literal).parts[-2], "%2e%2e")

    def test_symlink_escaping_volume_is_rejected(self):
        other = self.root / "other"
        other.mkdir()
        self.mock(s, "volume_root", return_value=other)
        self.code("PATH", s.storage_target, 1000, self.file)

    def test_http_errors_keep_identity_package_and_acl_distinct(self):
        identify = self.mock(s, "gateway_uid", side_effect=s.AccessError("GATEWAY_IDENTITY"))
        self.mock(s, "parse_path", return_value=self.file)
        read = self.mock(s, "authorize_fd")
        with http.server.ThreadingHTTPServer(("127.0.0.1", 0), s.Handler) as server:
            thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval":0.05}, daemon=True)
            thread.start()
            def get():
                conn = http.client.HTTPConnection(*server.server_address, timeout=5)
                try:
                    conn.request("GET", "/app/prismstudio/api/file?path=/vol1/model.fbx")
                    response = conn.getresponse()
                    return response.status, json.loads(response.read())["code"]
                finally:
                    conn.close()
            try:
                self.assertEqual(get(), (403, "GATEWAY_IDENTITY"))
                identify.side_effect, identify.return_value = None, 1000
                read.side_effect = PermissionError("denied")
                self.assertEqual(get(), (403, "PACKAGE_DENIED"))
                read.side_effect = s.AccessError("USER_ACL")
                self.assertEqual(get(), (403, "USER_ACL"))
            finally:
                server.shutdown()
                thread.join()

    def test_authorized_revalidation_and_static_asset_caching(self):
        self.mock(s, "gateway_uid", return_value=1000)
        self.mock(s, "parse_path", side_effect=lambda path: self.root / Path(path).name)
        read = self.mock(s, "authorize_fd", side_effect=lambda uid, path: (
            os.open(path, os.O_RDONLY | getattr(os, "O_BINARY", 0)), path.stat().st_size))
        self.mock(s, "WWW", new=self.root)
        (self.root / "assets").mkdir()
        (self.root / "assets" / "viewer-Abc4uY8_.js").write_bytes(b"static script")
        (self.root / "preview_v10.html").write_bytes(b"entry")
        with http.server.ThreadingHTTPServer(("127.0.0.1", 0), s.Handler) as server:
            worker = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
            worker.start()
            def get(rel, tag=None):
                with contextlib.closing(http.client.HTTPConnection(*server.server_address, timeout=3)) as conn:
                    conn.request("GET", "/app/prismstudio/" + rel, headers={"If-None-Match": tag} if tag else {})
                    res = conn.getresponse()
                    return res.status, res.getheader("ETag"), res.getheader("Cache-Control"), res.read()
            try:
                url = "api/file?path=/vol1/" + self.file.name
                status, tag, cache, body = get(url)
                self.assertEqual((status, cache, body), (200, "private, no-store", b"model data"))
                self.assertTrue(tag)
                self.assertEqual(get(url, tag), (304, tag, cache, b""))
                self.file.write_bytes(b"replacement")
                status, new_tag, _, body = get(url, tag)
                self.assertEqual((status, body), (200, b"replacement"))
                self.assertNotEqual(tag, new_tag)
                image = self.root / "channels.png"
                with Image.new("RGBA", (1024, 512), (67, 101, 209, 0)) as packed:
                    packed.save(image)
                preview_url = "api/file?path=/vol1/channels.png&preview=512"
                status, _, _, body = get(preview_url)
                self.assertEqual(status, 200)
                with Image.open(io.BytesIO(body)) as preview:
                    self.assertEqual(preview.size, (512, 256))
                    self.assertEqual(preview.getpixel((0, 0)), (67, 101, 209, 0))
                self.assertEqual(get(preview_url.replace("512", "513"))[0], 400)
                self.assertEqual(get(url + "&preview=512")[0], 400)
                package = self.root / "source.UNITYPACKAGE"
                package.write_bytes(b"package data")
                package_url = "api/file?path=/vol1/" + package.name
                with patch.object(s, "MAX_FILE", 5), patch.object(s, "MAX_UNITY_PACKAGE", 12):
                    self.assertEqual(get(url)[0], 413)
                    status, package_tag, cache, body = get(package_url)
                    self.assertEqual((status, cache, body), (200, "private, no-store", b"package data"))
                    with patch.object(s, "MAX_UNITY_PACKAGE", 11):
                        status, _, _, body = get(package_url)
                        self.assertEqual((status, json.loads(body)["code"]), (413, "UNITY_PACKAGE_TOO_LARGE"))
                    read.side_effect = s.AccessError("USER_ACL")
                    self.assertEqual(get(package_url, package_tag)[0], 403)
                self.assertEqual(get(url, new_tag)[0], 403)
                self.assertEqual(get(preview_url)[0], 403)
                self.assertIn("immutable", get("assets/viewer-Abc4uY8_.js")[2])
                self.assertIn("no-store", get("preview_v10.html")[2])
            finally:
                server.shutdown()
                worker.join()

    def test_no_uid_header_spoofing(self):
        conn = Mock()
        conn.getsockopt.return_value = struct.pack("3i", 1234, 1001, 1001)
        self.mock(socket, "SO_PEERCRED", new=getattr(socket, "SO_PEERCRED", 17), create=True)
        trusted = self.mock(s, "trusted_proxy", return_value=False)
        headers = Message()
        headers["X-Trim-Userid"] = "1000"
        self.code("GATEWAY_IDENTITY", s.gateway_uid, conn, headers)
        trusted.return_value = True
        self.assertEqual(s.gateway_uid(conn, headers), 1000)
        headers["X-Trim-Userid"] = "1001"
        self.code("GATEWAY_IDENTITY", s.gateway_uid, conn, headers)

    def test_stable_unity_alias_serves_html_and_preserves_launch_query(self):
        self.mock(s, "WWW", new=self.root)
        (self.root / "index.html").write_bytes(b"<title>Unity package</title>")
        route = "/app/prismstudio/unity-package"
        query = "?path=%2Fvol1%2F1000%2F%2Basset.unitypackage&test=1"
        with http.server.ThreadingHTTPServer(("127.0.0.1", 0), s.Handler) as server:
            worker = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
            worker.start()
            try:
                for slash in ("", "/"):
                    with contextlib.closing(http.client.HTTPConnection(*server.server_address, timeout=3)) as conn:
                        conn.request("GET", route + slash + query)
                        response = conn.getresponse()
                        if slash:
                            self.assertEqual(response.status, 307)
                            self.assertEqual(response.getheader("Location"), route + query)
                        else:
                            self.assertEqual(response.status, 200)
                            self.assertEqual(response.getheader("Content-Type"), "text/html")
                            self.assertEqual(response.read(), b"<title>Unity package</title>")
            finally:
                server.shutdown()
                worker.join()

    def test_model_texture_subfolder_filters_each_acl(self):
        textures = self.root / "Textures"
        textures.mkdir()
        prefix = self.file.stem + "_HerculesCup_mat_"
        for channel in ("BaseMap", "AO", "Normal", "MetallicSmoothness", "ComeMask", "CompMask", "Height"):
            (textures / (prefix + channel + ".png")).touch()
        (textures / "Other_Normal.png").touch()
        self.mock(s, "configured_root", return_value=True)
        self.mock(s, "acl", side_effect=lambda uid, paths: {str(p) for p in paths if "_AO." not in str(p)})
        if sys.platform.startswith("linux"):
            self.mock(s, "authorize_fd", side_effect=lambda uid, p, folder: (s.open_pinned(p, True), 0))
        else:
            # Windows cannot scandir a POSIX directory descriptor.
            readers = {87: self.root, 88: textures}
            self.mock(s, "authorize_fd", side_effect=lambda uid,p,folder: (87 if p == self.root else 88, 0))
            real_scandir = os.scandir
            self.mock(os, "scandir", side_effect=lambda fd: real_scandir(readers[fd]))
            self.mock(os, "fstat", side_effect=lambda fd: readers[fd].stat())
            self.mock(os, "close")
        actual = [p.replace("\\", "/") for p in s.material_companions(1000, self.file)]
        expected = ["Textures/" + prefix + c + ".png" for c in
                    ("BaseMap", "ComeMask", "CompMask", "MetallicSmoothness", "Normal")]
        self.assertEqual(actual, expected)

    def test_exact_texture_subdirectory_grant_without_parent_grant(self):
        parent = self.root / "@团队" / ".草稿"
        textures = parent / "Textures"
        textures.mkdir(parents=True)
        model = parent / "杯子.fbx"
        model.touch()
        (textures / "@手绘.png").touch()
        (textures / ".工作稿").mkdir()
        (textures / "不可读.png").touch()
        self.mock(s, "configured_root", side_effect=lambda uid, logical, real:
                  textures if uid == 1000 and logical.is_relative_to(textures) else None)

        def acl(uid, paths):
            self.assertTrue(all(p.is_relative_to(textures) for p in paths))
            return {str(p) for p in paths if p.name != "不可读.png"}

        self.mock(s, "acl", side_effect=acl)
        with model.open("rb") as source:
            if sys.platform.startswith("linux"):
                self.mock(s, "authorize_fd", side_effect=lambda uid, path, folder: (s.open_pinned(path, folder), 0))
            else:
                # The model fd is real. Windows needs an adapter for scandir(directory_fd).
                folder_fd = 780004
                original_fstat, original_scan, original_close = os.fstat, os.scandir, os.close
                self.mock(s, "authorize_fd", return_value=(folder_fd, 0))
                self.mock(os, "readlink", side_effect=lambda path: str(
                    textures if path == f"/proc/self/fd/{folder_fd}" else model))
                self.mock(os, "scandir", side_effect=lambda fd: original_scan(textures if fd == folder_fd else fd))
                self.mock(os, "fstat", side_effect=lambda fd: textures.stat() if fd == folder_fd else original_fstat(fd))
                self.mock(os, "close", side_effect=lambda fd: None if fd == folder_fd else original_close(fd))
            self.code("DIRECTORY_GRANT_REQUIRED", s.model_directory, 1000, model, source.fileno(), "", "")
            page = s.model_directory(1000, model, source.fileno(), "Textures", "")
            self.assertEqual({(entry["name"], entry["directory"]) for entry in page["entries"]},
                             {("@手绘.png", False), (".工作稿", True)})
            self.assertIsNone(page["nextCursor"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
