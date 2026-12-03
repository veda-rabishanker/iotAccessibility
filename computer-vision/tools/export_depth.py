"""Export Depth Anything V2 Small for the phone: one ONNX file, standard operators, fixed input.

Why a second export: detector/weights/depth/model.onnx (the laptop's, from onnx-community) is
ONNX Runtime's optimised graph. It has Microsoft-only fused operators (MultiHeadAttention,
SkipLayerNormalization) that Core ML cannot run, dynamic shapes (the app only enables Core ML
for fixed shapes), and its weights in a separate .onnx_data file. On the iPhone all three
would put the model on the CPU. This export has none of them.

Input: ``pixel_values`` float32 [1, 3, 182, 238], RGB, ImageNet mean/std. That is the size
``detector/depth.py`` already picks for a 640x480 (or 320x240) frame: short side 182, both
sides multiples of 14. Output: ``predicted_depth`` [1, 182, 238], relative closeness
(higher = nearer), the same as the laptop model.

Setup once (from computer-vision/; the export venv from export_models.py, plus transformers):
    tools/.venv-export/Scripts/python -m pip install -r tools/requirements-export.txt
Run:
    tools/.venv-export/Scripts/python tools/export_depth.py
Writes detector/weights/depth_phone.onnx (~99 MB; gitignored like all weights). The weights
(Apache-2.0) download from Hugging Face into tools/.export-cache/.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
WEIGHTS = ROOT / "detector" / "weights"
CACHE = Path(__file__).resolve().parent / ".export-cache"
TARGET = WEIGHTS / "depth_phone.onnx"
REPO = "depth-anything/Depth-Anything-V2-Small-hf"
HEIGHT, WIDTH = 182, 238
OPSET = 20  # Gelu is a standard operator from 20 (17 spells it with Erf); LayerNormalization from 17


def main() -> None:
    import torch
    from transformers import AutoModelForDepthEstimation

    model = AutoModelForDepthEstimation.from_pretrained(
        REPO, cache_dir=str(CACHE), attn_implementation="eager"
    ).eval()

    class Closeness(torch.nn.Module):
        def __init__(self, inner):
            super().__init__()
            self.inner = inner

        def forward(self, pixel_values):
            return self.inner(pixel_values=pixel_values).predicted_depth

    dummy = torch.randn(1, 3, HEIGHT, WIDTH)
    raw = TARGET.with_suffix(".raw.onnx")
    torch.onnx.export(
        Closeness(model),
        (dummy,),
        str(raw),
        input_names=["pixel_values"],
        output_names=["predicted_depth"],
        opset_version=OPSET,
        dynamo=False,
        do_constant_folding=True,
    )

    import onnx
    import onnxruntime as ort
    import onnxslim

    # ONNX Runtime's *basic* level folds the Shape -> Gather -> Concat size arithmetic (all known
    # with a fixed input) into constants. Core ML's ML Program has no Gather. The *extended*
    # level is avoided: it adds the Microsoft-only fused operators this export exists to avoid.
    folded = TARGET.with_suffix(".folded.onnx")
    options = ort.SessionOptions()
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    options.optimized_model_filepath = str(folded)
    ort.InferenceSession(str(raw), options, providers=["CPUExecutionProvider"])
    slim = onnxslim.slim(onnx.load(str(folded)))
    onnx.save(slim, str(TARGET))  # < 2 GB, so the weights stay inside the one file
    raw.unlink()
    folded.unlink()
    _check(model, dummy)


def _check(model, dummy) -> None:
    """Fixed shape, standard operators only, and the same numbers as PyTorch."""
    import onnx
    import onnxruntime as ort
    import torch

    graph = onnx.load(str(TARGET))
    domains = {n.domain for n in graph.graph.node if n.domain not in ("", "ai.onnx")}
    if domains:
        raise SystemExit(f"non-standard operator domains in the export: {sorted(domains)}")
    session = ort.InferenceSession(str(TARGET), providers=["CPUExecutionProvider"])
    shape = session.get_inputs()[0].shape
    if list(shape) != [1, 3, HEIGHT, WIDTH]:
        raise SystemExit(f"input shape {shape}, expected [1, 3, {HEIGHT}, {WIDTH}]")
    ours = session.run(None, {"pixel_values": dummy.numpy()})[0]
    with torch.no_grad():
        theirs = model(pixel_values=dummy).predicted_depth.numpy()
    worst = float(np.max(np.abs(ours - theirs)) / max(1e-6, float(np.max(np.abs(theirs)))))
    if worst > 1e-3:
        raise SystemExit(f"ONNX differs from PyTorch by {worst:.2e} of the range")
    ops = sorted({n.op_type for n in graph.graph.node})
    size_mb = TARGET.stat().st_size / 1e6
    print(f"{TARGET.name}: input {shape}, output {list(ours.shape)}, {size_mb:.0f} MB, "
          f"max difference {worst:.1e}, operators: {', '.join(ops)}")


if __name__ == "__main__":
    sys.exit(main())
