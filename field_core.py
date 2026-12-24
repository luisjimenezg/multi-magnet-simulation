"""
Magnetic-field physics shared by both calculation engines.

- Local:   server.py (Flask) imports this module and serves POST /api/field.
- Web:     field_worker.js loads this same file into Pyodide (Python compiled to WebAssembly)
           inside the browser, so the published web version needs no server and no design
           data ever leaves the user's computer.

Only numpy, scipy and magpylib are imported here - keep it that way: anything else would
also have to be loaded in the browser.

The browser owns geometry and pose interpolation (Three.js); it sends each magnet's per-step
world position + orientation (quaternion) and the fixed sensor positions/axes. This module
builds Magpylib sources, runs one vectorized field evaluation over the whole sweep path, and
returns the field projected onto each sensor axis: results[sensor][step] in mT.

Units: all lengths in mm, fields in mT. Magpylib's field is linear in polarization and
scale-invariant in length, so polarization in mT + geometry in mm yields B directly in mT.
"""

import math

import numpy as np
from scipy.spatial.transform import Rotation

import magpylib as magpy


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

    pieces is a list of (Magpylib source, local_offset) where local_offset is a
    3-vector in the magnet local frame (non-zero only for axially-split ring halves).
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

    ZERO = np.zeros(3)
    pieces = []  # list of (Magpylib source, local_offset np.ndarray)

    if shape == "cylinder":
        d = float(dims["diameter"])
        h = float(dims["height"])
        pol = axial() if pol_mode == "axial" else diametric()
        pieces.append((_make_source(magpy.magnet.Cylinder, pol, dimension=(d, h)), ZERO))

    elif shape == "cuboid":
        sx, sy, sz = float(dims["sx"]), float(dims["sy"]), float(dims["sz"])
        # A cuboid has no symmetry axis, so axial/diametric is meaningless for it: the client
        # sends an explicit magnetization direction in the magnet local frame. Older payloads
        # without magDir still fall back to the polarization mode.
        mag_dir = mag.get("magDir")
        if mag_dir is not None:
            v = np.asarray(mag_dir, dtype=float)
            n = np.linalg.norm(v)
            v = np.array([0.0, 0.0, 1.0]) if n < 1e-12 else v / n
            pol = tuple(Br * v)
        else:
            pol = axial() if pol_mode == "axial" else diametric()
        pieces.append((_make_source(magpy.magnet.Cuboid, pol, dimension=(sx, sy, sz)), ZERO))

    elif shape == "sphere":
        d = float(dims["diameter"])
        # Sphere is always diametric; polAngle sets the transverse direction.
        pieces.append((_make_source(magpy.magnet.Sphere, diametric(), diameter=d), ZERO))

    elif shape == "ring":
        ri = float(dims["innerDiameter"]) / 2.0
        ro = float(dims["outerDiameter"]) / 2.0
        h = float(dims["height"])
        ri = max(ri, 1e-3)  # CylinderSegment requires a positive inner radius
        if pol_mode == "axial":
            pieces.append(
                (_make_source(magpy.magnet.CylinderSegment, axial(), dimension=(ri, ro, h, 0, 360)), ZERO)
            )
        else:
            # Radial multipole: 2*polePairs equal sectors, each uniformly magnetized in its
            # local radial direction with alternating sign. polePairs=1 => 2-pole diametric ring.
            # polAngle is applied as a rigid Z-spin on the orientation (end block), so sector
            # polarizations are built in the unspun frame.
            # poleSplit: each sector is halved axially; the bottom half has flipped polarity.
            p = max(1, int(mag.get("polePairs", 1)))
            nseg = 2 * p
            pole_split = bool(mag.get("poleSplit", False))
            h_seg = h / 2.0 if pole_split else h
            for k in range(nseg):
                phi1 = k * 360.0 / nseg
                phi2 = (k + 1) * 360.0 / nseg
                theta = math.radians((phi1 + phi2) / 2.0)
                sign = 1.0 if k % 2 == 0 else -1.0
                pol_k      = (sign * Br * math.cos(theta),  sign * Br * math.sin(theta),  0.0)
                pol_k_flip = (-sign * Br * math.cos(theta), -sign * Br * math.sin(theta), 0.0)
                if pole_split:
                    off_top = np.array([0.0, 0.0,  h_seg / 2.0])  # +h/4 in local frame
                    off_bot = np.array([0.0, 0.0, -h_seg / 2.0])  # -h/4 in local frame
                    pieces.append((_make_source(magpy.magnet.CylinderSegment, pol_k,
                                               dimension=(ri, ro, h_seg, phi1, phi2)), off_top))
                    pieces.append((_make_source(magpy.magnet.CylinderSegment, pol_k_flip,
                                               dimension=(ri, ro, h_seg, phi1, phi2)), off_bot))
                else:
                    pieces.append((_make_source(magpy.magnet.CylinderSegment, pol_k,
                                               dimension=(ri, ro, h, phi1, phi2)), ZERO))
    else:
        raise ValueError(f"unknown shape: {shape!r}")

    pos = np.asarray(mag["position"], dtype=float)        # (n, 3) world, per step
    quat = np.asarray(mag["orientation"], dtype=float)    # (n, 4) xyzw, per step
    rot = Rotation.from_quat(quat)

    # For radial rings, polAngle spins the entire multipole pattern about the magnet axis.
    # Z-offsets (poleSplit) are invariant under Z-rotation so this compose order is correct.
    if shape == "ring" and pol_mode != "axial" and mag.get("polAngle", 0.0) != 0.0:
        spin = Rotation.from_euler("z", float(mag.get("polAngle", 0.0)), degrees=True)
        rot = rot * spin

    for s, local_off in pieces:
        if np.any(local_off):
            s.position = pos + rot.apply(local_off)  # (n, 3) broadcast
        else:
            s.position = pos
        s.orientation = rot

    return [s for s, _ in pieces]


def _short_error(e):
    """First line of an exception message, without Magpylib's echoed input array."""
    msg = str(e).split("\n")[0]
    return msg.split("; instead received")[0]


def compute_field(data):
    """Field of one posed-magnet set over an n-step pose path -> results[sensor][step] (mT).

    Raises ValueError with a readable message for invalid input (e.g. Magpylib rejecting a
    zero/negative dimension or a ring with inner >= outer diameter).
    """
    magnets = data.get("magnets", [])
    sensors = data.get("sensors", [])
    n = int(data.get("nSteps") or (len(magnets[0]["position"]) if magnets else 1))

    if not magnets or not sensors:
        return [[0.0] * n for _ in sensors]

    all_srcs = []
    for i, m in enumerate(magnets):
        try:
            all_srcs.extend(build_sources(m))
        except Exception as e:
            raise ValueError(f"magnet {i} ({m.get('shape', 'cylinder')}): {_short_error(e)}") from e

    coll = magpy.Collection(*all_srcs)
    # A 3-axis sensor is entered as three sensors at one point: compute each point only once.
    points = {}                                                      # position -> row in obs
    at = [points.setdefault(tuple(float(v) for v in s["position"]), len(points)) for s in sensors]
    obs = np.asarray(list(points), dtype=float)                      # (P, 3) distinct points

    # One source group + path length n + P observers -> field shape (n, P, 3).
    B = np.reshape(coll.getB(obs), (n, len(obs), 3))

    results = []
    for si, s in enumerate(sensors):
        ax = np.asarray(s["axis"], dtype=float)
        norm = np.linalg.norm(ax)
        if norm < 1e-10:
            results.append([0.0] * n)
            continue
        proj = B[:, at[si], :] @ (ax / norm)  # (n,)
        results.append(proj.tolist())
    return results


def compute_request(data):
    """Results for one /api/field request body -> results[sensor][step] (mT).

    Two request forms:

    - ``{nSteps, magnets, sensors}``: one geometry, magnets follow a pose path (motion sweeps).
    - ``{frames: [{nSteps: 1, magnets, sensors}, ...]}``: an independent geometry per step,
      used by parameter sweeps, where sizes, Br or sensor positions change from step to step.
      Results are concatenated along the step axis.

    Raises ValueError with a short, readable message for invalid input.
    """
    frames = data.get("frames")
    if frames is None:
        return compute_field(data)

    per_frame = []
    for k, fr in enumerate(frames):
        try:
            per_frame.append(compute_field(fr))
        except Exception as e:
            raise ValueError(f"step {k}: {_short_error(e)}") from e
    if not per_frame:
        return []
    n_sensors = len(per_frame[0])
    if any(len(r) != n_sensors for r in per_frame):
        raise ValueError("all frames must have the same number of sensors")
    return [[v for r in per_frame for v in r[si]] for si in range(n_sensors)]
