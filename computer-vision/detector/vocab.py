"""Detector class vocabularies: what each output index means to a walker.

Three vocabularies exist. ``COCO`` is used by the stock YOLO26n / YOLO11n
weights. ``WALK`` is the list of text prompts baked into the exported YOLOE-26n
model for live warnings (street prompts, then a few indoor ones); its order is the
model's class order, so the export script imports this list and the runtime checks
the exported prompt file against it. ``MAP`` is the street prompts plus extra pole
wordings, baked into the larger
YOLOE-26m model meant for the community map (slower, finds far more poles); disabled for now,
mapping reuses the live model's boxes.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class ClassInfo:
    class_name: str
    rank: int
    spoken: str
    mover: bool


@dataclass(frozen=True)
class Vocabulary:
    name: str
    by_index: dict[int, ClassInfo]
    size: int

    def lookup(self, index: int) -> ClassInfo | None:
        return self.by_index.get(index)


_VEHICLE = ClassInfo("vehicle", 3, "Vehicle", True)
_BIKE = ClassInfo("bike", 3, "Bike", True)
_SCOOTER = ClassInfo("scooter", 3, "Scooter", True)
_PERSON = ClassInfo("person", 2, "Person", True)
_DOG = ClassInfo("dog", 2, "Dog", True)
_POLE = ClassInfo("pole", 2, "Pole", False)
_BARRIER = ClassInfo("barrier", 2, "Barrier", False)
_HYDRANT = ClassInfo("hydrant", 2, "Hydrant", False)
_BIN = ClassInfo("bin", 2, "Bin", False)
_BENCH = ClassInfo("bench", 2, "Bench", False)
_BRANCH = ClassInfo("branch", 2, "Branch", False)
_CAR_DOOR = ClassInfo("car_door", 3, "Car door", False)
_BAG = ClassInfo("bag", 1, "Bag", False)
_CHAIR = ClassInfo("chair", 2, "Chair", False)
_TABLE = ClassInfo("table", 2, "Table", False)
_DOOR = ClassInfo("door", 1, "Door", False)
_STAIRS = ClassInfo("stairs", 3, "Stairs", False)

COCO = Vocabulary(
    name="coco",
    by_index={
        0: _PERSON,
        1: _BIKE,
        2: _VEHICLE,
        3: _BIKE,
        5: _VEHICLE,
        7: _VEHICLE,
        10: _HYDRANT,
        13: _BENCH,
        16: _DOG,
        24: _BAG,
        26: _BAG,
        28: _BAG,
    },
    size=80,
)

# Street prompts, shared by the live model (WALK) and the mapping model (MAP).
STREET_PROMPTS: list[tuple[str, ClassInfo]] = [
    ("car", _VEHICLE),
    ("bus", _VEHICLE),
    ("truck", _VEHICLE),
    ("bicycle", _BIKE),
    ("motorcycle", _BIKE),
    ("electric scooter", _SCOOTER),
    ("person", _PERSON),
    ("dog", _DOG),
    ("pole", _POLE),
    ("bollard", _POLE),
    ("sign post", _POLE),
    ("traffic cone", _BARRIER),
    ("construction barrier", _BARRIER),
    ("fire hydrant", _HYDRANT),
    ("trash can", _BIN),
    ("bench", _BENCH),
    ("tree branch", _BRANCH),
    ("open car door", _CAR_DOOR),
]

# Indoor/building prompts for the live model only. Without them a chair or table was
# invisible to the detector and left to depth alone (first indoor test, 2026-12-02). Not in
# MAP: the map never records them, and changing MAP would mean re-exporting YOLOE-26m.
INDOOR_PROMPTS: list[tuple[str, ClassInfo]] = [
    ("chair", _CHAIR),
    ("table", _TABLE),
    ("door", _DOOR),
    ("stairs", _STAIRS),
]

# (prompt, meaning). Order is the exported YOLOE class order.
WALK_PROMPTS: list[tuple[str, ClassInfo]] = [*STREET_PROMPTS, *INDOOR_PROMPTS]

WALK = Vocabulary(
    name="walk",
    by_index={index: info for index, (_prompt, info) in enumerate(WALK_PROMPTS)},
    size=len(WALK_PROMPTS),
)

SPOKEN_BY_CLASS: dict[str, str] = {
    info.class_name: info.spoken
    for info in [*COCO.by_index.values(), *WALK.by_index.values()]
}


# Disabled for now: the map bridge (mapping.py) reuses the live WALK boxes, not the MAP model.
# Extra wordings for the mapping model. On 72 hand-labelled ADVIO street frames, YOLOE-26n
# with WALK found poles in 1 of 12 pole frames; YOLOE-26m with these added found 10 of 12
# (3 false of 53). Every one of them means "pole".
MAP_EXTRA_POLE_PROMPTS: list[str] = [
    "metal bollard",
    "street post",
    "lamp post",
    "sign pole",
    "short post",
    "parking meter",
]

MAP_PROMPTS: list[tuple[str, ClassInfo]] = [
    *STREET_PROMPTS,
    *((prompt, _POLE) for prompt in MAP_EXTRA_POLE_PROMPTS),
]

MAP = Vocabulary(
    name="map",
    by_index={index: info for index, (_prompt, info) in enumerate(MAP_PROMPTS)},
    size=len(MAP_PROMPTS),
)


def walk_prompts() -> list[str]:
    return [prompt for prompt, _info in WALK_PROMPTS]


def map_prompts() -> list[str]:
    return [prompt for prompt, _info in MAP_PROMPTS]


def read_prompts(prompt_file: Path) -> list[str] | None:
    """The prompt list saved next to an exported YOLOE model, or None if unreadable."""
    try:
        data = json.loads(prompt_file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    prompts = data.get("prompts") if isinstance(data, dict) else None
    if not isinstance(prompts, list) or not all(isinstance(p, str) for p in prompts):
        return None
    return prompts


def prompts_match(prompt_file: Path, expected: list[str] | None = None) -> bool:
    """True when an exported model's prompt file lists exactly ``expected``
    (default ``WALK_PROMPTS``)."""
    return read_prompts(prompt_file) == (walk_prompts() if expected is None else expected)


def vocab_from_prompts(name: str, prompts: list[str]) -> Vocabulary:
    """Class meanings for a model exported with these prompts. Known prompts keep their
    meaning; any other wording counts as a pole (the only kind extra wordings were added
    for)."""
    meaning = dict(MAP_PROMPTS)
    infos = [meaning.get(prompt, _POLE) for prompt in prompts]
    return Vocabulary(name, dict(enumerate(infos)), len(prompts))
