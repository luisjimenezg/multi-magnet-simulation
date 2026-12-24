"""
Physics-correctness tests for server.build_sources.

Now that Magpylib is the runtime field engine, there is no independent reference
to compare against — so we test that build_sources correctly *wraps* Magpylib by
checking analytic properties that hold regardless of which library computes the field:

  1  Axial cylinder      on-axis field is along +Z (no transverse component)
  2  Diametric cylinder  on-axis (Z-axis) field is transverse, not axial
  3  Axial cuboid        on-axis field is along +Z
  4  Axial ring          on-axis field is along +Z
  5  Radial ring p=1     polePairs=1 is equivalent to a full diametric CylinderSegment
  6  Sphere diametric    Z-axis field is transverse (no Bz)
  7  Sphere falloff      far-field scales as 1/r³ (sphere = exact dipole outside)
  8  poleSplit count     2*polePairs sources without split, 4*polePairs with split
  9  poleSplit offsets   top/bottom half-sources positioned at +/-h/4 along local Z
  10 poleSplit far-field far-field is suppressed vs non-split (quadrupole, not dipole)
  11 /api/field       per-step frames == single requests; bad geometry -> 400
  12 shared points     sensors at one position get the same values as computed one by one

No HTTP server required.
Usage:
    python test_backend.py      (or: python -m pytest test_backend.py)
"""

import math
import os
import sys

import magpylib as magpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from server import build_sources, compute_field

# ── helpers ───────────────────────────────────────────────────────────────────

_IDENTITY = {"position": [[0.0, 0.0, 0.0]], "orientation": [[0.0, 0.0, 0.0, 1.0]]}

def _mag(shape, pol, dims, **kw):
    d = {"Br": 1000.0, "shape": shape, "polarization": pol,
         "polAngle": 0.0, "polePairs": 1, "poleSplit": False,
         "dims": dims}
    d.update(_IDENTITY)
    d.update(kw)
    return d

def _B(sources, point):
    """B [mT] at a single point from a list of Magpylib sources."""
    obs = np.array([point], dtype=float)          # (1, 3)
    return np.reshape(magpy.Collection(*sources).getB(obs), 3)

def _make_seg(polarization, ri, ro, h, phi1=0, phi2=360):
    """CylinderSegment, v5 or v4 API."""
    try:
        return magpy.magnet.CylinderSegment(polarization=polarization,
                                            dimension=(ri, ro, h, phi1, phi2))
    except TypeError:
        return magpy.magnet.CylinderSegment(magnetization=polarization,
                                            dimension=(ri, ro, h, phi1, phi2))

# ── test runner ───────────────────────────────────────────────────────────────

_results = []

def _check(name, cond, detail=""):
    _results.append((name, cond))
    status = "PASS" if cond else "FAIL"
    suffix = f"  ({detail})" if detail else ""
    print(f"  [{status}] {name}{suffix}")

# ── tests ─────────────────────────────────────────────────────────────────────

print(f"Magpylib {getattr(magpy, '__version__', '?')}\n")

# 1. Cylinder — axial ──────────────────────────────────────────────────────────
print("1. Cylinder — axial")
cyl = _mag("cylinder", "axial", {"diameter": 8.0, "height": 3.0})
b = _B(build_sources(cyl), [0, 0, 10])
_check("on-axis field has no transverse component",
       abs(b[0]) < 1e-4 and abs(b[1]) < 1e-4,
       f"Bx={b[0]:.4f}  By={b[1]:.4f} mT")
_check("on-axis Bz > 0 (north pole faces +Z)",
       b[2] > 0.5,
       f"Bz={b[2]:.3f} mT")

# 2. Cylinder — diametric ──────────────────────────────────────────────────────
print("\n2. Cylinder — diametric  (polAngle=0 -> polarization in +X)")
cyl_d = _mag("cylinder", "diametric", {"diameter": 8.0, "height": 3.0}, polAngle=0.0)
b = _B(build_sources(cyl_d), [0, 0, 10])
_check("on-axis (Z) field has no Bz component",
       abs(b[2]) < 1e-4,
       f"Bz={b[2]:.4f} mT")
_check("on-axis field has a transverse component",
       math.hypot(b[0], b[1]) > 0.1,
       f"|Bxy|={math.hypot(b[0], b[1]):.3f} mT")

# 3. Cuboid — axial ────────────────────────────────────────────────────────────
print("\n3. Cuboid — axial")
cub = _mag("cuboid", "axial", {"sx": 8.0, "sy": 8.0, "sz": 3.0})
b = _B(build_sources(cub), [0, 0, 10])
_check("on-axis field has no transverse component",
       abs(b[0]) < 1e-4 and abs(b[1]) < 1e-4,
       f"Bx={b[0]:.4f}  By={b[1]:.4f} mT")
_check("on-axis Bz > 0",
       b[2] > 0.5,
       f"Bz={b[2]:.3f} mT")

# 4. Ring — axial ──────────────────────────────────────────────────────────────
print("\n4. Ring — axial")
ring_ax = _mag("ring", "axial",
               {"innerDiameter": 3.0, "outerDiameter": 8.0, "height": 3.0})
b = _B(build_sources(ring_ax), [0, 0, 10])
_check("on-axis field has no transverse component",
       abs(b[0]) < 1e-4 and abs(b[1]) < 1e-4,
       f"Bx={b[0]:.4f}  By={b[1]:.4f} mT")
_check("on-axis Bz > 0",
       b[2] > 0.1,
       f"Bz={b[2]:.3f} mT")

# 5. Ring radial polePairs=1 == full diametric CylinderSegment ──────────────────
#
# With polePairs=1 and polAngle=0 the two sector midpoints are at 90° and 270°,
# with alternating sign.  Their polarizations work out to:
#   sector 0 (0-180°):   +1 * Br * (cos 90°, sin 90°, 0) = (0,  Br, 0)
#   sector 1 (180-360°): -1 * Br * (cos270°, sin270°, 0) = (0,  Br, 0)
# Both sectors share the same polarization, so the two half-rings are equivalent
# to a full ring (0–360°) with uniform polarization (0, Br, 0).
print("\n5. Ring — radial polePairs=1 == full diametric CylinderSegment")
RI, RO, H = 1.5, 4.0, 3.0
ring_r1 = _mag("ring", "radial",
               {"innerDiameter": RI * 2, "outerDiameter": RO * 2, "height": H},
               polePairs=1, polAngle=0.0)
ref_seg = _make_seg((0.0, 1000.0, 0.0), RI, RO, H)
for pt in [(5, 0, 0), (0, 5, 0), (3, 3, 4), (-4, 2, 3)]:
    b_ring = _B(build_sources(ring_r1), pt)
    b_ref  = ref_seg.getB(np.array(pt))
    err    = np.linalg.norm(b_ring - b_ref)
    _check(f"field matches full diametric ring at {pt}",
           err < 1e-4,
           f"|dB|={err:.2e} mT")

# 6. Sphere — diametric ────────────────────────────────────────────────────────
print("\n6. Sphere — diametric  (polAngle=0 -> polarization in +X)")
sph = _mag("sphere", "diametric", {"diameter": 6.0}, polAngle=0.0)
b = _B(build_sources(sph), [0, 0, 10])
_check("on-axis (Z) field has no Bz component",
       abs(b[2]) < 1e-4,
       f"Bz={b[2]:.4f} mT")
_check("on-axis field has a transverse component",
       math.hypot(b[0], b[1]) > 0.1,
       f"|Bxy|={math.hypot(b[0], b[1]):.3f} mT")

# 7. Sphere — exact dipole falloff ────────────────────────────────────────────
# A uniformly magnetized sphere produces exactly a dipole field outside, so
# B(r) ∝ 1/r³ and B(50)/B(100) must equal exactly 8.
print("\n7. Sphere — 1/r³ dipole falloff")
b50  = np.linalg.norm(_B(build_sources(sph), [0, 0,  50]))
b100 = np.linalg.norm(_B(build_sources(sph), [0, 0, 100]))
ratio = b50 / b100
_check("B(50)/B(100) ~ 8  (exact dipole: 1/r³)",
       7.99 < ratio < 8.01,
       f"ratio={ratio:.4f}")

# 8. poleSplit — source count ──────────────────────────────────────────────────
print("\n8. Ring radial poleSplit — source count")
rdims = {"innerDiameter": 3.0, "outerDiameter": 8.0, "height": 6.0}
no_split = _mag("ring", "radial", rdims, polePairs=2, poleSplit=False)
with_split = _mag("ring", "radial", rdims, polePairs=2, poleSplit=True)
n_no = len(build_sources(no_split))
n_sp = len(build_sources(with_split))
_check("poleSplit=False: 2*polePairs = 4 sources",  n_no == 4, f"got {n_no}")
_check("poleSplit=True:  4*polePairs = 8 sources",  n_sp == 8, f"got {n_sp}")

# 9. poleSplit — half-source Z-offsets ────────────────────────────────────────
# Sources come in interleaved pairs: [top_0, bot_0, top_1, bot_1, …]
# Each top source should be at z = +h/4; each bottom at z = -h/4.
print("\n9. Ring radial poleSplit — Z-offsets at +/-h/4")
srcs = build_sources(with_split)
h = 6.0
for k in range(4):
    # position may be (3,) or (n,3) depending on Magpylib version; use ravel to unify
    z_top = np.array(srcs[2 * k    ].position).ravel()[2]
    z_bot = np.array(srcs[2 * k + 1].position).ravel()[2]
    _check(f"sector {k} top at +h/4 = +{h/4:.2f} mm",
           abs(z_top - h / 4) < 1e-6, f"z={z_top:.6f}")
    _check(f"sector {k} bot at -h/4 = -{h/4:.2f} mm",
           abs(z_bot + h / 4) < 1e-6, f"z={z_bot:.6f}")

# 10. poleSplit -- far-field falls off faster than non-split
# polePairs=1, poleSplit=True: top half (pol=+Y) and bottom half (pol=-Y) are
# equal+opposite transverse dipoles separated by h/2.  Net dipole moment = 0,
# so the far field is quadrupole (1/r^4) instead of dipole (1/r^3).
# Measured via falloff ratio B(50)/B(100): dipole~8, quadrupole~16.
print("\n10. Ring radial poleSplit -- faster far-field falloff (quadrupole vs dipole)")
r1       = _mag("ring", "radial", rdims, polePairs=1, poleSplit=False)
r1_split = _mag("ring", "radial", rdims, polePairs=1, poleSplit=True)
b_no50   = np.linalg.norm(_B(build_sources(r1),       [0, 0,  50]))
b_no100  = np.linalg.norm(_B(build_sources(r1),       [0, 0, 100]))
b_sp50   = np.linalg.norm(_B(build_sources(r1_split), [0, 0,  50]))
b_sp100  = np.linalg.norm(_B(build_sources(r1_split), [0, 0, 100]))
ratio_no = b_no50 / b_no100
ratio_sp = b_sp50 / b_sp100
_check("non-split B(50)/B(100) ~ 8  (dipole 1/r^3)",
       7.0 < ratio_no < 9.0,
       f"ratio={ratio_no:.2f}")
_check("poleSplit B(50)/B(100) > 12  (faster than dipole, quadrupole ~16)",
       ratio_sp > 12,
       f"ratio={ratio_sp:.2f}")

# ── 11. /api/field request forms ─────────────────────────────────────────────
# A parameter sweep sends one independent frame per step. Frames must give exactly the same
# numbers as the equivalent single-geometry requests, concatenated along the step axis, and
# invalid geometry must come back as a 400 with a message (not an HTML 500).
print("\n11. /api/field -- per-step frames and input errors")
from server import app as _app
_client = _app.test_client()
_sens = [{"position": [0, 0, 5], "axis": [0, 0, 1]}, {"position": [2, 0, 5], "axis": [1, 0, 0]}]
def _req(diam):
    return {"nSteps": 1, "sensors": _sens,
            "magnets": [dict(_mag("cylinder", "axial", {"diameter": diam, "height": 3}), **_IDENTITY)]}
_single = [_client.post("/api/field", json=_req(d)).get_json()["results"] for d in (4, 6, 8)]
_framed = _client.post("/api/field", json={"frames": [_req(d) for d in (4, 6, 8)]}).get_json()["results"]
_expect = [[_single[k][si][0] for k in range(3)] for si in range(2)]
_check("frames == concatenated single requests", np.allclose(_framed, _expect),
       f"framed={_framed}")
_check("frames: larger magnet gives larger on-axis field", _framed[0][0] < _framed[0][1] < _framed[0][2])
_bad = _client.post("/api/field", json={"frames": [_req(4), _req(0)]})
_check("invalid frame -> 400 naming the step", _bad.status_code == 400
       and _bad.get_json()["error"].startswith("step 1:"), f"{_bad.status_code} {_bad.get_json()}")

# ── 12. sensors sharing a position ───────────────────────────────────────────
# Each distinct point is computed once; every sensor must still get its own axis' value.
print("\n12. Sensors at the same position -- same values as computed one by one")
_mags = [dict(_mag("cylinder", "axial", {"diameter": 5, "height": 3}), **_IDENTITY)]
_multi = [{"position": p, "axis": a} for p, a in [
    ([4, 1, 6], [1, 0, 0]), ([-3, 2, 5], [0, 0, 1]), ([4, 1, 6], [0, 1, 0]),
    ([4.0, 1, 6], [0, 0, 1]), ([4, 1, 6], [0, 0, 0]), ([-3, 2, 5], [1, 1, 0])]]
_together = compute_field({"nSteps": 1, "magnets": _mags, "sensors": _multi})
_alone = [compute_field({"nSteps": 1, "magnets": _mags, "sensors": [s]})[0] for s in _multi]
_check("shared positions, mixed order and axes", np.allclose(_together, _alone, rtol=1e-12, atol=1e-12)
       and abs(_together[0][0]) > 1e-3 and _together[4][0] == 0.0)

# ── summary ───────────────────────────────────────────────────────────────────
n_pass = sum(1 for _, ok in _results if ok)
n_fail = sum(1 for _, ok in _results if not ok)
print(f"\n{n_pass} passed, {n_fail} failed")
verdict = "PASS" if n_fail == 0 else "FAIL"
print(f"=> {verdict}")


def test_backend():
    """The checks above run on import; this reports them to pytest."""
    assert not [name for name, ok in _results if not ok]


if __name__ == "__main__":
    sys.exit(0 if n_fail == 0 else 1)
