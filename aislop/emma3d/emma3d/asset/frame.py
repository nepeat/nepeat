"""The canonical asset frame and its exact relation to the generator / registration frames.

Frames (all right-handed, column vectors, 4x4 homogeneous):
  plyfile  coordinates stored in emma_walk_splat.ply (TRELLIS y-up): plyfile = T_UP @ raw
  glb      coordinates stored in emma_walk_mesh.glb (glTF y-up):      glb = T_GLB @ raw   (Blender's glTF import undoes it)
  raw      the in-memory z-up asset frame of emma3d.refine.splat.load_ply (asset units, about 1 unit = body length)
  model    emma3d.refine.register's recentred frame: model = raw - OFFSET   (OFFSET from register.prepare_asset)
  world    the calibrated tile floor (z up, tile units) of one registered sighting:
           world = pose_mats(pose) @ diag(S, S, S, 1) @ model,  S = tiles per asset unit (registrations.json)
  canon    the rest-mesh frame: Z up, paws on Z = 0, nose toward -Y, body midline on X = 0, metres:
           canon = M_PER_UNIT * (raw - ORIGIN_RAW)   (no rotation: the asset already faces -Y, torso axis 2 deg off)
M_PER_UNIT = S * M_PER_TILE, and M_PER_TILE = 0.457 is a GUESS (nobody has measured a floor tile). Correcting it is one
uniform scale about the canon origin: canon_new = (true_m_per_tile / 0.457) * canon.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
WALK = ROOT / 'data/out/gen/BEST/walk'
REG = ROOT / 'data/out/refine/best_walk/registrations.json'
ASSET = ROOT / 'data/out/asset'

# measured once from the walk asset (rest_mesh.py asserts them again)
OFFSET = np.array([-0.024460490, 0.008093660, -0.258989040])   # register.prepare_asset(load_ply(walk splat)).offset
Z_MIN_RAW = -0.28123477                                          # lowest vertex of emma_walk_mesh.glb (raw z)
ORIGIN_RAW = np.array([OFFSET[0], OFFSET[1], Z_MIN_RAW])        # canon origin, in raw coordinates
S_TILES_PER_UNIT = 1.0432251691818237                           # registrations.json scale_tiles_per_unit
M_PER_TILE_GUESS = 0.457                                         # GUESS
M_PER_UNIT = S_TILES_PER_UNIT * M_PER_TILE_GUESS

T_UP = np.array([[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1.]])   # raw -> plyfile (splat.py T_UP)
T_GLB = np.array([[1, 0, 0, 0], [0, 0, 1, 0], [0, -1, 0, 0], [0, 0, 0, 1.]])  # raw -> glb (standard glTF y-up)


def translate(t):
    M = np.eye(4); M[:3, 3] = t
    return M


def scale(s):
    return np.diag([s, s, s, 1.0])


CANON_FROM_RAW = scale(M_PER_UNIT) @ translate(-ORIGIN_RAW)
RAW_FROM_CANON = np.linalg.inv(CANON_FROM_RAW)
MODEL_FROM_RAW = translate(-OFFSET)
CANON_FROM_MODEL = CANON_FROM_RAW @ np.linalg.inv(MODEL_FROM_RAW)
MODEL_FROM_CANON = np.linalg.inv(CANON_FROM_MODEL)
CANON_FROM_PLYFILE = CANON_FROM_RAW @ T_UP.T
CANON_FROM_GLB = CANON_FROM_RAW @ T_GLB.T


def pose_mat(p):
    """register.pose_mats for one pose (x, y, dz, yaw, pitch, roll) -> world_from_model (4x4), numpy."""
    x, y, dz, yaw, pitch, roll = map(float, p)
    c, s = np.cos, np.sin
    Rz = np.array([[c(yaw), -s(yaw), 0], [s(yaw), c(yaw), 0], [0, 0, 1]])
    Rx = np.array([[1, 0, 0], [0, c(pitch), -s(pitch)], [0, s(pitch), c(pitch)]])
    Ry = np.array([[c(roll), 0, s(roll)], [0, 1, 0], [-s(roll), 0, c(roll)]])
    M = np.eye(4); M[:3, :3] = Rz @ Rx @ Ry; M[:3, 3] = [x, y, dz]
    return M


def world_from_canon(pose, s=S_TILES_PER_UNIT):
    """Registered sighting: canon (metres) -> world (tile floor, tile units)."""
    return pose_mat(pose) @ scale(s) @ MODEL_FROM_CANON


def apply(M, P):
    P = np.asarray(P, float)
    return P @ M[:3, :3].T + M[:3, 3]


def registrations(path=REG):
    """{frame id: registration dict} for the accepted frames, plus the header."""
    d = json.loads(Path(path).read_text())
    return d, {f['id']: f for f in d['frames'] if not f.get('reject')}


def frame_json():
    """The content of data/out/asset/asset_frame.json (without the self-check, which check_frame.py adds)."""
    L = lambda M: np.asarray(M).round(12).tolist()
    return {
        'asset_to_canonical': L(CANON_FROM_RAW),
        'canonical_to_asset': L(RAW_FROM_CANON),
        'asset_frame': 'raw = emma3d.refine.splat.load_ply in-memory z-up frame (asset units); also what Blender\'s glTF '
                       'import of emma_walk_mesh.glb gives, and what emma3d.rig.fit_asset.load_asset_mesh returns',
        'scale_m_per_asset_unit': M_PER_UNIT,
        'tile_m_guess': M_PER_TILE_GUESS,
        'files': {
            'emma_rest.glb': 'canonical frame, metres; standard glTF (Y-up on disk: file = (x, z, -y) of canonical). '
                             'Blender import gives canonical directly',
            'emma_rest_asset.glb': 'the same mesh (same vertex order, UVs, texture) in the ASSET frame (standard glTF Y-up '
                                   'on disk), for tools that load meshes in the asset frame and then apply asset_to_canonical',
            'emma_rest.obj': 'canonical frame, metres, Z-up as stored (no axis change on disk)',
            'emma_rest.blend': 'object emma_rest in canonical (identity object transform); hidden collection reference '
                               'holds the source mesh (emma_src) moved to canonical',
            'albedo_generated_4k.png': 'sRGB base colour baked from the generator texture onto UVMap of emma_rest',
        },
        'parts': {'attribute': "face attribute 'part' (INT) on emma_rest; l/r = the cat's own left/right, her left is +X",
                  'ids': {'0': 'body', '1': 'head', '2': 'tail', '3': 'leg_fl', '4': 'leg_fr', '5': 'leg_hl', '6': 'leg_hr'},
                  'uv': 'one UV island per part, UVMap, 4096 px layout, head at 1.35x texel density'},
        'canon': 'Z up, paws on Z=0, nose toward -Y, body midline X=0 (registration footprint centre), metres. '
                 'Column vectors: p_canon = M @ [x, y, z, 1].',
        'metric_scale': {'m_per_tile': M_PER_TILE_GUESS, 'm_per_tile_is': 'GUESS (no tile has been measured)',
                         'tiles_per_asset_unit': S_TILES_PER_UNIT, 'm_per_asset_unit': M_PER_UNIT,
                         'to_correct': 'multiply every canon coordinate by (true_m_per_tile / 0.457); nothing else changes'},
        'origin_in_raw': L(ORIGIN_RAW),
        'register_offset_raw': L(OFFSET),
        'frames': {
            'raw': 'emma3d.refine.splat.load_ply in-memory z-up frame (asset units) = Blender glTF import of emma_walk_mesh.glb',
            'plyfile': 'coordinates stored in emma_walk_splat.ply: plyfile = T_UP @ raw',
            'glb': 'coordinates stored in emma_walk_mesh.glb (glTF y-up): glb = T_GLB @ raw',
            'model': 'emma3d.refine.register model frame: model = raw - register_offset_raw',
            'world': 'tile floor of one sighting: world = pose_mats(pose) @ diag(s,s,s,1) @ model, s = tiles_per_asset_unit',
        },
        'canon_from_raw': L(CANON_FROM_RAW), 'raw_from_canon': L(RAW_FROM_CANON),
        'canon_from_model': L(CANON_FROM_MODEL), 'model_from_canon': L(MODEL_FROM_CANON),
        'canon_from_plyfile': L(CANON_FROM_PLYFILE), 'plyfile_from_canon': L(np.linalg.inv(CANON_FROM_PLYFILE)),
        'canon_from_glb': L(CANON_FROM_GLB), 'glb_from_canon': L(np.linalg.inv(CANON_FROM_GLB)),
        'world_from_canon': 'pose_mats(pose) @ diag(s,s,s,1) @ model_from_canon  (emma3d.asset.frame.world_from_canon); '
                            'camera of a sighting in canon: Vw @ world_from_canon (Vw, K from emma3d.refine.frames.load_crop)',
        'splat_points_to_canon': 'means: apply canon_from_raw; log_scales += log(m_per_asset_unit); rotations unchanged',
    }
