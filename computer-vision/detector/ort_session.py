"""ONNX Runtime sessions that share the laptop CPU instead of fighting over it.

The viewer runs three models at once in their own threads: the live detector (8 Hz),
Depth Anything (4 Hz) and the mapping detector (2 Hz). ONNX Runtime's defaults give EACH
session about one worker thread per core and keep those threads spinning while they
wait. Three of them together pinned a 24-thread laptop at 94% and starved everything:

    defaults (together)   live 127 ms  depth 387 ms  map 849 ms (1.1 Hz)  CPU 94%
    capped, no spinning   live  63 ms  depth 189 ms  map 359 ms (2.0 Hz)  CPU 28%

That starvation is the likely reason the first walk confirmed 0 obstacles: a pole needs
3 sightings in about a second, and the mapping model was running at half its rate.

(Measured with the YOLOE-26m mapping model, now disabled: mapping reuses the live detector's
boxes, so the viewer runs two models, the live detector and depth.)

Set STRIDER_ORT_THREADS to override the per-session thread count.
"""

from __future__ import annotations

import os
from pathlib import Path


def threads_per_session(cpu_count: int | None = None, sessions: int = 3) -> int:
    """A fair share of the CPU for one of `sessions` concurrent models: 1-6 threads, or up to
    12 when it runs alone (the old --map-only: 383 ms at 6 threads, 252 ms at 12 on a 24-thread CPU)."""
    override = os.environ.get("STRIDER_ORT_THREADS", "")
    if override.isdigit() and int(override) > 0:
        return int(override)
    cpus = cpu_count if cpu_count is not None else (os.cpu_count() or 4)
    # Leave room for capture, JPEG decode, tilt (optical flow) and the web server.
    return max(1, min(6 if sessions > 1 else 12, cpus // (sessions + 1)))


def cpu_session(path: Path | str, threads: int | None = None):
    """An InferenceSession on the CPU with a capped, non-spinning thread pool."""
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = threads if threads is not None else threads_per_session()
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    # Idle workers sleep instead of busy-waiting, so other models get the cores.
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    return ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])
