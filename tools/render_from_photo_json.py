#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
render_from_photo_json.py — 撮影モード（STEPビューア photo）の設定 JSON を
Blender / Cycles で本番レンダリングする消費者スクリプト。

使い方:
  blender -b -P render_from_photo_json.py -- \
      --json  settings.json \
      --model model.glb \
      --out   render.png \
      [--env studio.exr] [--samples 128] [--scale 100] \
      [--light-scale 1.0] [--env-scale 1.0] [--save-blend scene.blend]

対応:
  - JSON は step-viewer-photo の version 3（現行）と version 2
    （v2 のライト強さは photo.js と同じ概算換算で v3 方式へ寄せる）。
    旧スタジオ v1（app=photo-studio）は対象外。
  - モデルは Blender が読める形式（glb/gltf/stl/obj/fbx/blend）。
    STEP は直接読めないので、OCCT 等で glTF 化したものを渡すこと。
  - JSON の blender* 参考値（(x,-z,y) 変換済み）を正として使う。

変換の方針（JSON の meta に書かれた注意と対応）:
  - カメラ: blender.position / target / up から基底を直接組む。
    FOV は垂直角として sensor_fit=VERTICAL で angle に入れる。
  - ライト: three の強さは candela（decay=2）。Blender のスポットは W。
    照度 I/d^2 の数値が揃うよう放射強度 (W/sr) = I (cd) とみなし、
    energy = I × Ω（Ω=2π(1-cos(半角))）を既定にする。トーンマッピング差
    （ACES vs AgX）もあり完全一致はしないので、--light-scale /
    --env-scale で目視校正する前提（JSON 側の注記どおり）。
  - 露出: Blender の view_settings.exposure は EV そのものなので
    exposureEV をそのまま入れる（three は multiplier = 2**EV）。
  - 環境光: --env の HDRI を照明に使い、カメラに映る背景は three と
    同じシーン背景色に寄せる（Light Path の Is Camera Ray で切替）。
    HDRI 未指定なら背景色をそのまま World に使う。
  - マテリアル: partMaterials の preset は photo.js の PRESETS 表
    （linear RGB、Blender 本番と揃えた値）を埋め込んで再現する。
    preset=step は取り込んだ素材のまま、preset=custom は color の
    hex（sRGB）を linear 化して metal/rough（JSON の実効値）を使う。
    ビーズブラストの微細ノイズ（roughnessMap/bump）は未再現で、
    粗さの平均値のみで近似する。
  - 分解（explode）: 部品を積層軸方向の重心順に層とみなし、
    gap = modelRadius * 0.6 * rank * (explode/100) を足す
    （photo.js の applyExplode と同じ式。軸は museum/studio が +Z、
    wall は壁からカメラへ向かう水平方向）。
  - セット: museum の台座（plinth.height/margin、灰 0.55 linear・粗さ
    0.92）、wall の壁面と床、床（白 0.99 linear・粗さ 1.0、wall 時は
    0.03）を photo.js の寸法式どおりに置く。
    wall のモデル姿勢は three の poseGroup.rotation.x = +90° と等価な
    Blender の X 軸 +90° 回転をモデル中心まわりに適用する。
"""

import argparse
import json
import math
import os
import sys

import bpy
from mathutils import Matrix, Vector

# photo.js の PRESETS（linear RGB / metal / rough）。'step' と 'custom' は値を持たない。
PRESETS = {
    "aluminum":      {"rgb": (0.48, 0.49, 0.51),  "metal": 1.0, "rough": 0.38},
    "aluminumRaw":   {"rgb": (0.58, 0.59, 0.60),  "metal": 1.0, "rough": 0.62},
    "aluminumWhite": {"rgb": (0.80, 0.81, 0.82),  "metal": 0.2, "rough": 0.50},
    "stainless":     {"rgb": (0.56, 0.57, 0.58),  "metal": 1.0, "rough": 0.22},
    "brass":         {"rgb": (0.55, 0.38, 0.14),  "metal": 1.0, "rough": 0.32},
    "resinWhite":    {"rgb": (0.72, 0.71, 0.70),  "metal": 0.0, "rough": 0.45},
    "resinBlack":    {"rgb": (0.02, 0.02, 0.022), "metal": 0.0, "rough": 0.55},
    "pcb":           {"rgb": (0.04, 0.04, 0.045), "metal": 0.0, "rough": 0.60},
    "pcbGreen":      {"rgb": (0.02, 0.16, 0.05),  "metal": 0.0, "rough": 0.55},
    "pcbWhite":      {"rgb": (0.72, 0.73, 0.72),  "metal": 0.0, "rough": 0.50},
    "pcbBlack":      {"rgb": (0.015, 0.015, 0.016), "metal": 0.0, "rough": 0.45},
}

SCENE_BG = {  # photo.js の SCENES[].bg（sRGB hex）
    "museum": (0xF4, 0xF4, 0xF4),
    "wall":   (0x17, 0x18, 0x1A),
    "studio": (0xFF, 0xFF, 0xFF),
}




def srgb_to_linear(c):
    c = c / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_to_linear_rgb(h):
    h = h.lstrip("#")
    return tuple(srgb_to_linear(int(h[i:i + 2], 16)) for i in (0, 2, 4))


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--json", required=True)
    p.add_argument("--model", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--env", default=None, help="HDRI (.exr/.hdr)。省略時は JSON の environmentSource が studio.exr なら app/photo/assets/studio.exr を探す")
    p.add_argument("--samples", type=int, default=128)
    p.add_argument("--scale", type=int, default=100, help="解像度スケール %（capture.size に対して）")
    p.add_argument("--light-scale", type=float, default=1.0)
    p.add_argument("--env-scale", type=float, default=1.0)
    p.add_argument("--save-blend", default=None)
    return p.parse_args(argv)


def load_state(path):
    with open(path, encoding="utf-8") as f:
        j = json.load(f)
    if j.get("app") != "step-viewer-photo":
        raise ValueError("step-viewer-photo の JSON ではありません（旧スタジオ v1 は対象外）")
    if j.get("version") not in (2, 3):
        raise ValueError(f"未対応の version です: {j.get('version')}")
    if j["version"] == 2:
        # photo.js の rescaleLegacyLights と同じ概算換算
        for L in j.get("lights", []):
            L["intensity"] = max(0.0, min(10.0, (L["intensity"] / 100.0) * L["distance"] ** 2))
    return j


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def import_model(path):
    ext = os.path.splitext(path)[1].lower()
    before = set(bpy.data.objects)
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == ".stl":
        try:
            bpy.ops.wm.stl_import(filepath=path)
        except AttributeError:
            bpy.ops.import_mesh.stl(filepath=path)
    elif ext == ".obj":
        try:
            bpy.ops.wm.obj_import(filepath=path)
        except AttributeError:
            bpy.ops.import_scene.obj(filepath=path)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=path)
    elif ext == ".blend":
        with bpy.data.libraries.load(path) as (src, dst):
            dst.objects = list(src.objects)
        for ob in dst.objects:
            if ob is not None:
                bpy.context.scene.collection.objects.link(ob)
    else:
        raise ValueError(f"未対応のモデル形式です: {ext}（STEP は glTF 化してから渡してください）")
    return [o for o in bpy.data.objects if o not in before and o.type == "MESH"]


def world_bbox(objects):
    mn = Vector((float("inf"),) * 3)
    mx = Vector((float("-inf"),) * 3)
    for o in objects:
        for c in o.bound_box:
            w = o.matrix_world @ Vector(c)
            mn = Vector(map(min, mn, w))
            mx = Vector(map(max, mx, w))
    return mn, mx


def translate_objects(objects, delta):
    for o in objects:
        o.matrix_world = Matrix.Translation(delta) @ o.matrix_world


def rotate_objects_about(objects, center, axis, angle_rad):
    rot = Matrix.Rotation(angle_rad, 4, axis)
    m = Matrix.Translation(center) @ rot @ Matrix.Translation(-center)
    for o in objects:
        o.matrix_world = m @ o.matrix_world


def make_material(name, rgb_linear, metal, rough):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*rgb_linear, 1.0)
    bsdf.inputs["Metallic"].default_value = metal
    bsdf.inputs["Roughness"].default_value = rough
    return mat


def part_match_tokens(part):
    """partMaterials のエントリから、オブジェクト名照合用のトークンを作る。"""
    tokens = []
    if part.get("name"):
        tokens.append(part["name"])
    key = part.get("key", "")
    if key.startswith("builtin/"):
        tokens.append(key.split("/", 1)[1])  # case / plate / switches / caps
    elif "/" in key and "#" in key:
        tokens.append(key.split("/", 1)[1].split("#", 1)[0])  # STEP ファイル名
    return [t for t in tokens if t]


def apply_materials(objects, part_materials):
    unmatched = []
    for part in part_materials:
        preset = part.get("preset")
        if preset == "step":
            continue  # 取り込んだ素材（STEP 色）のまま
        tokens = part_match_tokens(part)
        targets = [o for o in objects
                   if any(t == o.name or t.lower() in o.name.lower() for t in tokens)]
        if not targets and len(part_materials) == 1 and len(objects) == 1:
            targets = objects  # 単一部品×単一メッシュなら対応付けは自明
        if not targets:
            unmatched.append(part.get("name") or part.get("key"))
            continue
        if preset == "custom":
            rgb = hex_to_linear_rgb(part.get("color", "#ffffff"))
            metal, rough = part.get("metal", 0.0), part.get("rough", 0.5)
        elif preset in PRESETS:
            pr = PRESETS[preset]
            rgb = pr["rgb"]
            metal = part.get("metal", pr["metal"])
            rough = part.get("rough", pr["rough"])
        else:
            unmatched.append(part.get("name") or part.get("key"))
            continue
        mat = make_material(f"photo_{part.get('name') or preset}", rgb, metal, rough)
        for o in targets:
            o.data.materials.clear()
            o.data.materials.append(mat)
    for name in unmatched:
        print(f"[photo-json] WARN: マテリアルを対応付けられなかった部品: {name}")
    return unmatched


def setup_world(state, env_path, env_scale):
    scene_name = state.get("scene", "museum")
    bg_srgb = SCENE_BG.get(scene_name, (0xFF, 0xFF, 0xFF))
    bg_linear = tuple(srgb_to_linear(c) for c in bg_srgb)
    env_intensity = state.get("environmentIntensity", 0.35)

    world = bpy.data.worlds.new("World")
    bpy.context.scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    out = nt.nodes["World Output"]

    def bg_node(color, strength):
        n = nt.nodes.new("ShaderNodeBackground")
        n.inputs["Color"].default_value = (*color, 1.0)
        n.inputs["Strength"].default_value = strength
        return n

    if env_path and os.path.exists(env_path):
        tex = nt.nodes.new("ShaderNodeTexEnvironment")
        tex.image = bpy.data.images.load(env_path)
        env_bg = bg_node((1, 1, 1), env_intensity * env_scale)
        nt.links.new(tex.outputs["Color"], env_bg.inputs["Color"])
        # カメラに映る背景は three の scene.background と同じく色そのまま（強さ 1.0）
        flat_bg = bg_node(bg_linear, 1.0)
        light_path = nt.nodes.new("ShaderNodeLightPath")
        mix = nt.nodes.new("ShaderNodeMixShader")
        nt.links.new(light_path.outputs["Is Camera Ray"], mix.inputs["Fac"])
        nt.links.new(env_bg.outputs["Background"], mix.inputs[1])
        nt.links.new(flat_bg.outputs["Background"], mix.inputs[2])
        nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])
    else:
        flat_bg = bg_node(bg_linear, 1.0)
        nt.links.new(flat_bg.outputs["Background"], out.inputs["Surface"])


def add_plane(name, size_x, size_y, location, rotation, rgb_linear, rough):
    bpy.ops.mesh.primitive_plane_add(size=1.0, location=location, rotation=rotation)
    o = bpy.context.active_object
    o.name = name
    o.scale = (size_x, size_y, 1.0)
    bpy.ops.object.transform_apply(scale=True)
    o.data.materials.append(make_material(name, rgb_linear, 0.0, rough))
    return o


def add_box(name, size, location, rgb_linear, rough):
    bpy.ops.mesh.primitive_cube_add(location=location)
    o = bpy.context.active_object
    o.name = name
    o.scale = tuple(s / 2.0 for s in size)  # 既定キューブは一辺 2
    bpy.ops.object.transform_apply(scale=True)
    o.data.materials.append(make_material(name, rgb_linear, 0.0, rough))
    return o


def build_set(state, model_size_three):
    """床・台座・壁を photo.js の寸法式で置く。座標は Blender（Z-up）。"""
    scene_name = state.get("scene", "museum")
    sx, sy, sz = model_size_three  # three: x=幅, y=高さ, z=奥行
    md = max(sx, sy, sz, 0.01)
    model_radius = Vector(model_size_three).length / 2.0
    floor_size = max(12.0, model_radius * 60.0)

    if scene_name == "wall":
        # 床: three では y = -(sz/2) - md*0.55 の水平面 → Blender では z がその値
        floor_rgb = (0.03, 0.03, 0.032)
        gap = max(0.006, min(0.03, sy * 0.8))
        # 壁: three (0, sy/2, -(sy/2)-gap) → Blender (0, (sy/2)+gap, sy/2)、法線は -Y 向き
        add_plane("wall", md * 7, md * 4.5, (0, sy / 2 + gap, sy / 2),
                  (math.radians(90), 0, 0), (0.042, 0.040, 0.037), 0.96)
        add_plane("floor", floor_size, floor_size, (0, 0, -(sz / 2) - md * 0.55),
                  (0, 0, 0), floor_rgb, 1.0)
    else:
        add_plane("floor", floor_size, floor_size, (0, 0, 0), (0, 0, 0),
                  (0.99, 0.99, 0.99), 1.0)
        if scene_name == "museum":
            plinth = state.get("plinth") or {}
            h = plinth.get("height", 0.025)
            margin = plinth.get("margin", 0.45)
            w = sx * (1 + margin) + 0.01
            d = sz * (1 + margin) + 0.01
            add_box("plinth", (w, d, max(h, 0.001)), (0, 0, h / 2), (0.55, 0.55, 0.55), 0.92)


def setup_camera(state):
    cam_data = bpy.data.cameras.new("Camera")
    cam = bpy.data.objects.new("Camera", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    c = state["camera"]["blender"]
    pos, tgt = Vector(c["position"]), Vector(c["target"])
    up = Vector(c["up"])
    z_cam = (pos - tgt).normalized()
    x_cam = up.cross(z_cam).normalized()
    y_cam = z_cam.cross(x_cam)
    rot = Matrix((x_cam, y_cam, z_cam)).transposed()
    cam.matrix_world = Matrix.Translation(pos) @ rot.to_4x4()
    cam_data.sensor_fit = "VERTICAL"
    cam_data.angle = math.radians(state.get("fovDegVertical", 40))
    cam_data.clip_start = 0.001
    cam_data.clip_end = 100.0
    return cam


def setup_lights(state, light_scale):
    for L in state.get("lights", []):
        if not L.get("enabled", True):
            continue
        data = bpy.data.lights.new(L.get("name", "light"), "SPOT")
        half = math.radians(L.get("blenderSpotSizeDeg", 60) / 2.0)
        solid_angle = 2 * math.pi * (1 - math.cos(half))
        # three の照度 I/d^2 と数値が揃うよう、放射強度 (W/sr) = I (cd) とみなし
        # energy[W] = I * Ω[sr] とする。ACES と AgX の差や環境光とのバランスは
        # --light-scale / --env-scale で目視校正する前提。
        data.energy = L.get("intensity", 0.0) * solid_angle * light_scale
        data.spot_size = math.radians(L.get("blenderSpotSizeDeg", 60))
        data.spot_blend = L.get("penumbra", 0.5)
        data.color = hex_to_linear_rgb(L.get("color", "#ffffff"))
        data.shadow_soft_size = 0.01
        obj = bpy.data.objects.new(L.get("name", "light"), data)
        bpy.context.scene.collection.objects.link(obj)
        pos = Vector(L["blenderPosition"])
        tgt = Vector(L["blenderTarget"])
        obj.location = pos
        direction = tgt - pos
        obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def apply_explode(objects, state, model_size_three, cam_pos, cam_tgt):
    explode = state.get("explode") or 0
    if explode <= 0 or len(objects) <= 1:
        return
    model_radius = Vector(model_size_three).length / 2.0
    if state.get("scene") == "wall":
        axis = Vector((cam_pos.x - cam_tgt.x, cam_pos.y - cam_tgt.y, 0.0))
        axis = axis.normalized() if axis.length > 1e-6 else Vector((0, 0, 1))
    else:
        axis = Vector((0, 0, 1))
    layers = []
    for o in objects:
        mn, mx = world_bbox([o])
        center = (mn + mx) / 2.0
        layers.append((center.dot(axis), o))
    layers.sort(key=lambda t: t[0])
    gap = model_radius * 0.6
    t = explode / 100.0
    for rank, (_, o) in enumerate(layers):
        if rank == 0:
            continue
        o.matrix_world = Matrix.Translation(axis * (rank * gap * t)) @ o.matrix_world


def main():
    args = parse_args()
    state = load_state(args.json)
    reset_scene()

    objects = import_model(args.model)
    if not objects:
        raise RuntimeError("モデルからメッシュが取り込めませんでした")

    meta = state.get("meta", {})
    model_size_three = meta.get("modelSizeMeters") or [0.139, 0.02, 0.139]
    sx, sy, sz = model_size_three

    # three 側の正規化に合わせる: 中心を x/y=0、底面を z=0（museum は台座の高さ分）
    mn, mx = world_bbox(objects)
    lift = (state.get("plinth") or {}).get("height", 0.025) if state.get("scene") == "museum" else 0.0
    center_xy = Vector(((mn.x + mx.x) / 2.0, (mn.y + mx.y) / 2.0, 0.0))
    translate_objects(objects, Vector((-center_xy.x, -center_xy.y, -mn.z + lift)))

    # wall 姿勢: three の Rx(+90°) は Blender でも X 軸 +90°（中心は (0,0,sy/2)）
    if state.get("scene") == "wall":
        rotate_objects_about(objects, Vector((0, 0, sy / 2.0)), "X", math.radians(90))

    apply_materials(objects, state.get("partMaterials", []))
    build_set(state, model_size_three)

    env_path = args.env
    if env_path is None and meta.get("environmentSource") == "studio.exr":
        cand = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                            "..", "app", "photo", "assets", "studio.exr")
        if os.path.exists(cand):
            env_path = cand
    setup_world(state, env_path, args.env_scale)

    cam = setup_camera(state)
    setup_lights(state, args.light_scale)
    c = state["camera"]["blender"]
    apply_explode(objects, state, model_size_three, Vector(c["position"]), Vector(c["target"]))

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = args.samples
    scene.cycles.use_denoising = True
    try:
        scene.cycles.device = "GPU"
    except Exception:
        pass
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = state.get("exposureEV", 0.0)

    cap = (state.get("capture") or {}).get("size", "2000x1500")
    w, h = (int(v) for v in cap.lower().split("x"))
    scene.render.resolution_x = w
    scene.render.resolution_y = h
    scene.render.resolution_percentage = args.scale
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = os.path.abspath(args.out)

    if args.save_blend:
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(args.save_blend))
    bpy.ops.render.render(write_still=True)
    print(f"[photo-json] rendered: {args.out} ({w}x{h} @ {args.scale}%)")


if __name__ == "__main__":
    main()
