"""
Field-computation backend for multi-magnet-simulation.

Serves the static app (index.html + configs) and exposes POST /api/field, which
computes the magnetic field of an array of posed magnets at a set of sensors
using Magpylib's analytic solutions. This replaces the in-browser bCylinder
integrator and adds cuboid and ring (incl. radial multipole) geometries.

The browser owns geometry and pose interpolation (Three.js); it sends each
magnet's per-step world position + orientation (quaternion) and the fixed
sensor positions/axes. The server builds Magpylib sources, runs one vectorized
field evaluation over the whole sweep path, and returns the field projected
onto each sensor axis: results[sensor][step] in mT.

Units: all lengths in mm, fields in mT. Magpylib's field is linear in
polarization and scale-invariant in length, so polarization in mT + geometry in
mm yields B directly in mT (matches the app and compare_magpylib.py).

Run:
    pip install -r requirements.txt
    python server.py
    # open http://localhost:8000/index.html
"""

import math
from pathlib import Path

import numpy as np
from flask import Flask, jsonify, request, send_from_directory
from scipy.spatial.transform import Rotation

import magpylib as magpy

ROOT = Path(__file__).parent
PORT = 8000

app = Flask(__name__, static_folder=None)


def _make_source(cls, polarization, **kwargs):
    """Construct a Magpylib magnet, supporting v5 (`polarization`) and v4 (`magnetization`)."""
    try:
        return cls(polarization=polarization, **kwargs)
    except TypeError:
        return cls(magnetization=polarization, **kwargs)


def build_sources(mag):
    """Return a list of Magpylib sources for one magnet (>1 for radial multipole rings).

    All sources share the magnet's per-step world pose path. Polarization is
    expressed in the magnet local frame (local +Z = magnet axis, matching the
    browser's magnetLocalToFixture); Magpylib then applies the world pose.
    """
    Br = float(mag["Br"])
    shape = mag.get("shape", "cylinder")
    pol_mode = mag.get("polarization", "axial")
    pol_angle = math.radians(float(mag.get("polAngle", 0.0)))
    dims = mag.get("dims", {})

    def axial():
        return (0.0, 0.0, Br)

    def diametric():
        return (Br * math.cos(pol_angle), Br * math.sin(pol_angle), 0.0)

    srcs = []
    if shape == "cylinder":
        d = float(dims["diameter"])
        h = float(dims["height"])
        pol = axial() if pol_mode == "axial" else diametric()
        srcs.append(_make_source(magpy.magnet.Cylinder, pol, dimension=(d, h)))

    elif shape == "cuboid":
        sx, sy, sz = float(dims["sx"]), float(dims["sy"]), float(dims["sz"])
        pol = axial() if pol_mode == "axial" else diametric()
        srcs.append(_make_source(magpy.magnet.Cuboid, pol, dimension=(sx, sy, sz)))

    elif shape == "ring":
        ri = float(dims["innerDiameter"]) / 2.0
        ro = float(dims["outerDiameter"]) / 2.0
        h = float(dims["height"])
        ri = max(ri, 1e-3)  # CylinderSegment requires a positive inner radius
        if pol_mode == "axial":
            srcs.append(
                _make_source(magpy.magnet.CylinderSegment, axial(), dimension=(ri, ro, h, 0, 360))
            )
        else:
            # Radial multipole: 2*polePairs equal sectors, each uniformly magnetized in its
            # local radial direction with alternating sign. polePairs=1 sums to a uniform
            # transverse vector => a 2-pole diametric ring; polePairs=2 => one pole per quadrant.
            # polAngle is applied as a rigid Z-spin on the orientation (see end block), so the
            # sector polarizations are built in the unspun frame.
            p = max(1, int(mag.get("polePairs", 1)))
            nseg = 2 * p
            for k in range(nseg):
                phi1 = k * 360.0 / nseg
                phi2 = (k + 1) * 360.0 / nseg
                theta = math.radians((phi1 + phi2) / 2.0)
                sign = 1.0 if k % 2 == 0 else -1.0
                pol = (sign * Br * math.cos(theta), sign * Br * math.sin(theta), 0.0)
                srcs.append(
                    _make_source(magpy.magnet.CylinderSegment, pol, dimension=(ri, ro, h, phi1, phi2))
                )
    else:
        raise ValueError(f"unknown shape: {shape!r}")

    pos = np.asarray(mag["position"], dtype=float)        # (n, 3) world, per step
    quat = np.asarray(mag["orientation"], dtype=float)    # (n, 4) xyzw, per step
    rot = Rotation.from_quat(quat)

    # For radial rings, polAngle spins the entire multipole pattern about the magnet axis.
    # Build the spin in the local frame; compose with the world rotation so the sectors
    # rotate as a rigid body — matching the display's qnp.multiply(qz) approach.
    if shape == "ring" and pol_mode != "axial" and mag.get("polAngle", 0.0) != 0.0:
        spin = Rotation.from_euler("z", float(mag.get("polAngle", 0.0)), degrees=True)
        rot = rot * spin

    for s in srcs:
        s.position = pos
        s.orientation = rot
    return srcs


@app.post("/api/field")
def field():
    data = request.get_json(force=True)
    magnets = data.get("magnets", [])
    sensors = data.get("sensors", [])
    n = int(data.get("nSteps") or (len(magnets[0]["position"]) if magnets else 1))

    if not magnets or not sensors:
        return jsonify({"results": [[0.0] * n for _ in sensors]})

    all_srcs = []
    for m in magnets:
        all_srcs.extend(build_sources(m))

    coll = magpy.Collection(*all_srcs)
    obs = np.asarray([s["position"] for s in sensors], dtype=float)  # (K, 3)

    # One source group + path length n + K observers -> field shape (n, K, 3).
    B = np.reshape(coll.getB(obs), (n, len(sensors), 3))

    results = []
    for si, s in enumerate(sensors):
        ax = np.asarray(s["axis"], dtype=float)
        norm = np.linalg.norm(ax)
        if norm < 1e-10:
            results.append([0.0] * n)
            continue
        proj = B[:, si, :] @ (ax / norm)  # (n,)
        results.append(proj.tolist())

    return jsonify({"results": results})


@app.get("/api/health")
def health():
    return jsonify({"ok": True, "magpylib": getattr(magpy, "__version__", "?")})


@app.get("/")
def index():
    return send_from_directory(ROOT, "index.html")


@app.get("/<path:filename>")
def static_files(filename):
    return send_from_directory(ROOT, filename)


if __name__ == "__main__":
    print(f"Magpylib {getattr(magpy, '__version__', '?')} — serving on http://localhost:{PORT}")
    app.run(host="127.0.0.1", port=PORT, debug=False)
