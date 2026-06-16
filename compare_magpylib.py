"""
Validate the tool's cylinder magnetic-field model against Magpylib.

The tool (index.html) models an axially-magnetized cylinder as a lateral
surface solenoid and integrates Biot-Savart numerically (`bCylinder`). Magpylib
provides the analytic closed-form field for the same physical object. This
script compares the two for a reference magnet at a sweep of observer points.

Fidelity note: it runs the *actual* `bCylinder` JavaScript extracted verbatim
from index.html inside Chromium (via Playwright) -- no Python port, no drift.
For a single magnet at the origin with north = +Z the local->world transform is
identity, so bCylinder's output equals the full world field.

Units: all lengths in mm, fields in mT. Magpylib's B field is linear in
polarization and scale-invariant in length, so polarization in mT + geometry in
mm yields B directly in mT, matching the tool with no conversion factor.

Setup:
    pip install magpylib            # Playwright + Chromium already installed
Usage:
    python compare_magpylib.py
"""

import asyncio
import re
import sys
from pathlib import Path

# --- Reference magnet (default_config.json, magnet 0) -----------------------
BR_MT = 1320.0      # remanence / polarization magnitude [mT]
DIAMETER = 8.0      # [mm]
HEIGHT = 3.0        # [mm]
RADIUS = DIAMETER / 2.0

# Observer points [mm]: on-axis stand-off sweep, then off-axis radial sweep at z=5.
ON_AXIS = [(0.0, 0.0, z) for z in (2.0, 3.0, 5.0, 8.0, 12.0, 20.0)]
OFF_AXIS = [(x, 0.0, 5.0) for x in (0.0, 2.0, 4.0, 6.0, 8.0)]
OBSERVERS = ON_AXIS + OFF_AXIS

TOLERANCE_PCT = 1.5  # PASS if max relative error stays under this

INDEX_HTML = Path(__file__).with_name("index.html")


def extract_bcylinder_src(html: str) -> str:
    """Slice the self-contained bCylinder function verbatim out of index.html."""
    start = html.index("function bCylinder(")
    end = html.index("function magnetLocalToFixture", start)
    return html[start:end].strip()


def vec_mag(v):
    return (v[0] ** 2 + v[1] ** 2 + v[2] ** 2) ** 0.5


def fmt_vec(v):
    return f"({v[0]:+8.3f}, {v[1]:+8.3f}, {v[2]:+8.3f})"


async def tool_fields(observers):
    """Run the real bCylinder JS for each observer; return list of [Bx,By,Bz] mT."""
    try:
        from playwright.async_api import async_playwright
    except ImportError:
        sys.exit("playwright not installed. Run: pip install playwright && playwright install chromium")

    src = extract_bcylinder_src(INDEX_HTML.read_text(encoding="utf-8"))
    results = []
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        page = await browser.new_page()
        for (px, py, pz) in observers:
            js = (
                "() => {\n"
                f"{src}\n"
                f"return bCylinder({BR_MT}, {RADIUS}, {HEIGHT}, {px}, {py}, {pz});\n"
                "}"
            )
            results.append(await page.evaluate(js))
        await browser.close()
    return results


def magpylib_setup():
    """Build the reference Magpylib cylinder, handling v5 (polarization) and v4 (magnetization)."""
    import magpylib as magpy

    ver = getattr(magpy, "__version__", "?")
    try:
        m = magpy.magnet.Cylinder(polarization=(0, 0, BR_MT), dimension=(DIAMETER, HEIGHT))
        unit_api = "polarization"
    except TypeError:
        m = magpy.magnet.Cylinder(magnetization=(0, 0, BR_MT), dimension=(DIAMETER, HEIGHT))
        unit_api = "magnetization"
    return magpy, m, ver, unit_api


def magpylib_fields(magnet, observers):
    """B [mT] at each observer for the reference cylinder."""
    return [magnet.getB(obs) for obs in observers]


def print_table(observers, b_tool, b_magpy):
    header = f"{'observer (mm)':>22} | {'B_tool (mT)':>30} | {'B_magpy (mT)':>30} | {'|dB|':>8} | {'rel%':>7}"
    print(header)
    print("-" * len(header))
    rel_errs = []
    for obs, bt, bm in zip(observers, b_tool, b_magpy):
        d = [bt[i] - bm[i] for i in range(3)]
        dmag = vec_mag(d)
        denom = vec_mag(bm)
        rel = 100.0 * dmag / denom if denom > 1e-12 else 0.0
        rel_errs.append(rel)
        print(f"{fmt_vec(obs):>22} | {fmt_vec(bt):>30} | {fmt_vec(bm):>30} | {dmag:8.4f} | {rel:6.3f}%")
    return rel_errs


def preview_other_shapes():
    """Show Magpylib cuboid (rectangular) and ring (cylinder-segment) fields -- future capability."""
    import magpylib as magpy

    obs = (0.0, 0.0, 5.0)
    print("\n--- Magpylib preview of shapes the tool cannot yet model (point (0,0,5) mm) ---")
    try:
        cuboid = magpy.magnet.Cuboid(polarization=(0, 0, BR_MT), dimension=(8, 8, 3))
        print(f"  Cuboid 8x8x3 mm        -> B = {fmt_vec(cuboid.getB(obs))} mT")
    except TypeError:
        cuboid = magpy.magnet.Cuboid(magnetization=(0, 0, BR_MT), dimension=(8, 8, 3))
        print(f"  Cuboid 8x8x3 mm        -> B = {fmt_vec(cuboid.getB(obs))} mT")
    try:
        ring = magpy.magnet.CylinderSegment(polarization=(0, 0, BR_MT), dimension=(2, 4, 3, 0, 360))
        print(f"  Ring r 2-4 mm, h 3 mm  -> B = {fmt_vec(ring.getB(obs))} mT")
    except TypeError:
        ring = magpy.magnet.CylinderSegment(magnetization=(0, 0, BR_MT), dimension=(2, 4, 3, 0, 360))
        print(f"  Ring r 2-4 mm, h 3 mm  -> B = {fmt_vec(ring.getB(obs))} mT")
    print("  (cuboid -> rectangular magnets; cylinder-segment over 0..360 -> rings)")


def main():
    try:
        magpy, magnet, ver, unit_api = magpylib_setup()
    except ImportError:
        sys.exit("magpylib not installed. Run: pip install magpylib")

    print(f"Magpylib {ver} (using `{unit_api}` API)")
    print(f"Reference cylinder: Br={BR_MT} mT, diameter={DIAMETER} mm, height={HEIGHT} mm, north=+Z\n")

    b_tool = asyncio.run(tool_fields(OBSERVERS))
    b_magpy = magpylib_fields(magnet, OBSERVERS)

    rel_errs = print_table(OBSERVERS, b_tool, b_magpy)

    max_err = max(rel_errs)
    mean_err = sum(rel_errs) / len(rel_errs)
    print(f"\nmax rel.err = {max_err:.3f}%   mean rel.err = {mean_err:.3f}%   tolerance = {TOLERANCE_PCT}%")
    verdict = "PASS" if max_err <= TOLERANCE_PCT else "FAIL"
    print(f"=> {verdict}")

    preview_other_shapes()

    sys.exit(0 if max_err <= TOLERANCE_PCT else 1)


if __name__ == "__main__":
    main()
