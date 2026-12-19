"""pcbnew helpers: build a board from the circuit model."""
from __future__ import annotations
import math
import os
import pcbnew
from model import NC

MM = pcbnew.FromMM
FPDIR = os.environ.get("KICAD10_FOOTPRINT_DIR", "")
LAYER = {"F": pcbnew.F_Cu, "B": pcbnew.B_Cu, "In1": pcbnew.In1_Cu, "In2": pcbnew.In2_Cu, "In3": pcbnew.In3_Cu,
         "In4": pcbnew.In4_Cu}
# Six layers, 0.8 mm (the plug straddles a 0.8 mm board):  F signal | In1 GND | In2 signal | In3 power | In4 GND | B signal.
# (name, kind, thickness mm) top to bottom; the outer prepregs are single 1080 so that the 85 ohm pair
# geometry of the net classes holds on both outer layers.  Nominal figures: the fab's own stack governs,
# and the middle prepreg is whatever brings the finished board to 0.80 mm where the plug straddles it.
STACKUP = [("F.Cu", "cu", 0.035), ("prepreg 1080", "di", 0.076), ("In1.Cu", "cu", 0.0175), ("core", "di", 0.15),
           ("In2.Cu", "cu", 0.0175), ("prepreg 2116", "di", 0.168), ("In3.Cu", "cu", 0.0175), ("core", "di", 0.15),
           ("In4.Cu", "cu", 0.0175), ("prepreg 1080", "di", 0.076), ("B.Cu", "cu", 0.035)]
PLANE_LAYERS = ("In1", "In3", "In4")
# chip sizes whose courtyard is redrawn at pad outline + TIGHT: this board places 0201 parts down to
# 0.1 mm pad-to-pad (lane capacitors on the 0.5 mm connector pitch, bypass parts on the BGA via grids)
TIGHT = 0.04
# 3D models added per reference (none here: the plug's footprint names its own model, drawn by case/shell.py)
MODELS = {}
# ... and per footprint, where the library names a model file that it does not ship (case/shell.py draws plain bodies)
MODELS_FP = {"Texas_DPY0002A_0.6x1mm_P0.65mm": "X1SON_DPY_1.0x0.6.wrl", "TI_DQL_X2SON-8_2.0x1.4mm_P0.5mm": "X2SON_DQL_1.4x2.0.wrl",
             "Texas_VQFN-RNR0011A-11": "VQFN_RNR_2.5x2.0.wrl"}


def V(x, y):
    return pcbnew.VECTOR2I(MM(x), MM(y))


class Board:
    def __init__(self, circuit, prjdir, uuids):
        self.c = circuit
        self.prj = prjdir
        self.b = pcbnew.BOARD()
        self.b.SetCopperLayerCount(6)
        for name in ("In1", "In2", "In3", "In4"):
            self.b.SetLayerType(LAYER[name], pcbnew.LT_POWER if name in PLANE_LAYERS else pcbnew.LT_SIGNAL)
        ds = self.b.GetDesignSettings()
        ds.SetBoardThickness(MM(sum(t for _, _, t in STACKUP) + 2 * 0.02))        # + solder mask
        self.nets = {}
        self.fps = {}
        self.uuids = uuids          # ref -> (sheet symbol uuid, symbol uuid, sheet title, sheet file)
        self._cache = {}
        self.unmapped = []          # numbered copper pads that the model gives no net
        for name in sorted(circuit.nets()):
            ni = pcbnew.NETINFO_ITEM(self.b, name)
            self.b.Add(ni)
            self.nets[name] = ni
        # single-pad nets KiCad invents for explicit no-connect pins ("unconnected-(U3-NC-Pad1)"):
        # take the names from the exported schematic netlist so the parity check agrees
        self.nc_names = {}
        nl = os.path.join(prjdir, "..", "build", "thunderwire.net")
        if os.path.exists(nl):
            from sexpr import parse, find, find_all
            root = parse(open(nl).read())
            for n in find_all(find(root, "nets"), "net"):
                name = str(find(n, "name")[1])
                if name.startswith("unconnected-"):
                    for nd in find_all(n, "node"):
                        self.nc_names[(str(find(nd, "ref")[1]), str(find(nd, "pin")[1]))] = name

    # -- footprints -----------------------------------------------------------
    def _load(self, fpid):
        lib, name = fpid.split(":")
        path = os.path.join(self.prj, "lib", lib + ".pretty") if lib == "thunderwire" else os.path.join(FPDIR, lib + ".pretty")
        fp = pcbnew.FootprintLoad(path, name)
        assert fp is not None, fpid
        return fp

    def place(self, ref, x, y, rot=0, side="F"):
        assert ref not in self.fps, f"{ref} placed twice"
        part = self.c.parts[ref]
        fp = self._load(part.footprint)
        lib, name = part.footprint.split(":")
        fp_name = name
        fp.SetFPID(pcbnew.LIB_ID(lib, name))
        if "_0201_" in name:
            self._slim_0201(fp)
        if "_0201_" in name or "_0402_" in name or "DPY0002A" in name:
            self._tight_courtyard(fp)
            self._silk_to_fab(fp)
        if name.startswith("TestPoint_"):
            self._silk_to_fab(fp)                   # its ring would cross the name under it
        fp.SetReference(ref)
        fp.SetValue(part.value)
        self.b.Add(fp)                      # must have a parent board before Flip()
        fp.SetPosition(V(x, y))
        if side == "B":
            fp.Flip(V(x, y), pcbnew.FLIP_DIRECTION_TOP_BOTTOM)
            fp.SetOrientationDegrees((180 - rot) % 360)
        else:
            fp.SetOrientationDegrees(rot)
        nums = {pad.GetNumber() for pad in fp.Pads()}
        missing = sorted(set(part.pins) - nums)
        assert not missing, f"{ref}: footprint {part.footprint} has no pad for pin(s) {missing}"
        for pad in fp.Pads():
            num = pad.GetNumber()
            if num and num not in part.pins and (ref, num) not in self.nc_names and pad.IsOnCopperLayer():
                self.unmapped.append(f"{ref}.{num}")
            if num in part.pins and part.pins[num] != NC:
                pad.SetNet(self.nets[part.pins[num]])
            elif (ref, num) in self.nc_names:
                name = self.nc_names[(ref, num)]
                if name not in self.nets:
                    ni = pcbnew.NETINFO_ITEM(self.b, name)
                    self.b.Add(ni)
                    self.nets[name] = ni
                pad.SetNet(self.nets[name])
        if part.dnp:
            fp.SetDNP(True)
            for pad in fp.Pads():                   # an option that stays empty gets no solder paste
                ls = pad.GetLayerSet()
                for l in (pcbnew.F_Paste, pcbnew.B_Paste):
                    ls.RemoveLayer(l)
                pad.SetLayerSet(ls)
        u = self.uuids.get(ref)
        if u:
            fp.SetPath(pcbnew.KIID_PATH(f"/{u[0]}/{u[1]}"))
            fp.SetSheetname(u[2])
            fp.SetSheetfile(u[3])
        for k, v in (("Description", part.desc), ("MPN", part.mpn), ("Manufacturer", part.mfr), ("LCSC", part.lcsc),
                     ("Note", part.note)):
            if v:
                fp.SetField(k, v)
                for fld in fp.GetFields():                   # data only: keep it off the silkscreen
                    if fld.GetName() == k:
                        fld.SetVisible(False)
        fp.SetField("Datasheet", "")
        fp.SetValue(part.value + (" DNP" if part.dnp else ""))
        fp.Reference().SetVisible(ref[0] in "JUXY")
        try:
            fp.SetLocalClearance(None)          # library footprints with their own clearance override the net classes
        except TypeError:
            pass
        own = MODELS.get(ref) or MODELS_FP.get(fp_name)
        if own:
            fp.Models().clear()                 # replaces the library's model reference
            m = pcbnew.FP_3DMODEL()
            m.m_Filename = "$" + "{KIPRJMOD}/lib/3d/" + own
            fp.Models().push_back(m)
        self.fps[ref] = fp
        return fp

    @staticmethod
    def _slim_0201(fp):
        """0201 lands 0.35 mm wide instead of the library's 0.40 (the part is 0.30): 0.15 mm between the lands
        of two parts side by side on the 0.5 mm pitch of the lanes, which is the fab's minimum."""
        for p in fp.Pads():
            w, h = pcbnew.ToMM(p.GetSize(pcbnew.F_Cu).x), pcbnew.ToMM(p.GetSize(pcbnew.F_Cu).y)
            p.SetSize(pcbnew.F_Cu, V(w, min(h, 0.35 if p.GetNumber() else 0.32)))     # (no number: paste aperture)

    @staticmethod
    def _silk_to_fab(fp):
        """The two short lines beside a chip part say nothing and end up on the neighbours' lands."""
        for g in fp.GraphicalItems():
            if g.GetLayer() == pcbnew.F_SilkS:
                g.SetLayer(pcbnew.F_Fab)

    @staticmethod
    def _tight_courtyard(fp):
        """Shrink a chip footprint's courtyard to the outline of its pads and body plus TIGHT.
        The existing shapes are moved in place (adding or removing footprint items from Python crashes pcbnew)."""
        xs, ys = [], []
        for p in fp.Pads():
            b = p.GetBoundingBox()
            xs += [b.GetLeft(), b.GetRight()]
            ys += [b.GetTop(), b.GetBottom()]
        crt = []
        for g in fp.GraphicalItems():
            if g.Type() != pcbnew.PCB_SHAPE_T:
                continue
            if g.GetLayer() == pcbnew.F_Fab:
                b = g.GetBoundingBox()
                xs += [b.GetLeft() + g.GetWidth() // 2, b.GetRight() - g.GetWidth() // 2]
                ys += [b.GetTop() + g.GetWidth() // 2, b.GetBottom() - g.GetWidth() // 2]
            elif g.GetLayer() == pcbnew.F_CrtYd:
                crt.append(g)
        x0, y0, x1, y1 = min(xs) - MM(TIGHT), min(ys) - MM(TIGHT), max(xs) + MM(TIGHT), max(ys) + MM(TIGHT)
        P = pcbnew.VECTOR2I
        if len(crt) == 1 and crt[0].GetShape() == pcbnew.SHAPE_T_RECT:
            crt[0].SetStart(P(x0, y0))
            crt[0].SetEnd(P(x1, y1))
        elif len(crt) == 4 and all(g.GetShape() == pcbnew.SHAPE_T_SEGMENT for g in crt):
            for g, (a, b) in zip(crt, ((P(x0, y0), P(x1, y0)), (P(x1, y0), P(x1, y1)), (P(x1, y1), P(x0, y1)), (P(x0, y1), P(x0, y0)))):
                g.SetStart(a)
                g.SetEnd(b)
        else:
            raise AssertionError(f"unexpected courtyard drawing in {fp.GetFPIDAsString()}: {[g.GetShape() for g in crt]}")

    def pad(self, ref, num):
        """Board position (mm) of a pad."""
        for p in self.fps[ref].Pads():
            if p.GetNumber() == num:
                pos = p.GetPosition()
                return pcbnew.ToMM(pos.x), pcbnew.ToMM(pos.y)
        raise KeyError((ref, num))

    def part_by_nets(self, prefix, *nets):
        want = sorted(nets)
        hits = [r for r, p in self.c.parts.items() if r.startswith(prefix) and r[len(prefix):].isdigit()
                and sorted(p.pins.values()) == want]
        assert len(hits) == 1, (prefix, nets, hits)
        return hits[0]

    def pin_on(self, ref, net):
        hits = [n for n, v in self.c.parts[ref].pins.items() if v == net]
        assert len(hits) == 1, (ref, net, hits)
        return hits[0]

    # -- copper ---------------------------------------------------------------
    def track(self, net, pts, width, layer="F", lock=True):
        for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
            if abs(x1 - x2) < 1e-6 and abs(y1 - y2) < 1e-6:
                continue
            t = pcbnew.PCB_TRACK(self.b)
            t.SetStart(V(x1, y1))
            t.SetEnd(V(x2, y2))
            t.SetWidth(MM(width))
            t.SetLayer(LAYER[layer])
            t.SetNet(self.nets[net])
            t.SetLocked(lock)
            self.b.Add(t)

    def via(self, net, x, y, dia=0.45, drill=0.2, lock=True):
        v = pcbnew.PCB_VIA(self.b)
        v.SetPosition(V(x, y))
        v.SetViaType(pcbnew.VIATYPE_THROUGH)
        v.SetLayerPair(pcbnew.F_Cu, pcbnew.B_Cu)
        v.SetWidth(pcbnew.F_Cu, MM(dia))
        v.SetDrill(MM(drill))
        v.SetNet(self.nets[net])
        v.SetLocked(lock)
        self.b.Add(v)
        return v

    def zone(self, net, layer, pts, prio=0, clearance=0.15, minw=0.12, solid=True, name=""):
        z = pcbnew.ZONE(self.b)
        z.SetNet(self.nets[net])
        z.SetLayer(LAYER[layer])
        o = z.Outline()
        o.NewOutline()
        for x, y in pts:
            o.Append(MM(x), MM(y))
        z.SetAssignedPriority(prio)
        z.SetLocalClearance(MM(clearance))
        z.SetMinThickness(MM(minw))
        z.SetPadConnection(pcbnew.ZONE_CONNECTION_FULL if solid else pcbnew.ZONE_CONNECTION_THERMAL)
        z.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_ALWAYS)
        z.SetIsFilled(False)
        if name:
            z.SetZoneName(name)
        self.b.Add(z)
        return z

    def no_vias(self, pts, name=""):
        """Rule area through the whole stack: no vias here (tracks, pads and fills are not affected)."""
        z = pcbnew.ZONE(self.b)
        z.SetIsRuleArea(True)
        z.SetLayerSet(pcbnew.LSET.AllCuMask(self.b.GetCopperLayerCount()))
        z.SetDoNotAllowVias(True)
        for off in (z.SetDoNotAllowTracks, z.SetDoNotAllowPads, z.SetDoNotAllowFootprints, z.SetDoNotAllowZoneFills):
            off(False)
        o = z.Outline()
        o.NewOutline()
        for x, y in pts:
            o.Append(MM(x), MM(y))
        if name:
            z.SetZoneName(name)
        self.b.Add(z)
        return z

    def no_tracks(self, layer, pts, name=""):
        """Rule area on one layer: no tracks here (the router stays out; vias, pads and fills are not affected)."""
        z = pcbnew.ZONE(self.b)
        z.SetIsRuleArea(True)
        z.SetLayer(LAYER[layer])
        z.SetDoNotAllowTracks(True)
        for off in (z.SetDoNotAllowVias, z.SetDoNotAllowPads, z.SetDoNotAllowFootprints, z.SetDoNotAllowZoneFills):
            off(False)
        o = z.Outline()
        o.NewOutline()
        for x, y in pts:
            o.Append(MM(x), MM(y))
        if name:
            z.SetZoneName(name)
        self.b.Add(z)
        return z

    def no_fill(self, layer, pts, name=""):
        """Rule area on one layer: no zone copper here (an opening in a plane)."""
        z = pcbnew.ZONE(self.b)
        z.SetIsRuleArea(True)
        z.SetLayer(LAYER[layer])
        z.SetDoNotAllowZoneFills(True)
        for off in (z.SetDoNotAllowTracks, z.SetDoNotAllowPads, z.SetDoNotAllowFootprints, z.SetDoNotAllowVias):
            off(False)
        o = z.Outline()
        o.NewOutline()
        for x, y in pts:
            o.Append(MM(x), MM(y))
        if name:
            z.SetZoneName(name)
        self.b.Add(z)
        return z

    def fill(self):
        pcbnew.ZONE_FILLER(self.b).Fill(self.b.Zones())

    # -- graphics -------------------------------------------------------------
    def seg(self, x1, y1, x2, y2, layer=pcbnew.Edge_Cuts, w=0.1):
        s = pcbnew.PCB_SHAPE(self.b)
        s.SetShape(pcbnew.SHAPE_T_SEGMENT)
        s.SetStart(V(x1, y1))
        s.SetEnd(V(x2, y2))
        s.SetLayer(layer)
        s.SetWidth(MM(w))
        self.b.Add(s)

    def arc(self, cx, cy, r, a0, a1, layer=pcbnew.Edge_Cuts, w=0.1):
        """Arc from angle a0 to a1 (degrees, screen CCW with y down => use start/mid/end)."""
        p = lambda a: (cx + r * math.cos(math.radians(a)), cy + r * math.sin(math.radians(a)))
        s = pcbnew.PCB_SHAPE(self.b)
        s.SetShape(pcbnew.SHAPE_T_ARC)
        s.SetArcGeometry(V(*p(a0)), V(*p((a0 + a1) / 2)), V(*p(a1)))
        s.SetLayer(layer)
        s.SetWidth(MM(w))
        self.b.Add(s)

    def outline(self, w, h, r):
        self.seg(r, 0, w - r, 0); self.seg(w, r, w, h - r); self.seg(w - r, h, r, h); self.seg(0, h - r, 0, r)
        self.arc(r, r, r, 180, 270); self.arc(w - r, r, r, 270, 360); self.arc(w - r, h - r, r, 0, 90); self.arc(r, h - r, r, 90, 180)

    def text(self, s, x, y, size=1.0, layer=pcbnew.F_SilkS, rot=0, thick=None, mirror=False, width=None):
        t = pcbnew.PCB_TEXT(self.b)
        t.SetText(s)
        t.SetPosition(V(x, y))
        t.SetLayer(layer)
        t.SetTextSize(pcbnew.VECTOR2I(MM(width or size), MM(size)))
        t.SetTextThickness(MM(thick or size * 0.15))
        t.SetTextAngleDegrees(rot)
        if mirror:
            t.SetMirrored(True)
        self.b.Add(t)
        return t

    def hole(self, x, y, d):
        fp = pcbnew.FOOTPRINT(self.b)
        fp.SetReference("")
        fp.Reference().SetVisible(False)
        fp.SetValue(f"hole {d}")
        fp.Value().SetVisible(False)
        fp.SetPosition(V(x, y))
        fp.SetAttributes(pcbnew.FP_EXCLUDE_FROM_BOM | pcbnew.FP_EXCLUDE_FROM_POS_FILES | pcbnew.FP_BOARD_ONLY)
        pad = pcbnew.PAD(fp)
        pad.SetAttribute(pcbnew.PAD_ATTRIB_NPTH)
        pad.SetShape(pcbnew.F_Cu, pcbnew.PAD_SHAPE_CIRCLE)
        pad.SetSize(pcbnew.F_Cu, pcbnew.VECTOR2I(MM(d), MM(d)))
        pad.SetDrillSize(pcbnew.VECTOR2I(MM(d), MM(d)))
        pad.SetLayerSet(pad.UnplatedHoleMask())
        pad.SetPosition(V(x, y))
        fp.Add(pad)
        self.b.Add(fp)

    def save(self, path):
        self.b.GetDesignSettings().SetBoardThickness(MM(0.8))
        pcbnew.SaveBoard(path, self.b)
        # the stack-up descriptor is not reachable through the Python bindings: write it into the file
        txt = open(path).read()
        assert "(stackup" not in txt
        rows = ['(layer "F.SilkS" (type "Top Silk Screen"))', '(layer "F.Paste" (type "Top Solder Paste"))',
                '(layer "F.Mask" (type "Top Solder Mask") (thickness 0.02))']
        n = 0
        for name, kind, thick in STACKUP:
            if kind == "cu":
                rows.append(f'(layer "{name}" (type "copper") (thickness {thick}))')
            else:
                n += 1
                rows.append(f'(layer "dielectric {n}" (type "{"core" if name == "core" else "prepreg"}") (thickness {thick}) '
                            f'(material "FR4 {name}") (epsilon_r {3.9 if "1080" in name else 4.3}) (loss_tangent 0.02))')
        rows += ['(layer "B.Mask" (type "Bottom Solder Mask") (thickness 0.02))', '(layer "B.Paste" (type "Bottom Solder Paste"))',
                 '(layer "B.SilkS" (type "Bottom Silk Screen"))', '(copper_finish "ENIG")', '(dielectric_constraints no)']
        i = txt.index("(setup") + len("(setup")
        txt = txt[:i] + "\n\t\t(stackup\n" + "".join("\t\t\t" + r + "\n" for r in rows) + "\t\t)" + txt[i:]
        open(path, "w").write(txt)
        pcbnew.LoadBoard(path)                 # must still parse
