"""Package a head2 candidate as data/out/head2/BEST in the file set of data/out/head/BEST (graft_head.sh input).

  env/run base python -m emma3d.head2.package <candidate dir> <review dir> <out dir> [--source-run DIR]

Placement on the body (to_body_canonical): uniform scale so the interocular distance (eye centres, mesh-picked) equals the
round-one head's in canonical metres, translation so the mid-eye point lands where the round-one head's mid-eye point was
placed (data/out/head/BEST, its eyes re-picked on its mesh the same way: data/out/head2/candidates/p24_baseline). So the
new head replaces the old one face-for-face; no rotation (both frames: z up, nose -y, her left +x).
cameras.json: per real view, the landmark-PnP camera from emma3d.head2.review (head raw frame), intrinsics in crop pixels
and in original-photo pixels.
"""
import argparse, json, shutil
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
OLD = ROOT / 'data/out/head/BEST/landmarks.json'
OLD_MESHPICK = ROOT / 'data/out/head2/candidates/p24_baseline/landmarks_rawframe.json'


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('cand'); ap.add_argument('review'); ap.add_argument('out')
    ap.add_argument('--source-run', default='')
    a = ap.parse_args(); cand, rev, out = Path(a.cand), Path(a.review), Path(a.out); out.mkdir(parents=True, exist_ok=True)
    L = json.loads((cand / 'landmarks_rawframe.json').read_text())
    old = json.loads(OLD.read_text()); oldm = json.loads(OLD_MESHPICK.read_text())
    s0, t0 = old['to_body_canonical']['scale'], np.array(old['to_body_canonical']['translation_m'])
    P = lambda D, n: np.array(D[n]['xyz'], float)
    io_old = np.linalg.norm(P(oldm, 'eye_left') - P(oldm, 'eye_right')); me_old = (P(oldm, 'eye_left') + P(oldm, 'eye_right')) / 2
    io_new = np.linalg.norm(P(L, 'eye_left') - P(L, 'eye_right')); me_new = (P(L, 'eye_left') + P(L, 'eye_right')) / 2
    s = s0 * io_old / io_new
    t = (s0 * me_old + t0) - s * me_new
    cv = lambda p: [round(float(c), 5) for c in s * np.asarray(p, float) + t]
    names = [n for n in ('eye_right', 'eye_left', 'nose_tip', 'chin', 'ear_tip_right', 'ear_tip_left', 'ear_base_right',
                         'ear_base_left', 'nape', 'throat') if n in L]
    lraw = {n: {k: v for k, v in L[n].items() if k in ('xyz', 'from_mesh_view', 'snapped_to_midline_x', 'rule', 'snap_shift_io')} for n in names}
    for n in ('eye_right', 'eye_left'):
        lraw[n]['radius'] = round(float(0.21 * io_new), 5)          # eyeball radius ~0.21 IO (cat eyeball ~0.7 of the opening span)
    lc = {n: dict(xyz=cv(L[n]['xyz'])) for n in names}
    for n in ('eye_right', 'eye_left'): lc[n]['radius'] = round(float(s * lraw[n]['radius']), 5)
    nk, cp = L['neck'], L['cut_plane']
    out_L = dict(
        frame=old['frame'],
        to_body_canonical=dict(scale=round(float(s), 5), translation_m=[round(float(x), 5) for x in t], rotation='identity',
                               formula='p_canonical_m = scale * p_raw + translation',
                               how='interocular distance and mid-eye point matched to the round-one head as placed in data/out/head/BEST (its eyes re-picked on its mesh the same way); a face-for-face replacement, not a new fit',
                               interocular_raw=round(float(io_new), 5), interocular_m=round(float(s * io_new), 5)),
        landmarks_raw=lraw, landmarks_canonical_m=lc,
        neck_raw=dict(center=nk['center'], axis_toward_body=nk['axis_toward_body'], radius_est=nk['radius_est'], rule=nk.get('rule', '')),
        cut_plane_raw=dict(point=cp['point'], normal_toward_body=cp['normal_toward_body'], offset=cp['offset'], z_min=cp['z_min'],
                           source_run=a.source_run or cp.get('source_run', '')),
        neck_canonical_m=dict(center=cv(nk['center']), axis_toward_body=nk['axis_toward_body'], radius_est=round(float(s * nk['radius_est']), 5)),
        cut_plane_canonical_m=dict(point=cv(cp['point']), normal_toward_body=cp['normal_toward_body']),
        source_run=a.source_run,
        notes=(['mesh: ' + json.dumps({k: v for k, v in json.loads((cand / 'solid.json').read_text()).items() if k in ('faces', 'verts', 'watertight', 'winding_consistent', 'euler', 'voxel_io')}) +
                ': the decoder\'s full-resolution surface made a closed solid by emma3d.head2.solid (flat cap on the neck cut plane, open underside of the jaw/neck closed, eye sockets filled flush). It is the OUTER FUR ENVELOPE: cheeks follow her fur, do not read it as skin',
                'landmarks were picked on the decimated mesh of the same generation and snapped to the closest point of this surface (shift per landmark in landmarks_raw[*].snap_shift_io)'] if (cand / 'solid.json').exists() else []) + [
               'landmarks = pixel picks on flat-shaded mesh renders (emma3d/head2/lm/*.mesh.json) lifted by ray casting onto the mesh (emma3d.head2.meshpick); nose_tip/chin snapped to the mid-eye x; expect ~+-0.01-0.02 raw units',
               'eye centres are on the front surface of the eyeball; eye radius = 0.21 interocular (estimate, not measured)',
               'ear base = lowest point of the ear outer (lateral) edge where it meets the head outline, picked in the front view',
               ('nape / throat / neck / cut plane: ' + L['cut_plane']['rule'] + '. Nape and throat are the top and bottom of the cut ring on the midline; neck.center is the cap centroid. The underside behind the jaw is a synthetic closure, not generator surface'
                if L['cut_plane'].get('rule', '').startswith('emma3d.head2.solid') else
                'nape / throat / neck / cut plane are rule-based (emma3d.head2.neck: 1.3 IO behind the eyes, 28 deg down): the generator grew a lying cat whose head runs into the body, so there is no nape notch to pick'),
               'the mesh is closed (flat cap on the cut plane)' if (cand / 'solid.json').exists() else 'the mesh is open at the cut plane (no cap)'])
    (out / 'landmarks.json').write_text(json.dumps(out_L, indent=1))
    R = json.loads((rev / 'review.json').read_text())
    meta = json.loads((ROOT / 'data/sets/head2/v1/cutouts.json').read_text())['picks']
    picks = json.loads((ROOT / 'emma3d/head2/picks.json').read_text())
    cams = {}
    for v, c in R['views'].items():
        sc = c['crop_scale']; K = np.array(c['K_crop_scaled']); Kc = K.copy(); Kc[:2] /= sc
        Kp = Kc.copy(); Kp[0, 2] += meta[v]['crop_xyxy'][0]; Kp[1, 2] += meta[v]['crop_xyxy'][1]
        E = np.eye(4); E[:3, :3] = c['R_world_to_cam_opencv']; E[:3, 3] = c['t']
        cams[v] = dict(photo=meta[v]['file'], head_view=picks[v]['view'], crop_xyxy=meta[v]['crop_xyxy'], crop_wh=meta[v]['crop_px'],
                       crop_image=f'data/sets/head2/v1/crop/{v}.jpg', azimuth_deg=c['az_deg'], elevation_deg=c['el_deg'],
                       landmark_reproj_px_mean_at_900px=c['reproj_px_mean'], extrinsics_world_to_cam_opencv=E.round(6).tolist(),
                       intrinsics_crop_px=Kc.round(3).tolist(), intrinsics_photo_px=Kp.round(3).tolist())
    (out / 'cameras.json').write_text(json.dumps(dict(
        frame='head raw frame (z up, nose -y, her left +x; landmarks.json landmarks_raw)',
        method='landmark PnP per photo (emma3d.head2.review): hand-placed photo landmarks (emma3d/head2/photo_landmarks.json) vs the mesh landmarks, pinhole with an assumed 67 deg horizontal FOV on the full frame (no EXIF), soft prior keeping the view near the hand label; rear_119 uses ear tips + the prior only (direction is the label, not measured)',
        cameras=cams), indent=1))
    for f in ('head_mesh.glb', 'head_splat.ply', 'shape8.jpg'):
        if (cand / f).exists(): shutil.copy2(cand / f, out / f)
    print(json.dumps(out_L['to_body_canonical']))


if __name__ == '__main__':
    main()
