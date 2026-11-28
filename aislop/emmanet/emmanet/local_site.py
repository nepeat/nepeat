"""Facts about one home's cameras, kept out of the repository.

Everything that names or identifies a camera lives in data/site.json (gitignored),
never in code: which camera watches Emma, which other indoor cameras only ever
show her, where each camera is, and the hand-made label corrections whose paths
contain camera folder names. Standard library only.

data/site.json:
  {"emma_camera": {"name": str, "mac": "AABBCCDDEEFF", "slug": "folder-name"},
   "indoor_cameras": [name, ...],        # other indoor cameras
   "approved_indoor": [name, ...],       # of those: checked to show only Emma
   "camera_location": {MAC: "indoor" | "outdoor"},
   "thin_fps": {name: fps},              # cameras to pre-thin before curation
   "plate_camera": name,                 # indoor camera used for clean-plate checks
   "timezone": "Area/City",
   "label_fixes": {path: [action, box | null, note]},
   "promote_reject": [path, ...],
   "fixture_clip_event": event id}
"""
import json
import os
from pathlib import Path

_DATA = Path(os.environ.get("EMMANET_DATA", Path(__file__).resolve().parent.parent / "data")).resolve()
PATH = _DATA / "site.json"


def load() -> dict:
    try:
        return json.loads(PATH.read_text())
    except FileNotFoundError:
        return {}


SITE = load()
EMMA_CAMERA: str = (SITE.get("emma_camera") or {}).get("name", "")
EMMA_MAC: str = (SITE.get("emma_camera") or {}).get("mac", "").replace(":", "").upper()
EMMA_SLUG: str = (SITE.get("emma_camera") or {}).get("slug", "")
INDOOR_CAMERAS: tuple[str, ...] = tuple(SITE.get("indoor_cameras", ()))
APPROVED_INDOOR: set[str] = set(SITE.get("approved_indoor", ()))
CAMERA_LOCATION: dict[str, str] = dict(SITE.get("camera_location", {}))
THIN_FPS: dict[str, float] = dict(SITE.get("thin_fps", {}))
PLATE_CAMERA: str = SITE.get("plate_camera", "")
TIMEZONE: str = SITE.get("timezone", "UTC")
LABEL_FIXES: dict[str, tuple] = {k: tuple(v) for k, v in SITE.get("label_fixes", {}).items()}
PROMOTE_REJECT: set[str] = set(SITE.get("promote_reject", ()))
FIXTURE_CLIP_EVENT: str = SITE.get("fixture_clip_event", "")


def require(what: str, value):
    """The value, or an error that says which key of data/site.json is missing."""
    if not value:
        raise SystemExit(f"{PATH}: '{what}' is not set (see emmanet/local_site.py)")
    return value
