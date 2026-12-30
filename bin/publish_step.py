#!/usr/bin/env python3
"""Publish STEP files to the model viewer shelf.

Deterministic publish step for the build123d iteration loop:
  1. Upload each file to OneDrive  Muse/step-viewer/<project>/  (canonical copy)
  2. Tell cube (over SSH) to pull each file from OneDrive with rclone into the
     local shelf  ~/muse/step-viewer/models/<project>/  -- no bulk data ever
     crosses the SSH proxy tunnel, which cannot carry it reliably
  3. Rebuild manifest.json, upload it to OneDrive, and have cube pull it too
  4. Verify sizes on both stores; fail loudly on any mismatch
  5. Print the viewer deep link for each file

Usage:
  publish_step.py --project <slug> --file <path.step> [--file <path2.step>] [--note "..."]

Project slug: [a-z0-9][a-z0-9-]*  (used as a folder name in both stores)
Exit code 0 only when every copy is verified.
"""

import argparse
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys
import urllib.parse
from datetime import datetime, timedelta, timezone

HOME = os.path.expanduser("~")
CUBESSH = os.path.join(HOME, "workspace/tools/cubessh.sh")
GRAPH = os.path.join(HOME, "workspace/custom-connectors/custom.onedrive/bin/graph.py")
GRAPH_JSON = "/tmp/graph_json.py"  # regenerated from GRAPH when needed (JSON content type)
STATE_DIR = os.path.join(HOME, "workspace/step-viewer")
MANIFEST_LOCAL = os.path.join(STATE_DIR, "manifest.json")

ONEDRIVE_STEP_VIEWER_ID = "7D8200776C2D08EC!s0a786a68997b43a8826e0af865f4d08e"
ONEDRIVE_BASE_PATH = "claude/step-viewer"  # exact case: rclone path resolution is case-sensitive here
CUBE_HOME = "/home/ymkn"
CUBE_SHELF_REL = "muse/step-viewer"  # relative to cube home
VIEWER_BASE = "https://cube.tail1eae1d.ts.net:18790/"
JST = timezone(timedelta(hours=9))

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")


def viewer_url(project, name):
    q = urllib.parse.urlencode({"p": project, "f": name})
    return f"{VIEWER_BASE}?{q}"


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def run(cmd, input_text=None):
    kw = {}
    if input_text is not None:
        kw["input"] = input_text.encode()
    p = subprocess.run(cmd, capture_output=True, **kw)
    if p.returncode != 0:
        raise RuntimeError(
            f"command failed ({p.returncode}): {' '.join(cmd)}\n{p.stderr.decode(errors='replace')[:500]}"
        )
    return p


def ssh_script(script):
    p = run([CUBESSH, "bash -s"], input_text=script)
    return p.stdout.decode()


def ssh_remote_size(remote_rel):
    out = ssh_script(
        f"stat -c %s {shlex.quote(CUBE_HOME + '/' + remote_rel)} 2>/dev/null || echo MISSING"
    )
    out = out.strip()
    return None if out == "MISSING" or not out.isdigit() else int(out)


def cube_sync():
    """Mirror the step-viewer subtree from OneDrive into the cube shelf.

    rclone's multi-segment path resolution against OneDrive proved unreliable
    (fresh folders/files intermittently "directory not found"), while resolving
    the single segment `onedrive:Muse` and copying recursively with an
    include filter works. The shelf therefore mirrors the OneDrive layout:
    ~/muse/step-viewer/step-viewer/<project>/<file>.
    Retried a few times: Microsoft's path index can lag right after changes.
    """
    dest = f"{CUBE_HOME}/{CUBE_SHELF_REL}"
    cmd = (
        f"rclone copy onedrive:Muse {shlex.quote(dest)} "
        f"--include {shlex.quote('step-viewer/**')}"
    )
    last_err = None
    for attempt in range(4):
        try:
            ssh_script(cmd)
            return
        except RuntimeError as e:
            last_err = e
            if attempt < 3:
                import time

                time.sleep(20)
    raise last_err


def graph_json_helper():
    if not os.path.exists(GRAPH_JSON):
        with open(GRAPH) as f:
            src = f.read()
        src = src.replace("application/octet-stream", "application/json")
        with open(GRAPH_JSON, "w") as f:
            f.write(src)
    return GRAPH_JSON


def graph_get_children(folder_id):
    p = run(
        [
            "python3",
            GRAPH,
            "GET",
            f"/v1.0/me/drive/items/{folder_id}/children",
            "--param",
            "$top=200",
            "--param",
            "$select=name,id,size,folder",
        ]
    )
    return json.loads(p.stdout.decode()).get("value", [])


def graph_create_folder(parent_id, name):
    body_file = "/tmp/publish_step_folder_body.json"
    with open(body_file, "w") as f:
        f.write(
            json.dumps(
                {"name": name, "folder": {}, "@microsoft.graph.conflictBehavior": "fail"}
            )
        )
    p = run(
        [
            "python3",
            graph_json_helper(),
            "POST",
            f"/v1.0/me/drive/items/{parent_id}/children",
            "--body-file",
            body_file,
        ]
    )
    return json.loads(p.stdout.decode())["id"]


def ensure_onedrive_project(slug):
    for item in graph_get_children(ONEDRIVE_STEP_VIEWER_ID):
        if item.get("name") == slug and "folder" in item:
            return item["id"]
    return graph_create_folder(ONEDRIVE_STEP_VIEWER_ID, slug)


def graph_put(folder_id, local_path, remote_name=None):
    name = remote_name or os.path.basename(local_path)
    enc = urllib.parse.quote(name)
    run(
        [
            "python3",
            GRAPH,
            "PUT",
            f"/v1.0/me/drive/items/{folder_id}:/{enc}:/content",
            "--body-file",
            local_path,
        ]
    )


def load_manifest():
    if os.path.exists(MANIFEST_LOCAL):
        with open(MANIFEST_LOCAL) as f:
            return json.load(f)
    return {"projects": {}}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", required=True)
    ap.add_argument("--file", action="append", required=True, dest="files")
    ap.add_argument("--note", default="")
    args = ap.parse_args()

    if not SLUG_RE.match(args.project):
        print(f"ERROR: bad project slug: {args.project}", file=sys.stderr)
        return 2

    files = []
    for path in args.files:
        if not os.path.isfile(path):
            print(f"ERROR: file not found: {path}", file=sys.stderr)
            return 2
        files.append(
            {
                "path": path,
                "name": os.path.basename(path),
                "size": os.path.getsize(path),
                "sha256": sha256_of(path),
            }
        )

    now = datetime.now(JST).isoformat(timespec="seconds")
    errors = []

    # 1. OneDrive canonical copy
    folder_id = ensure_onedrive_project(args.project)
    for fi in files:
        graph_put(folder_id, fi["path"])
    remote_items = {i["name"]: i.get("size") for i in graph_get_children(folder_id)}
    for fi in files:
        if remote_items.get(fi["name"]) != fi["size"]:
            errors.append(
                f"onedrive size mismatch: {fi['name']} local={fi['size']} remote={remote_items.get(fi['name'])}"
            )

    # 2. manifest (upload before cube pulls it)
    manifest = load_manifest()
    proj = manifest.setdefault("projects", {}).setdefault(args.project, {"files": []})
    by_name = {f["name"]: f for f in proj["files"]}
    for fi in files:
        by_name[fi["name"]] = {
            "name": fi["name"],
            "size": fi["size"],
            "sha256": fi["sha256"],
            "publishedAt": now,
            "viewerUrl": viewer_url(args.project, fi["name"]),
        }
    proj["files"] = sorted(by_name.values(), key=lambda f: f["name"])
    if args.note:
        proj["note"] = args.note
    proj["updatedAt"] = now
    manifest["updatedAt"] = now
    os.makedirs(STATE_DIR, exist_ok=True)
    with open(MANIFEST_LOCAL, "w") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    graph_put(ONEDRIVE_STEP_VIEWER_ID, MANIFEST_LOCAL, remote_name="manifest.json")

    # 3. cube mirrors the subtree from OneDrive
    cube_sync()
    for fi in files:
        remote_size = ssh_remote_size(
            f"{CUBE_SHELF_REL}/step-viewer/{args.project}/{fi['name']}"
        )
        if remote_size != fi["size"]:
            errors.append(
                f"cube size mismatch: {fi['name']} local={fi['size']} remote={remote_size}"
            )
    if ssh_remote_size(f"{CUBE_SHELF_REL}/step-viewer/manifest.json") != os.path.getsize(MANIFEST_LOCAL):
        errors.append("cube manifest size mismatch")

    # 4. report
    for fi in files:
        print(f"published: {args.project}/{fi['name']} ({fi['size']} bytes, sha256 {fi['sha256'][:12]}...)")
        print(f"viewer: {viewer_url(args.project, fi['name'])}")
    if errors:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        return 1
    print(f"OK: {len(files)} file(s) verified on OneDrive and cube shelf. manifest updated {now}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
