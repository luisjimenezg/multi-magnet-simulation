"""Benchmark scenarios for the field backend: native CPython vs Pyodide (in the browser).

Writes experiments/bench_payloads.json (the scenarios, identical for both runtimes) and
experiments/bench_native.json (native timings + reference results), then prints a table.
experiments/pyodide_bench.html loads both files and runs the same payloads in Pyodide.

Usage:  python experiments/bench_native.py
"""

import json
import math
import statistics
import sys
import time
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent))
import field_core  # noqa: E402  (the physics both engines run)

REPS = 7


def path_about_z(n, radius, z, phase=0.0, turns=1.0):
    """Pose path: the magnet circles the Z axis, spinning with it (like a rotor)."""
    pos, quat = [], []
    for i in range(n):
        a = phase + turns * 2 * math.pi * i / max(1, n - 1)
        pos.append([radius * math.cos(a), radius * math.sin(a), z])
        quat.append([0.0, 0.0, math.sin(a / 2), math.cos(a / 2)])
    return pos, quat


def magnet(kind, n, k, total):
    phase = 2 * math.pi * k / total
    pos, quat = path_about_z(n, 8.0, 0.0, phase)
    base = {"Br": 1320.0, "position": pos, "orientation": quat, "polAngle": 0.0}
    if kind == "cylinder":
        return {**base, "shape": "cylinder", "polarization": "axial" if k % 2 == 0 else "diametric",
                "dims": {"diameter": 4.0, "height": 2.0}}
    if kind == "cuboid":
        return {**base, "shape": "cuboid", "magDir": [1.0, 0.0, 1.0],
                "dims": {"sx": 4.0, "sy": 3.0, "sz": 2.0}}
    if kind == "sphere":
        return {**base, "shape": "sphere", "polarization": "diametric", "dims": {"diameter": 3.0}}
    if kind == "ring-radial":
        return {**base, "shape": "ring", "polarization": "radial", "polePairs": 4, "poleSplit": True,
                "dims": {"innerDiameter": 6.0, "outerDiameter": 12.0, "height": 3.0}}
    raise ValueError(kind)


def sensors(count):
    out = []
    for j in range(count):
        a = 2 * math.pi * j / count
        axis = [[1, 0, 0], [0, 1, 0], [0, 0, 1]][j % 3]
        out.append({"position": [6.0 * math.cos(a), 6.0 * math.sin(a), 5.0], "axis": axis})
    return out


def motion(name, kinds, n_sensors, steps):
    mags = [magnet(kinds[k % len(kinds)], steps, k, len(kinds) if len(kinds) > 1 else 1)
            for k in range(len(kinds))]
    return {"name": name, "body": {"nSteps": steps, "magnets": mags, "sensors": sensors(n_sensors)}}


def frames(name, n_mag, n_sensors, n_frames):
    fr = []
    for f in range(n_frames):
        mags = [magnet("cylinder", 1, k, n_mag) for k in range(n_mag)]
        for m in mags:
            m["dims"]["diameter"] = 3.0 + 0.2 * f   # a parameter sweep changes geometry per step
        fr.append({"nSteps": 1, "magnets": mags, "sensors": sensors(n_sensors)})
    return {"name": name, "body": {"frames": fr}}


SCENARIOS = [
    motion("demo-size: 2 cyl, 2 sens, 41 steps", ["cylinder"] * 2, 2, 41),
    motion("6 cyl, 7 sens, 100 steps", ["cylinder"] * 6, 7, 100),
    motion("12 mixed, 12 sens, 200 steps", ["cylinder", "cuboid", "sphere"] * 4, 12, 200),
    motion("2 radial rings (32 src), 6 sens, 100 steps", ["ring-radial"] * 2, 6, 100),
    motion("24 mixed, 16 sens, 360 steps", ["cylinder", "cuboid", "sphere"] * 8, 16, 360),
    frames("param sweep: 20 frames x 6 cyl, 7 sens", 6, 7, 20),
]


def run(body):
    """Same logic as the /api/field endpoint (plain body or frames)."""
    if "frames" not in body:
        return field_core.compute_field(body)
    per = [field_core.compute_field(fr) for fr in body["frames"]]
    return [[v for r in per for v in r[si]] for si in range(len(per[0]))]


def main():
    (HERE / "bench_payloads.json").write_text(json.dumps(SCENARIOS))
    native = []
    print(f"{'scenario':48s} {'median ms':>10s}")
    for sc in SCENARIOS:
        run(sc["body"])  # warm-up
        times = []
        for _ in range(REPS):
            t = time.perf_counter()
            res = run(sc["body"])
            times.append((time.perf_counter() - t) * 1000)
        med = statistics.median(times)
        native.append({"name": sc["name"], "ms": med, "results": res})
        print(f"{sc['name']:48s} {med:10.1f}")
    (HERE / "bench_native.json").write_text(json.dumps(native))
    import magpylib, numpy, scipy
    print(f"\nPython {sys.version.split()[0]}, numpy {numpy.__version__}, scipy {scipy.__version__}, "
          f"magpylib {magpylib.__version__}")


if __name__ == "__main__":
    main()
