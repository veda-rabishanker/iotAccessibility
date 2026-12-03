# Strider collar case for Micro-USB

This revision of the team's v2 case is sized for the AI-Thinker ESP32-CAM with its OV2640 camera stacked on an ESP32-CAM-MB Micro-USB adapter. The cable exits downward to a 5 V power bank in a pocket. These are prototype STLs. The actual adapter, plug, printer and demo shirt still need a fit check.

## Print and fit

- Print `print/base-micro-usb.stl`, `print/lid-wide-lens.stl` and `print/collar-clip-05deg.stl` at 100% scale in PETG. The optional 10° clip points the camera farther down. The clip files are already on their sides for the spring. Preview the slide channel and grooves in the slicer and keep any support out of the channel where possible.
- The assembled shell is 33.2 × 51.5 × 28.5 mm before the clip. The 28.8 × 45.5 mm board pocket has 22.1 mm from the raised rear spine to the inside of the lid. Compare those dimensions with the **stacked** boards and lens, and orient the Micro-USB port toward the lower opening. The bottom opening is 22 mm wide. The model clears a centred 20 × 13 mm plug envelope near the rear floor. Check the width, thickness and alignment of your molded plug before printing.
- Test-fit without power first. With the lens centred in the lid window, use thin, nonconductive foam shims at free PCB edges to stop movement and bring the lens within about 4 mm of the lid's inside face. Leave the camera ribbon, antenna end, chips and vents clear. Neither the lid nor a shim should press against the lens. Check that the lid snaps shut easily and that the plug seats fully without touching the case.
- Slide the clip up the rear channel until it seats. Use a firm, doubled-over edge near the centre of the shirt opening or placket, with the lens facing outward and the USB cable pointing down. If the collar rolls, covers the lens or lets the unit swing, move the clip to the firmer placket. Keep a small slack loop and secure the cable to clothing below the case so the power bank cannot tug the connector or turn the camera.

## Walk check

1. Power the assembled camera from the demo power bank (5 V, at least 1 A per the firmware handoff). Run the laptop viewer as the camera's sole stream client. Compare the same view with and without the lid. Check all four corners for a dark rim and make sure the picture is upright. If the camera sits upside down with the port down, rotate the lid 180° to move the opening to the other end, and use the firmware's `/control?flip=1` if the picture also needs rotation.
2. Clip it to the actual demo shirt. Walk a short indoor loop, turn your head and shoulders, and sit and stand. Check the recording for collar fabric in frame, side-to-side swing, and whether the walking path and the space ahead stay visible. Start with 5° and try 10° if the 5° view points too high.
3. Keep it streaming for several minutes, then compare frame rate and dropouts with the bare setup on the same hotspot. Gently move the slack cable while watching for resets. Recheck the clip and cable after the walk. These checks require the physical prototype.

## Regenerate

The source in `generate.py` exports the four STLs and checks closed meshes, the lens viewing cone, the plug path and the nominal clip and lid fit. Adjust the pocket, aperture centre or plug opening dimensions there if your hardware differs.

```sh
uv run --no-project --with manifold3d --with numpy --with trimesh python computer-vision/hardware/collar-case/generate.py
```
