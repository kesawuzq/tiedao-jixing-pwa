#!/usr/bin/env python3
"""Read-only static preview server for 《铁道纪行》 PWA.

Serves ./public/ with proper MIME types and optional gzip compression.
- Default: binds 127.0.0.1:<port> for local desktop preview.
- With --lan: binds 0.0.0.0:<port> and prints your Wi-Fi URL for testing on iPhone Safari.
"""
from __future__ import annotations

import argparse
import gzip
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import socket

PUBLIC_DIR = Path(__file__).resolve().parent.parent / "public"
COMPRESSIBLE = {".html", ".css", ".js", ".mjs", ".json", ".webmanifest", ".svg", ".txt", ".bin"}


class PwaHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript; charset=utf-8",
        ".mjs": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".webmanifest": "application/manifest+json; charset=utf-8",
        ".webp": "image/webp",
        ".wasm": "application/wasm",
        ".onnx": "application/octet-stream",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC_DIR), **kwargs)

    def end_headers(self) -> None:
        if self.path.endswith("sw.js") or self.path.endswith("index.html") or self.path == "/":
            self.send_header("Cache-Control", "no-cache")
        else:
            self.send_header("Cache-Control", "public, max-age=300")
        super().end_headers()

    def do_GET(self) -> None:
        accept_enc = self.headers.get("Accept-Encoding", "")
        path_str = self.translate_path(self.path)
        p = Path(path_str)
        if (
            "gzip" in accept_enc
            and p.is_file()
            and p.suffix.lower() in COMPRESSIBLE
            and p.stat().st_size > 1024
        ):
            data = gzip.compress(p.read_bytes(), compresslevel=5)
            ctype = self.guess_type(str(p))
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        super().do_GET()

    def log_message(self, format: str, *args) -> None:
        pass


def get_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"


def main() -> None:
    parser = argparse.ArgumentParser(description="《铁道纪行》 PWA 本地预览服务")
    parser.add_argument("--port", type=int, default=18940, help="监听端口（0 表示自动分配空闲端口）")
    parser.add_argument("--lan", action="store_true", help="允许同一 Wi-Fi 下的 iPhone 访问")
    args = parser.parse_args()

    host = "0.0.0.0" if args.lan else "127.0.0.1"
    server = ThreadingHTTPServer((host, args.port), PwaHandler)
    port = server.server_address[1]
    print(f"[OK] 《铁道纪行》 PWA 预览服务已启动：http://127.0.0.1:{port}/", flush=True)
    if args.lan:
        print(f"[LAN] 手机同 Wi-Fi 访问：http://{get_lan_ip()}:{port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
