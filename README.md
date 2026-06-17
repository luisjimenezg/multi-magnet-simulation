# Multi-Magnet Simulation

A single-file browser app for simulating the magnetic field produced by an array of magnets (cylinder, cuboid, ring, or sphere) at a set of linear Hall effect sensors. The intended use case is designing a device that encodes a mechanical button position as a detectable magnetic field pattern.

---

## Quick start

Magnetic-field computation runs on a small Python backend (`server.py`) that uses
[Magpylib](https://magpylib.readthedocs.io) for analytic fields and supports cylinder, rectangular
(cuboid), ring, and sphere magnets with axial, diametric, and radial-multipole polarization. The browser
handles the UI, the 3D viewport, and pose interpolation, and calls the backend for field values.

### Run the backend (required for field computation)

```bash
pip install -r requirements.txt
python server.py
# then open http://localhost:8000/index.html
```

`server.py` serves the app **and** exposes `POST /api/field`. The 3D viewport, config editing, and
loading/storing configs work without the backend, but **running a sweep (Simulate A/B) requires the
server** — otherwise the plot area shows *"Field computation requires the backend — run `python
server.py`."*

> Opening `index.html` directly via `file://` gives you the geometry/viewport only; sweeps and
> `?config=` automation need the server (same-origin `http://localhost:8000`).

---

## Interface overview

The app has three main areas:

- **Sidebar (left)** — collapsible sections for configuring the fixture, magnets, DOFs, and sensors, plus Load/Store buttons.
- **3D viewport (top right)** — interactive Three.js scene showing magnets (red=north, blue=south) and sensors (arrow + ring). Drag to orbit, scroll to zoom.
- **Plot strip (bottom right)** — one Plotly chart per DOF showing the sensor readings across a sweep. Drag the horizontal divider to resize.

---

## Coordinate system

Right-handed, **Z-up**. Units:

- Distances: **mm**
- Magnetic field: **mT**
- Angles: **degrees**

The 3D viewport grid lies in the XY plane. The corner gizmo in the lower-left shows the live axis orientation.

---

## Fixture

The fixture is a rigid body that carries all the magnets. Its position in the world is controlled by two parameters:

| Field                             | Description                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------- |
| `origin` (x, y, z)                | Position of the fixture origin in the **world frame** (mm)                      |
| `orientation` (ax, ay, az, angle) | Rotation axis (unit vector) and rotation angle (degrees) in the **world frame** |

The fixture moves with the DOFs during simulation. Think of it as the moving part of the device — a button or slider mechanism — that the magnets are attached to.

---

## Magnets

Each magnet is defined in the **fixture frame** (i.e., relative to the fixture, not the world). When the fixture moves, all magnets move with it. Magnets can be cylinders, rectangular blocks (cuboids), rings, or spheres.

| Field                 | Description                                                                                    |
| --------------------- | ---------------------------------------------------------------------------------------------- |
| `Br`                  | Remanence in **mT** (e.g. 1000 mT for a typical N35 neodymium magnet)                          |
| `shape`               | `cylinder`, `cuboid`, `ring`, or `sphere`                                                      |
| `polarization`        | `axial`, `diametric` (cylinder/cuboid/sphere), or `radial` (ring). Sphere is always diametric. |
| `polAngle`            | Transverse polarization azimuth in **degrees** (diametric/radial only)                         |
| `polePairs`           | Ring radial multipole: number of pole pairs → `2·polePairs` alternating sectors                |
| `poleSplit`           | Ring radial only: split each sector axially into two equal halves with flipped polarity        |
| `position` (x, y, z)  | Center of the magnet in the **fixture frame** (mm)                                             |
| `northPole` (x, y, z) | Unit vector defining the magnet **axis** (local +Z) in the **fixture frame**                   |

**Shape-specific dimensions** (mm):

| Shape      | Fields                                                            |
| ---------- | ----------------------------------------------------------------- |
| `cylinder` | `diameter`, `height`                                              |
| `cuboid`   | `sx`, `sy`, `sz` (sides along fixture-local x, y, and the axis z) |
| `ring`     | `innerDiameter`, `outerDiameter`, `height`                        |
| `sphere`   | `diameter`                                                        |

**Polarization modes:**

- **axial** — magnetized along the magnet axis (`northPole`). North pole faces the `northPole` direction. (Cylinder, cuboid, ring.)
- **diametric** — uniform transverse magnetization (perpendicular to the axis), rotated by `polAngle` about the axis. (Cylinder, cuboid, sphere — sphere is always diametric.)
- **radial** (ring only) — multipole: the ring is split into `2·polePairs` equal sectors, each uniformly magnetized in its local radial direction with **alternating sign**. `polePairs = 1` is equivalent to a diametric (2-pole) ring; `polePairs = 2` gives one alternating pole per quadrant; etc.
  - **`poleSplit`** (ring radial): each sector is further split axially into a top half and a bottom half, where the bottom half has the opposite polarity. A 2-pole-pair ring with `poleSplit` looks like four curved magnets arranged in a ring.

The `northPole` vector sets the magnet axis (local +Z). For diametric/radial polarization the transverse pattern's reference direction is set by `polAngle`. The vector is normalized automatically.

Use **+ Add Magnet** in the sidebar to add magnets, and the trash icon to remove them.

---

## Sensors

Each sensor is a linear Hall effect sensor positioned in the **world frame** (absolute coordinates, independent of fixture motion). The sensor reads the component of the magnetic field along its sensitive axis.

| Field                | Description                                       |
| -------------------- | ------------------------------------------------- |
| `position` (x, y, z) | Sensor location in the **world frame** (mm)       |
| `axis` (x, y, z)     | Sensitive axis unit vector in the **world frame** |

The simulation output for each sensor is a single scalar value in mT: the dot product of the total field vector at that point with the sensor axis.

Use **+ Add Sensor** in the sidebar to add sensors.

---

## Degrees of freedom (DOFs)

Two independent DOFs (A and B) describe how the fixture can move. During a sweep, one DOF is varied across its full range while the other is held at a fixed step. The DOF sliders in the viewport control the displayed pose.

Each DOF has four types:

| Type                | Description                                                               |
| ------------------- | ------------------------------------------------------------------------- |
| `translation`       | Translates the fixture along a direction vector, in the **fixture frame** |
| `rotation`          | Rotates the fixture around an axis in the **fixture frame**               |
| `world-translation` | Translates the fixture along a direction vector in the **world frame**    |
| `world-rotation`    | Rotates the fixture around an axis in the **world frame**                 |

### Common fields

| Field     | Description                                                                                    |
| --------- | ---------------------------------------------------------------------------------------------- |
| `x, y, z` | Direction vector (translation) or rotation axis (rotation). Does not need to be a unit vector. |
| `from`    | Starting value of the range (mm for translation, degrees for rotation)                         |
| `to`      | Ending value of the range                                                                      |
| `steps`   | Number of intervals. A sweep produces `steps + 1` data points (indices 0 … steps).             |

### Rotation-only fields

| Field        | Description                                                                                    |
| ------------ | ---------------------------------------------------------------------------------------------- |
| `px, py, pz` | A point on the rotation axis. The axis passes through this point in the direction `(x, y, z)`. |

### Local vs. world DOFs

- **Local** (`translation`, `rotation`): the DOF matrix is post-multiplied onto the fixture base transform. The movement is relative to the fixture's own orientation.
- **World** (`world-translation`, `world-rotation`): the DOF matrix is pre-multiplied. The movement is in absolute world coordinates regardless of fixture orientation.

---

## Simulation and CSV export

1. Set DOF A and B sliders to the desired **fixed** step for the DOF that will not be swept.
2. Click **Simulate A** to sweep DOF A while holding B at its current slider position (or **Simulate B** to do the reverse).
3. The chart shows one trace per sensor, with the physical DOF value (mm or °) on the X axis and field (mT) on the Y axis.
4. Click **Export CSV** to download the results. The filename encodes which DOF was swept and the fixed step of the other, e.g. `dofA_sweep_Bstep5.csv`. Columns: `step_index`, `phys_value`, `sensor_0_mT`, `sensor_1_mT`, …

---

## Config files

### Loading a config

Click **Load** in the sidebar toolbar and select a `.json` file. The app ships with `default_config.json` as a starting point.

### Saving a config

Click **Store** to download the current configuration as `magnet_sim_config.json`.

### Config file format

```json
{
  "fixture": {
    "origin": { "x": 0, "y": 0, "z": 0 },
    "orientation": { "ax": 0, "ay": 1, "az": 0, "angle": 0 }
  },
  "magnets": [
    {
      "Br": 1000,
      "shape": "cylinder",
      "polarization": "axial",
      "diameter": 5,
      "height": 3,
      "position": { "x": 0, "y": 0, "z": 0 },
      "northPole": { "x": 0, "y": 0, "z": 1 }
    }
  ],
  "sensors": [
    {
      "position": { "x": 0, "y": 0, "z": 10 },
      "axis": { "x": 0, "y": 0, "z": 1 }
    }
  ],
  "dofA": {
    "type": "translation",
    "px": 0, "py": 0, "pz": 0,
    "x": 0, "y": 0, "z": 1,
    "from": 0, "to": 10, "steps": 20
  },
  "dofB": {
    "type": "rotation",
    "px": 0, "py": 0, "pz": 0,
    "x": 0, "y": 0, "z": 1,
    "from": 0, "to": 90, "steps": 20
  }
}
```

Required top-level keys: `fixture`, `magnets`, `sensors`, `dofA`, `dofB`. Magnet entries missing `shape`/`polarization`/dimension fields are normalized on load to an axial cylinder, so older configs still work.

---

## URL parameter automation

You can drive the app entirely from URL parameters — useful for scripted batch runs or repeatable exports.

| Parameter  | Values                   | Effect                                         |
| ---------- | ------------------------ | ---------------------------------------------- |
| `config`   | relative file path       | Fetch and load a JSON config file on page load |
| `stepA`    | integer (0 … dofA.steps) | Set DOF A slider to this step                  |
| `stepB`    | integer (0 … dofB.steps) | Set DOF B slider to this step                  |
| `simulate` | `A`, `B`, or `AB`        | Run the specified sweep(s) automatically       |
| `export`   | `A`, `B`, or `AB`        | Download CSV(s) after simulation               |

Parameters are processed in order: config load → set sliders → simulate → export.

### Examples

Load a config and open the page at a specific pose:

```
http://localhost:8000/index.html?config=default_config.json&stepA=10&stepB=5
```

Load a config, sweep DOF A with B fixed at step 5, and download the CSV automatically:

```
http://localhost:8000/index.html?config=default_config.json&stepB=5&simulate=A&export=A
```

Run both sweeps and export both CSVs:

```
http://localhost:8000/index.html?config=my_config.json&simulate=AB&export=AB
```

> **Note:** these parameters require the app to be served by the backend (`python server.py`), since simulation calls `POST /api/field`. `?config=` additionally needs a server (not `file://`) to fetch the JSON. A warning is printed to the browser console if `?config=` is used under `file://`.

---

## Batch export with `automate_export.py`

`automate_export.py` drives the URL parameter API from Python to generate many CSV files in one run, without any manual interaction.

### Requirements

```bash
pip install -r requirements.txt   # flask, magpylib, numpy, scipy, playwright
playwright install chromium
```

### How it works

1. Starts the field backend (`python server.py`) on port 8000 — serves the app and computes fields.
2. Opens a headless Chromium browser via Playwright.
3. For each combination of config file × sweep type × fixed step, navigates to the appropriate URL, waits for the CSV download, and saves it to `exports/` with a descriptive filename.
4. Shuts down the server when done.

### Configuration

Edit the constants at the top of `automate_export.py`:

| Constant              | Default                    | Description                                                |
| --------------------- | -------------------------- | ---------------------------------------------------------- |
| `CONFIGS`             | three `.json` files        | Config files to process (must be in the project root)      |
| `SWEEP_A_B_FIXED`     | `range(13)` — steps 0 … 12 | Sweep DOF A; B is held fixed at each of these step indices |
| `SWEEP_B_A_FIXED`     | `[0, 10, 20, 30, 40]`      | Sweep DOF B; A is held fixed at each of these step indices |
| `PORT`                | `8000`                     | HTTP server port                                           |
| `DOWNLOAD_TIMEOUT_MS` | `60000`                    | Per-sweep timeout in milliseconds                          |

### Running

```bash
python automate_export.py
```

Progress is printed as each file is saved:

```
[1/54] sweep A | magnet_sim_config_2magnet_6sensor.json | stepB=0 ... saved → magnet_sim_config_2magnet_6sensor_dofA_Bstep0.csv
[2/54] sweep A | magnet_sim_config_2magnet_6sensor.json | stepB=1 ... saved → magnet_sim_config_2magnet_6sensor_dofA_Bstep1.csv
...
Done. 54 files in exports/
```

### Output filename format

```
exports/<config_stem>_dof<swept>_<fixed>step<N>.csv
```

Examples:

- `exports/magnet_sim_config_2magnet_6sensor_dofA_Bstep3.csv` — DOF A swept, B held at step 3
- `exports/magnet_sim_config_2magnet_6sensor_fw_dofB_Astep20.csv` — DOF B swept, A held at step 20

Each CSV has the same columns as a manual export: `step_index`, `phys_value`, `sensor_0_mT`, `sensor_1_mT`, …

---

## Backend tests

`test_backend.py` verifies that `server.build_sources` correctly maps each shape and polarization
to the right Magpylib sources by checking analytic properties — not by comparing to an independent
reference implementation (Magpylib *is* the runtime, so any such comparison would be circular).

The tests cover:

| #   | What is tested                                                         | How                                                                                    |
| --- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1–4 | Axial cylinder, cuboid, ring — on-axis field is along +Z               | Symmetry: Bx = By = 0 on the magnet axis                                               |
| 2   | Diametric cylinder — on-axis field is transverse                       | Symmetry: Bz = 0 on the Z-axis                                                         |
| 5   | Ring radial `polePairs=1` == full diametric ring                       | Equivalence: two half-rings with identical polarization sum to one full ring           |
| 6–7 | Sphere diametric — transverse on-axis field; exact 1/r³ dipole falloff | A uniformly magnetised sphere produces an exact dipole field outside                   |
| 8–9 | `poleSplit` — source count doubles; half-sources at ±h/4               | Geometry: count and position of the Magpylib sources created                           |
| 10  | `poleSplit` far-field falls off faster than non-split                  | Falloff exponent: B(50)/B(100) ≈ 8 (dipole) for non-split, ≈ 16 (quadrupole) for split |

```bash
python test_backend.py
```

All 27 checks print `[PASS]` or `[FAIL]` and the script exits non-zero on any failure.
