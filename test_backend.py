"""
Regression: the Magpylib backend (server.build_sources) must reproduce the
original bCylinder numbers for the reference cylinder, so the migration does
not change today's field values.

Exercises server.py's actual source-construction + pose code path (identity
pose, one step) and compares to the real bCylinder JS (run via Playwright,
reusing compare_magpylib's helpers). No HTTP server required.

Usage:
    python test_backend.py
"""

import asyncio
import sys

import numpy as np
import magpylib as magpy

import compare_magpylib as cmp
from server import build_sources


def backend_fields(observers):
    """B [mT] at each observer for the reference cylinder, via server.build_sources."""
    mag = {
        "shape": "cylinder", "polarization": "axial", "Br": cmp.BR_MT,
        "polAngle": 0, "polePairs": 1,
        "dims": {"diameter": cmp.DIAMETER, "height": cmp.HEIGHT},
        "position": [[0.0, 0.0, 0.0]],          # identity pose, one step
        "orientation": [[0.0, 0.0, 0.0, 1.0]],  # quaternion xyzw
    }
    coll = magpy.Collection(*build_sources(mag))
    obs = np.asarray(observers, dtype=float)
    B = np.reshape(coll.getB(obs), (1, len(observers), 3))
    return [B[0, k, :].tolist() for k in range(len(observers))]


def main():
    observers = cmp.OBSERVERS
    print(f"Backend regression vs bCylinder — Magpylib {getattr(magpy, '__version__', '?')}")
    print(f"Reference cylinder: Br={cmp.BR_MT} mT, diameter={cmp.DIAMETER} mm, height={cmp.HEIGHT} mm\n")

    b_tool = asyncio.run(cmp.tool_fields(observers))
    b_srv = backend_fields(observers)

    rel_errs = cmp.print_table(observers, b_srv, b_tool)
    max_err = max(rel_errs)
    print(f"\nmax rel.err = {max_err:.3f}%   tolerance = {cmp.TOLERANCE_PCT}%")
    verdict = "PASS" if max_err <= cmp.TOLERANCE_PCT else "FAIL"
    print(f"=> {verdict} — backend {'preserves' if verdict == 'PASS' else 'CHANGES'} the original field values")
    sys.exit(0 if max_err <= cmp.TOLERANCE_PCT else 1)


if __name__ == "__main__":
    main()
