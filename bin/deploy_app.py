#!/usr/bin/env python3
"""Deploy the STEP viewer app (~/workspace/step-viewer/app/) to OneDrive
Muse/step-viewer/app/ so cube can mirror it with rclone.

- Folder creation and Graph calls go through the onedrive surrogate credential.
- Files >= 4MB use a Graph upload session (chunked, 320KiB multiples).
- Files whose remote size already matches are skipped (use --force to override).

Usage: deploy_app.py [--force]
"""
from __future__ import annotations

import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request  # noqa: E402

PROVIDER = "custom.onedrive"
HOST = "graph.microsoft.com"
BASE = "https://graph.microsoft.com/v1.0/me/drive"
CLAUDE_ID = "7D8200776C2D08EC!s2d34a844c80a464cbe99ef8b0a4b1cf1"
STEP_VIEWER_ID = "7D8200776C2D08EC!s0a786a68997b43a8826e0af865f4d08e"
APP_SRC = Path.home() / "workspace/step-viewer/app"
CHUNK = 327_680  # 320 KiB
SIMPLE_LIMIT = 4 * 1024 * 1024


def req(method: str, url: str, data: bytes | None = None,
        ctype: str | None = None, timeout: int = 120,
        extra_headers: dict | None = None, auth: bool = True) -> tuple[int, dict]:
    r = urllib.request.Request(url, method=method, data=data)
    if ctype:
        r.add_header("Content-Type", ctype)
    if extra_headers:
        for k, v in extra_headers.items():
            r.add_header(k, v)
    if auth:
        add_surrogate_to_request(r, PROVIDER, allowed_hosts=[HOST])
    opener = urllib.request.build_opener()
    try:
        with opener.open(r, timeout=timeout) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw.decode() or "{}") if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        try:
            body = json.loads(raw or "{}")
        except json.JSONDecodeError:
            body = {"raw": raw[:500]}
        return e.code, body


def get_item(item_id: str) -> dict:
    st, body = req("GET", f"{BASE}/items/{item_id}")
    if st != 200:
        raise SystemExit(f"get item {item_id} failed: HTTP {st} {body}")
    return body


def list_children(item_id: str) -> list[dict]:
    st, body = req("GET", f"{BASE}/items/{item_id}/children?$top=200")
    if st != 200:
        raise SystemExit(f"list children failed: HTTP {st} {body}")
    return body.get("value", [])


def ensure_folder(parent_id: str, name: str) -> str:
    for c in list_children(parent_id):
        if c["name"] == name and "folder" in c:
            return c["id"]
    payload = {"name": name, "folder": {},
               "@microsoft.graph.conflictBehavior": "fail"}
    st, body = req("POST", f"{BASE}/items/{parent_id}/children",
                   data=json.dumps(payload).encode(),
                   ctype="application/json")
    if st in (200, 201) and "id" in body:
        return body["id"]
    # race: it may have appeared meanwhile
    for c in list_children(parent_id):
        if c["name"] == name and "folder" in c:
            return c["id"]
    raise SystemExit(f"create folder {name} failed: HTTP {st} {body}")


def remote_size(parent_id: str, name: str) -> int | None:
    for c in list_children(parent_id):
        if c["name"] == name and "file" in c:
            return c.get("size")
    return None


def put_simple(parent_id: str, name: str, data: bytes) -> None:
    q = urllib.parse.quote(name)
    st, body = req("PUT", f"{BASE}/items/{parent_id}:/{q}:/content",
                   data=data, ctype="application/octet-stream")
    if st not in (200, 201):
        raise SystemExit(f"PUT {name} failed: HTTP {st} {body}")


def put_chunked(parent_id: str, name: str, path: Path) -> None:
    q = urllib.parse.quote(name)
    payload = {"item": {"@microsoft.graph.conflictBehavior": "replace"}}
    st, body = req("POST", f"{BASE}/items/{parent_id}:/{q}:/createUploadSession",
                   data=json.dumps(payload).encode(), ctype="application/json")
    if st != 200 or "uploadUrl" not in body:
        raise SystemExit(f"createUploadSession {name} failed: HTTP {st} {body}")
    url = body["uploadUrl"]
    total = path.stat().st_size
    with path.open("rb") as f:
        start = 0
        while start < total:
            chunk = f.read(CHUNK)
            end = start + len(chunk) - 1
            st, body = req(
                "PUT", url, data=chunk, timeout=300, auth=False,
                extra_headers={
                    "Content-Length": str(len(chunk)),
                    "Content-Range": f"bytes {start}-{end}/{total}",
                })
            if st in (200, 201):
                break
            if st != 202:
                raise SystemExit(f"chunk PUT {name} @{start} failed: HTTP {st} {body}")
            start = end + 1
    if path.stat().st_size != remote_size(parent_id, name):
        raise SystemExit(f"size mismatch after chunked upload of {name}")


def deploy_dir(src: Path, parent_id: str, force: bool) -> None:
    for entry in sorted(src.iterdir()):
        if entry.is_dir():
            sub = ensure_folder(parent_id, entry.name)
            deploy_dir(entry, sub, force)
        elif entry.is_file():
            data_size = entry.stat().st_size
            if not force and remote_size(parent_id, entry.name) == data_size:
                print(f"skip (same size): {entry.relative_to(APP_SRC)} ({data_size} B)")
                continue
            print(f"upload: {entry.relative_to(APP_SRC)} ({data_size} B)")
            if data_size < SIMPLE_LIMIT:
                put_simple(parent_id, entry.name, entry.read_bytes())
            else:
                put_chunked(parent_id, entry.name, entry)
            if remote_size(parent_id, entry.name) != data_size:
                raise SystemExit(f"size mismatch after upload of {entry.name}")


def main() -> int:
    force = "--force" in sys.argv
    app_id = ensure_folder(STEP_VIEWER_ID, "app")
    print(f"app folder id: {app_id}")
    deploy_dir(APP_SRC, app_id, force)
    from datetime import datetime, timedelta, timezone
    stamp = datetime.now(timezone(timedelta(hours=9))).strftime("%Y-%m-%d %H:%M:%S")
    put_simple(app_id, "build.json", json.dumps({"builtAt": stamp}).encode())
    print(f"build stamp: {stamp}")
    print("deploy complete")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
