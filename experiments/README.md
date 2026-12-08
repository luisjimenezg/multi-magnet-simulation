# Experiments

Evidence behind the in-browser calculation engine of the web version (not part of the app).

- `bench_native.py` writes the benchmark scenarios (`bench_payloads.json`) and native CPython
  timings + reference results (`bench_native.json`). Run it first: `python experiments/bench_native.py`.
- `pyodide_bench.html` runs the same scenarios through `field_core.py` in Pyodide and compares
  speed and results. With `server.py` running, open
  `http://localhost:8000/experiments/pyodide_bench.html`.

Result when the engine was adopted (Pyodide 0.29.3, Magpylib 5.2.3): identical results (max
difference 4e-9 mT, in radial rings), 1.4-2.8x slower than native CPython for the compute alone,
similar to the local server once its HTTP round trip is counted; ~6 s / ~32 MB first start.
Re-run it before changing the Pyodide or Magpylib version pinned in `field_worker.js`.
