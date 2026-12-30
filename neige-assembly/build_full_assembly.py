"""Build the Neige full assembly (case + bars + PCB + real Choc V2 switches + PFF keycaps).

Switch model: koktoh/keyswitch_model Choc V2 (wizard.step), exterior solids only
(bottom / top / stem_wizard), fused per switch, instanced via moved() so the STEP
stores the geometry once.
Keycaps: PFF original profile (PFF_original.stp), one solid per size, instanced.
Switch centers: the PCB's D5 center holes (r=2.5 cylinders of the board solid),
taken from the cylinder AXIS location -- face centroids of these holes are biased
(+2.5 in Y here) and must not be used. Verified against the SW_choc_v2 MXAligned
footprint: D3 pin holes sit at exactly (0, -5.95) and (-5, -3.75) from the D5 axis,
and the wizard model's post (at its origin) and pin tips land on the holes.
Stack (per the user's PFF-height-reference.json): switch PCB plane z=0 at PCB top,
stem tip at +8.6; PFF skirt plane at PCB top + 6.10 (stem tip seats on the cap's
hole roof, skirt = roof - 2.4999 in cap local terms).
"""

import os
from pathlib import Path

from build123d import (
    Color, Compound, Pos, export_step, import_step,
)
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common
from OCP.GeomAbs import GeomAbs_Cylinder


HERE = Path(__file__).resolve().parent
SOURCE = HERE.parent / "incoming" / "neige"
MODELS = HERE / "models"
OUTPUT = HERE / "Neige_FullAssembly.step"
PCB_OFFSET = 6.1
PCB_TOP = PCB_OFFSET + 1.51
CAP_SKIRT_ABOVE_PCB = 6.1001  # assembled skirt plane above PCB top (user reference)
UNITS = (
    [1] * 11 + [1.75]
    + [1.25] + [1] * 10 + [1.5]
    + [1.75] + [1] * 11
)
COUNTS = {"CaseBottom": 1, "Bar": 1, "Bar_L": 1, "PCB": 200, "Switches": 36, "Keycaps": 36}


def switch_centers(pcb) -> list[tuple[float, float]]:
    board = max(pcb.solids(), key=lambda s: s.volume)
    centers, pin_holes = set(), set()
    for f in board.faces():
        ad = BRepAdaptor_Surface(f.wrapped)
        if ad.GetType() != GeomAbs_Cylinder:
            continue
        r = ad.Cylinder().Radius()
        loc = ad.Cylinder().Axis().Location()
        if 2.3 < r < 2.7:
            centers.add((round(loc.X(), 2), round(loc.Y(), 2)))
        elif 1.3 < r < 1.7:
            pin_holes.add((round(loc.X(), 2), round(loc.Y(), 2)))
    centers = sorted(centers, key=lambda p: (-p[1], p[0]))
    if len(centers) != 36:
        raise ValueError(f"expected 36 center holes, got {len(centers)}")
    # the wizard switch sits unrotated: its pin tips are at (0, -5.90) and
    # (-5.00, -3.80) in its own frame, so each center needs D3 holes at
    # (0, -5.95) and (-5, -3.75) (the MXAligned footprint geometry)
    for cx, cy in centers:
        for dx, dy in ((0.0, -5.95), (-5.0, -3.75)):
            if not any(abs(px - (cx + dx)) < 0.06 and abs(py - (cy + dy)) < 0.06
                       for px, py in pin_holes):
                raise ValueError(f"pin hole missing near center {(cx, cy)} offset {(dx, dy)}")
    rows = {}
    for x, y in centers:
        rows.setdefault(y, []).append(x)
    if sorted(len(v) for v in rows.values()) != [12, 12, 12]:
        raise ValueError(f"unexpected row structure: { {k: len(v) for k, v in rows.items()} }")
    return centers


def make_switch():
    w = import_step(MODELS / "wizard.step")
    ext = [c for c in w.children if c.label in ("bottom", "top", "stem_wizard")]
    if len(ext) != 3:
        raise ValueError(f"wizard exterior solids not found: {[c.label for c in w.children]}")
    fused, = ext[0].fuse(ext[1], ext[2]).clean().solids()
    fused.color = Color(0.82, 0.80, 0.78)
    return fused


def make_caps() -> dict[float, object]:
    a = import_step(MODELS / "PFF_original.stp")
    want = {1: 18.2, 1.25: 23.0, 1.5: 27.7, 1.75: 32.5}
    caps = {}
    for u, wdt in want.items():
        for s in a.solids():
            bb = s.bounding_box()
            if (abs((bb.max.X - bb.min.X) - wdt) < 0.15
                    and abs((bb.max.Y - bb.min.Y) - 18.2) < 0.15
                    and abs(bb.min.Z - (-5.6026)) < 0.01
                    and 5.6 < (bb.max.Z - bb.min.Z) < 5.7):
                # center on bbox XY; local z=0 at the skirt plane (stem bottom is 0.5999 below it)
                cap = s.moved(Pos(-(bb.min.X + bb.max.X) / 2, -(bb.min.Y + bb.max.Y) / 2, -(bb.min.Z + 0.5999)))
                cap.color = Color(0.93, 0.92, 0.90)
                caps[u] = cap
                break
        if u not in caps:
            raise ValueError(f"PFF cap not found for {u}u")
    return caps


def build_assembly() -> Compound:
    case = import_step(SOURCE / "Neige_assembly.step")
    pcb_src = import_step(SOURCE / "Neige_PCB.step")
    centers = switch_centers(pcb_src)

    flat = []
    for s in pcb_src.solids():
        s.label = "PCB"
        s.color = Color(0.08, 0.20, 0.14)
        flat.append(s)
    pcb = Compound(label="PCB", children=flat)
    pcb.move(Pos(Z=PCB_OFFSET))

    switch = make_switch()
    caps = make_caps()
    switches, keycaps = [], []
    for (x, y), u in zip(centers, UNITS, strict=True):
        sw = switch.moved(Pos(x, y, PCB_TOP))
        sw.label = "Switches"
        switches.append(sw)
        cap = caps[u].moved(Pos(x, y, PCB_TOP + CAP_SKIRT_ABOVE_PCB))
        cap.label = "Keycaps"
        keycaps.append(cap)

    return Compound(label=OUTPUT.stem, children=[
        *case.children, pcb,
        Compound(label="Switches", children=switches),
        Compound(label="Keycaps", children=keycaps),
    ])


def common_volume(a, b) -> float:
    op = BRepAlgoAPI_Common(a.wrapped, b.wrapped)
    if not op.IsDone():
        raise RuntimeError(f"Intersection failed: {a.label} / {b.label}")
    return sum(s.volume for s in Compound(op.Shape()).solids())


def verify(assembly: Compound) -> None:
    parts = {p.label: p for p in assembly.children}
    counts = {name: len(p.solids()) for name, p in parts.items()}
    total = len(assembly.solids())
    if counts != COUNTS or total != sum(COUNTS.values()):
        raise ValueError(f"Unexpected STEP structure: {counts}, total={total}")
    for name in ("Switches", "Keycaps"):
        if {child.label for child in parts[name].children} != {name}:
            raise ValueError(f"Group label mismatch in {name}")

    bounds = assembly.bounding_box()
    print("STEP bbox (mm):")
    for axis, lo, hi in zip("XYZ", bounds.min, bounds.max):
        print(f"  {axis}: {lo:.4f} .. {hi:.4f}")

    print("Part            Solids    Volume (mm^3)")
    total_volume = 0.0
    for name, part in parts.items():
        volume = part.volume
        total_volume += volume
        print(f"{name:15s} {len(part.solids()):6d} {volume:14.3f}")
    print(f"{'Total':15s} {total:6d} {total_volume:14.3f}")

    bars = Compound([parts["Bar"], parts["Bar_L"]], label="Bars")
    cap_top = parts["Keycaps"].bounding_box().max.Z
    bar_top = bars.bounding_box().max.Z
    print(f"Bar top Z: {bar_top:.3f}  Keycap top Z: {cap_top:.3f}")
    print("Common volume (mm^3):")
    for a, b in ((parts["PCB"], parts["CaseBottom"]),
                 (parts["Switches"], parts["CaseBottom"]),
                 (parts["Keycaps"], parts["CaseBottom"]),
                 (parts["Keycaps"], bars),
                 (parts["Switches"], parts["PCB"]),
                 (parts["Switches"], parts["Keycaps"])):
        print(f"  {a.label} / {b.label}: {common_volume(a, b):.4f}")


def main() -> None:
    assembly = build_assembly()
    verify(assembly)
    export_step(assembly, OUTPUT)
    print(f"Wrote {OUTPUT} ({os.path.getsize(OUTPUT)} bytes)")


if __name__ == "__main__":
    main()
