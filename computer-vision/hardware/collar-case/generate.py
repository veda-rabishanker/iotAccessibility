"""Export Strider's Micro-USB collar case. Dimensions are in millimetres."""

from pathlib import Path

import numpy as np
import trimesh
from manifold3d import CrossSection, JoinType, Manifold, set_circular_segments


set_circular_segments(64)

# Pocket for the camera and its ESP32-CAM-MB adapter. Fit with the actual hardware.
POCKET_WIDTH = 28.8
POCKET_LENGTH = 45.5
WALL = 2.2
END_WALL = 3.0
FLOOR = 2.2
RIM = 26.5
COVER = 2.0
WIDTH = POCKET_WIDTH + 2 * WALL
LENGTH = POCKET_LENGTH + 2 * END_WALL

# The bottom cutout takes the molded plug with the cable already connected.
USB_WIDTH = 22.0
USB_SILL = FLOOR
USB_RELIEF_END = -17.5

# Window size at its inner face. The opening widens at 45° toward the front.
LENS_Y = 7.0
WINDOW_WIDTH = 20.0
WINDOW_LENGTH = 22.0

RAIL_BOTTOM, RAIL_TOP = -11.8, 20.2
RAIL_NECK = 8.0
RAIL_HEIGHT = 2.0
CHANNEL_DEPTH = 2.3
DETENT_Y = RAIL_TOP - 5.0
SPINE_TOP = 4.4

LIP_GAP = 0.25
LIP_DEPTH = 3.0
LIP_THICKNESS = 1.1
SNAP_CENTER = 1.8
SNAP_RADIUS = 0.65
SNAP_Y_START, SNAP_Y_END = -14.5, 14.5


def box(x0, x1, y0, y1, z0, z1):
    return Manifold.cube((x1 - x0, y1 - y0, z1 - z0)).translate((x0, y0, z0))


def rounded_section(width, length, radius):
    return CrossSection.square((width - 2 * radius, length - 2 * radius), True).offset(
        radius, JoinType.Round
    )


def cylinder_y(x, y0, y1, z, radius):
    return Manifold.cylinder(y1 - y0, radius).rotate((-90, 0, 0)).translate((x, y0, z))


def dovetail(neck, depth, y0, y1, z0):
    half_neck = neck / 2
    half_top = half_neck + depth
    profile = CrossSection([[(-half_neck, 0), (half_neck, 0), (half_top, depth), (-half_top, depth)]])
    return Manifold.extrude(profile, y1 - y0).rotate((90, 0, 0)).translate((0, y1, z0))


def make_base():
    base = Manifold.extrude(rounded_section(WIDTH, LENGTH, 3.0), RIM)
    base -= box(-POCKET_WIDTH / 2, POCKET_WIDTH / 2, -POCKET_LENGTH / 2, POCKET_LENGTH / 2, FLOOR, RIM + 1)
    # Reinforce the back behind the closed end of the slide and keep the USB end low.
    base += box(-8.5, 8.5, USB_RELIEF_END - 0.1, POCKET_LENGTH / 2 + 0.1, FLOOR - 0.1, SPINE_TOP)
    base -= dovetail(RAIL_NECK + 0.6, CHANNEL_DEPTH, -LENGTH / 2 - 1, RAIL_TOP + 0.3, -0.03)
    base -= Manifold.sphere(0.82, 48).translate((0, DETENT_Y, CHANNEL_DEPTH - 0.17))

    base -= box(-USB_WIDTH / 2, USB_WIDTH / 2, -LENGTH / 2 - 1, USB_RELIEF_END, USB_SILL, RIM + 1)
    for y in (-10.0, -4.0, 2.0):
        vent = Manifold.cylinder(WIDTH + 2, 1.6).rotate((0, 90, 0))
        base -= vent.translate((-WIDTH / 2 - 1, y, 13.0))
    for side in (-1, 1):
        base -= cylinder_y(side * POCKET_WIDTH / 2, SNAP_Y_START - 1, SNAP_Y_END + 1, RIM - SNAP_CENTER, 0.82)
    return base


def make_lid():
    lid = Manifold.extrude(rounded_section(WIDTH, LENGTH, 3.0), COVER)
    lip_x = POCKET_WIDTH / 2 - LIP_GAP
    # Two independent lip legs can flex inward, leaving the bottom cable path clear.
    for side in (-1, 1):
        x0, x1 = sorted((side * (lip_x - LIP_THICKNESS), side * lip_x))
        lid += box(x0, x1, SNAP_Y_START - 1, SNAP_Y_END + 1, -LIP_DEPTH, 0.15)
        lid += cylinder_y(side * (lip_x - 0.17), SNAP_Y_START, SNAP_Y_END, -SNAP_CENTER, SNAP_RADIUS)

    inner = rounded_section(WINDOW_WIDTH, WINDOW_LENGTH, 3.0)
    outer = rounded_section(WINDOW_WIDTH + 2 * COVER, WINDOW_LENGTH + 2 * COVER, 3.0 + COVER)
    mouth = Manifold.batch_hull([
        Manifold.extrude(inner, 0.05).translate((0, LENS_Y, -0.05)),
        Manifold.extrude(outer, 0.05).translate((0, LENS_Y, COVER)),
    ])
    return lid - mouth


def tilt_about_bottom(part, angle):
    return part.translate((0, -RAIL_BOTTOM, 0)).rotate((angle, 0, 0)).translate((0, RAIL_BOTTOM, 0))


def make_clip(tilt):
    # Wide tongue and rounded grip rib reduce collar twist. The open end points down.
    half_width = 11.0
    plate_back = -3.0
    mouth_gap = 2.8
    tongue_top = plate_back - mouth_gap
    tongue_back = tongue_top - 2.4
    tip_y = RAIL_BOTTOM - 6.0
    face = box(-half_width, half_width, RAIL_BOTTOM, RAIL_TOP, -0.6, 0)
    plate = box(-half_width, half_width, RAIL_BOTTOM, RAIL_TOP, plate_back, 0)
    bridge = box(-half_width, half_width, RAIL_TOP - 5, RAIL_TOP, tongue_back, plate_back + 0.1)
    tongue = box(-half_width, half_width, tip_y, RAIL_TOP, tongue_back, tongue_top)
    rib = Manifold.cylinder(2 * half_width, 1.9).rotate((0, 90, 0))
    rib = rib.translate((-half_width, tip_y + 5, tongue_top))
    flare = Manifold.batch_hull([
        box(-half_width, half_width, tip_y - 0.2, tip_y + 0.4, tongue_back, tongue_top),
        box(-half_width, half_width, tip_y - 3, tip_y - 2.6, tongue_back - 1, tongue_top - 1),
    ])
    spring = tilt_about_bottom(plate + bridge + tongue + rib + flare, -tilt)
    wedge = Manifold.batch_hull([face, tilt_about_bottom(face, -tilt)])
    rail = dovetail(RAIL_NECK, RAIL_HEIGHT, RAIL_BOTTOM, RAIL_TOP, -0.2)
    detent = Manifold.sphere(0.9, 48).translate((0, DETENT_Y, 1.58))
    return spring + wedge + rail + detent


def check_clearances(base, lid, clips):
    # Verify the assembled case leaves an unobstructed rectangular path for a bulky plug.
    closed_lid = lid.translate((0, 0, RIM))
    plug_path = box(-10, 10, -LENGTH / 2 - 3, USB_RELIEF_END - 0.2, 2.4, 15.4)
    assert ((base + closed_lid) ^ plug_path).volume() < 0.001, "The Micro-USB path is obstructed"

    # The snap beads flex into their grooves. The clip's bump only interferes
    # while sliding, then clears the back of the case when seated in the dimple.
    assert 0 < (base ^ closed_lid).volume() < 12, "Unexpected lid interference"
    reverse_lid = lid.rotate((0, 0, 180)).translate((0, 0, RIM))
    assert abs((base ^ closed_lid).volume() - (base ^ reverse_lid).volume()) < 0.001, "Lid is not reversible"
    for clip in clips:
        assert (base ^ clip).volume() < 0.001, "Seated clip does not clear the base"
        assert 0 < (base ^ clip.translate((0, -2, 0))).volume() < 1, "Clip detent does not engage as expected"
        assert (clip ^ plug_path).volume() < 0.001, "Clip blocks the plug path"

    # The window clears an assumed 90° cone from a lens up to 4 mm behind its
    # inner face and 2 mm off centre. The real camera still needs a stream test.
    lens_recess = 4.0
    for x in (-2.0, 2.0):
        for y in (LENS_Y - 2.0, LENS_Y + 2.0):
            cone = Manifold.cylinder(lens_recess + COVER + 0.2, 0.0, lens_recess + COVER + 0.2)
            assert (lid ^ cone.translate((x, y, -lens_recess))).volume() < 0.001, "Lens cone hits lid"


def export(part, path):
    assert len(part.decompose()) == 1, f"{path.name}: expected one connected solid"
    source = part.to_mesh()
    mesh = trimesh.Trimesh(np.asarray(source.vert_properties)[:, :3], source.tri_verts, process=False)
    mesh.apply_translation((0, 0, -mesh.bounds[0, 2]))
    mesh.export(path)
    # Validate the STL after export, when its vertices have been rounded to float32.
    stl = trimesh.load_mesh(path)
    assert stl.is_volume, f"{path.name}: invalid STL volume"
    assert stl.unique_faces().all() and stl.nondegenerate_faces().all(), f"{path.name}: bad triangles"
    print(f"{path.name}: {' × '.join(f'{size:.2f}' for size in stl.extents)} mm")


if __name__ == "__main__":
    output = Path(__file__).resolve().parent / "print"
    output.mkdir(exist_ok=True)
    base, lid = make_base(), make_lid()
    clips = {angle: make_clip(angle) for angle in (5, 10)}
    check_clearances(base, lid, clips.values())
    export(base, output / "base-micro-usb.stl")
    export(lid.rotate((180, 0, 0)), output / "lid-wide-lens.stl")
    for angle, clip in clips.items():
        export(clip.rotate((0, 90, 0)), output / f"collar-clip-{angle:02}deg.stl")
