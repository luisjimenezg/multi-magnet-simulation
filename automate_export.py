"""
Batch CSV export automation for multi-magnet-simulation.

Starts a local HTTP server, then uses Playwright to drive index.html via URL
parameters for each config × sweep combination. Downloads are intercepted and
saved to the exports/ directory with descriptive names.

Setup (one-time):
    pip install playwright
    playwright install chromium

Usage:
    python automate_export.py
"""

import asyncio
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import quote

PORT = 8000
BASE_URL = f"http://localhost:{PORT}/index.html"
OUTPUT_DIR = Path("exports")
DOWNLOAD_TIMEOUT_MS = 60_000  # 60 s per sweep

# Config files to process (must be in the project root). default_config.json ships with
# the repo; point this at your own configs for batch runs. Step indices below must fit
# each config's dofA.steps / dofB.steps (out-of-range steps are clamped by the app).
CONFIGS = [
    "default_config.json",
]

# Sweep A while holding B fixed at each of these step indices (0 .. dofB.steps)
SWEEP_A_B_FIXED = list(range(13))        # 0 .. 12

# Sweep B while holding A fixed at each of these step indices (0 .. dofA.steps)
SWEEP_B_A_FIXED = [0, 5, 10, 15, 20]


def build_jobs():
    jobs = []
    for config in CONFIGS:
        stem = Path(config).stem
        for b_step in SWEEP_A_B_FIXED:
            jobs.append(dict(
                config=config,
                sweep="A",
                fixed_param="stepB",
                fixed_step=b_step,
                url=f"{BASE_URL}?config={quote(config)}&stepB={b_step}&simulate=A&export=A",
                dest=OUTPUT_DIR / f"{stem}_dofA_Bstep{b_step}.csv",
            ))
        for a_step in SWEEP_B_A_FIXED:
            jobs.append(dict(
                config=config,
                sweep="B",
                fixed_param="stepA",
                fixed_step=a_step,
                url=f"{BASE_URL}?config={quote(config)}&stepA={a_step}&simulate=B&export=B",
                dest=OUTPUT_DIR / f"{stem}_dofB_Astep{a_step}.csv",
            ))
    return jobs


async def run_jobs(jobs):
    try:
        from playwright.async_api import async_playwright
    except ImportError:
        sys.exit("playwright not installed. Run: pip install playwright && playwright install chromium")

    OUTPUT_DIR.mkdir(exist_ok=True)
    total = len(jobs)

    async with async_playwright() as p:
        browser = await p.chromium.launch()

        for i, job in enumerate(jobs, 1):
            print(f"[{i}/{total}] sweep {job['sweep']} | {job['config']} | {job['fixed_param']}={job['fixed_step']}", end=" ... ", flush=True)
            page = await browser.new_page()
            try:
                await page.goto(job["url"], wait_until="load")
                # Wait for handleURLParams() async work (config fetch + sweep) to finish.
                # a.click() on a non-attached element during page init is blocked by Chromium's
                # user-gesture policy in headless mode, so we read the CSV via evaluate() instead.
                await page.wait_for_function("window.__sim_export_ready === true", timeout=DOWNLOAD_TIMEOUT_MS)
                which = job["sweep"]
                csv_data = await page.evaluate(f"window.__sim_export?.['{which}']")
                if csv_data:
                    job["dest"].write_text(csv_data, encoding="utf-8")
                    print(f"saved → {job['dest'].name}")
                else:
                    print("FAILED: no CSV data (check config file name or that magnets/sensors are defined)")
            except Exception as exc:
                print(f"FAILED: {exc}")
            finally:
                await page.close()

        await browser.close()

    print(f"\nDone. {total} files in {OUTPUT_DIR}/")


def main():
    jobs = build_jobs()
    print(f"Starting field backend (server.py) on port {PORT} ...")
    # server.py serves the static app AND computes fields via Magpylib (POST /api/field),
    # which the browser calls during each sweep. Requires: pip install -r requirements.txt
    server = subprocess.Popen(
        [sys.executable, "server.py"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    time.sleep(2.5)  # give Flask + Magpylib import time to start and bind

    try:
        asyncio.run(run_jobs(jobs))
    finally:
        server.terminate()
        server.wait()


if __name__ == "__main__":
    main()
