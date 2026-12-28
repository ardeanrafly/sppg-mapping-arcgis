#!/usr/bin/env python3
"""Server HTTP lokal aman untuk aplikasi Peta Titik PM & SPPG.

Fitur:
- Membaca ARCGIS_API_KEY & PORT dari file .env di root proyek (tanpa hardcode).
- Menyajikan /env.js secara dinamis untuk frontend.
- Memblokir akses langsung ke .env, .env.*, dan .git (HTTP 403).
- Mengarahkan '/' dan '/app' ke '/app/'.
"""

from __future__ import annotations

import json
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def load_dotenv(env_path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not env_path.exists():
        return values
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        values[key] = val
    return values


class SafeAppHandler(SimpleHTTPRequestHandler):
    env_vars: dict[str, str] = {}
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".geojson": "application/json; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".js": "application/javascript; charset=utf-8",
    }

    def _is_blocked(self, path: str) -> bool:
        parts = [p.lower() for p in path.split("/") if p]
        for p in parts:
            if p == ".env" or p.startswith(".env.") or p == ".git" or p == ".gitignore":
                return True
        return False

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlsplit(self.path)
        clean_path = parsed.path

        if self._is_blocked(clean_path):
            self.send_error(403, "Forbidden: akses ke file konfigurasi diblokir.")
            return

        if clean_path in ("/", "/app"):
            self.send_response(302)
            self.send_header("Location", "/app/")
            self.end_headers()
            return

        if clean_path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
            return

        if clean_path == "/health":
            body = b'{"status":"ok"}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if clean_path == "/env.js":
            payload = {
                "ARCGIS_API_KEY": self.env_vars.get("ARCGIS_API_KEY", ""),
            }
            body = (
                "window.__APP_ENV__ = " + json.dumps(payload, ensure_ascii=False) + ";\n"
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/javascript; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        super().do_GET()

    def end_headers(self) -> None:
        if self.path.endswith((".geojson", ".json", ".html", ".js")):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()


def main() -> None:
    env_vars = load_dotenv(PROJECT_ROOT / ".env")
    api_key = os.environ.get("ARCGIS_API_KEY", env_vars.get("ARCGIS_API_KEY", ""))
    port = int(os.environ.get("PORT", env_vars.get("PORT", "8081") or "8081"))

    SafeAppHandler.env_vars = {"ARCGIS_API_KEY": api_key}
    handler = partial(SafeAppHandler, directory=str(PROJECT_ROOT))
    server = ThreadingHTTPServer(("127.0.0.1", port), handler)

    mode = "ArcGIS API Key aktif" if api_key.strip() else "Fallback Basemap (OSM + World Imagery)"
    print(f"Server berjalan di http://127.0.0.1:{port}/app/")
    print(f"Mode basemap: {mode}")
    print("Tekan Ctrl+C untuk berhenti.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer dihentikan.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
