# Multi-Magnet Simulation

A single-file browser app for simulating the magnetic field produced by an array of magnets (cylinder, cuboid, ring, or sphere) at a set of linear Hall effect sensors. The intended use case is designing a device that encodes a mechanical button position as a detectable magnetic field pattern.

---

## Quick start

Magnetic-field computation runs on a small Python backend (`server.py`) that uses
[Magpylib](https://magpylib.readthedocs.io) for analytic fields and supports cylinder, rectangular
(cuboid), ring, and sphere magnets with axial, diametric, radial-multipole, and (for cuboids)
free-direction magnetization. The browser
handles the UI, the 3D viewport, and pose interpolation, and calls the backend for field values.

### Run the backend (required for field computation)

```bash
pip install -r requirements.txt
python server.py
# then open http://localhost:8000/index.html
```

On Windows you can instead double-click **`start_server.bat`**: it starts the server from the repo
folder and opens the app in your default browser. Close its window to stop the server.

`server.py` refuses to start if port 8000 is already taken (typically an older copy still running —
on Windows a second server could otherwise bind the same port silently and requests would keep going
to the old one). Stop the other copy, or use `python server.py --port 8010`.

`server.py` serves the app **and** exposes `POST /api/field`. The 3D viewport, config editing, and
loading/storing configs work without the backend, but **running a sweep (Simulate A/B) requires the
server** — otherwise the plot area shows *"Field computation requires the backend — run `python
server.py`."*

> Opening `index.html` directly via `file://` gives you the geometry/viewport only; sweeps and
> `?config=` automation need the server (same-origin `http://localhost:8000`).

### Demos

Three ready-to-load configs live in [`demos/`](demos/), each exercising a different capability.
With the backend running, open:

```bash
# 2 anti-parallel magnets — differential sensing; parameters, a parameter (gap) sweep, a diff output
http://localhost:8000/index.html?config=demos/demo1_differential_button.json

# 2 fixtures, 2 DOFs — rotary knob + plunger; named sensors, an atan2 angle output
http://localhost:8000/index.html?config=demos/demo2_rotary_push.json

# 1 fixture, 3 DOFs — tilt-X, tilt-Y and push, showing cross-axis coupling
http://localhost:8000/index.html?config=demos/demo3_joystick_3dof.json
```

See [`demos/README.md`](demos/README.md) for what each one demonstrates and the expected field
values. You can also load them with the sidebar **Load** button instead of the URL.

---

## Interface overview

The app has three main areas:

- **Sidebar (left)** — collapsible sections for parameters, fixtures (each with its own magnets), DOFs, sensors and outputs, plus Load/Store buttons.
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

## Parameters and expressions

The **Parameters** section (top of the sidebar) defines named values — e.g. `outer_d = 6` — each
with an optional description. **Every numeric field** in the sidebar accepts either a number or an
expression that uses them:

```
outer_d/2 + 1        -pitch/2        gap + 0.5        sqrt(a^2 + b^2)
```

- Parameters can use each other, in any order (`gap = magnet_h/2 + 1`). Circular references are
  reported as errors.
- A field holding an expression is shown in **blue**; hover it to see the formula and its value
  (`outer_d/2 + 1 = 4`). A field that can't be evaluated turns **red**, its tooltip gives the reason,
  and the Simulate buttons are disabled with a message naming the field.
- Below each parameter its current value is shown, and which DOF slider sets it, if any.
- Operators `+ - * / ^` (also `**`), parentheses, constant `pi`; functions `sqrt abs sign min max
  hypot round floor ceil exp ln log10`.
- **Trig uses degrees**, like the rest of the app: `sin cos tan` take degrees, `asin acos atan
  atan2(y, x)` return degrees.
- `steps` and `polePairs` must evaluate to whole numbers.
- Parameter names: letters, digits and `_`, not starting with a digit; not a function name, `pi`, or
  `S0`, `S1`… (reserved for sensor values).
- Arrow Up/Down still step a field that holds a plain number (Shift = ×10).

Expressions are evaluated by a small built-in parser, not JavaScript `eval`, so a shared config file
cannot run code. Store saves the formulas as typed.

---

## Fixtures

A fixture is a rigid body that carries a set of magnets. You can define **several independent
fixtures**, each with its own magnets and its own pose. Use **+ Add Fixture** in the sidebar to add
one, the trash icon to remove it, and the name field to label it.

| Field                             | Description                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------- |
| `name`                            | Free-text label shown in the sidebar and in each DOF's fixture checklist        |
| `origin` (x, y, z)                | Position of the fixture origin in the **world frame** (mm)                      |
| `orientation` (ax, ay, az, angle) | Rotation axis (unit vector) and rotation angle (degrees) in the **world frame** |
| `magnets`                         | The list of magnets carried by this fixture (see below)                         |

A fixture moves only with the DOFs that are configured to drive it (see **Degrees of freedom**).
Think of each fixture as a moving part of the device — a button or slider mechanism — that its
magnets are attached to. Different fixtures can be driven by different DOFs, so one device can model,
for example, a slider moved by DOF A alongside a separate rotor moved by DOF B.

---

## Magnets

Each magnet belongs to a fixture and is defined in **that fixture's frame** (i.e., relative to the
fixture, not the world). When the fixture moves, all of its magnets move with it. Magnets can be
cylinders, rectangular blocks (cuboids), rings, or spheres.

| Field                 | Description                                                                                    |
| --------------------- | ---------------------------------------------------------------------------------------------- |
| Field                        | Description                                                                              |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| `Br`                         | Remanence in **mT** (e.g. 1000 mT for a typical N35 neodymium magnet)                    |
| `shape`                      | `cylinder`, `cuboid`, `ring`, or `sphere`                                                |
| `polarization`               | `axial` or `diametric` (cylinder/sphere), or `radial` (ring). Sphere is always diametric. **Not used for `cuboid`.** |
| `polAngle`                   | Transverse polarization azimuth in **degrees** (diametric/radial only)                   |
| `polePairs`                  | Ring radial multipole: number of pole pairs → `2·polePairs` alternating sectors           |
| `poleSplit`                  | Ring radial only: split each sector axially into two equal halves with flipped polarity  |
| `magDir` (x, y, z)           | **Cuboid only** — magnetization direction in the magnet's own frame. Normalized automatically. |
| `position` (x, y, z)         | Center of the magnet in the **fixture frame** (mm)                                       |
| `orientation` (ax, ay, az, angle) | Body rotation in the **fixture frame**: axis vector + angle in **degrees**           |

**Shape-specific dimensions** (mm):

| Shape      | Fields                                                     |
| ---------- | ------------------------------------------------------------ |
| `cylinder` | `diameter`, `height` (axis = magnet-local z)                 |
| `cuboid`   | `sx`, `sy`, `sz` — edge lengths along magnet-local x, y, z   |
| `ring`     | `innerDiameter`, `outerDiameter`, `height`                   |
| `sphere`   | `diameter`                                                   |

### Orientation vs. magnetization

These are two independent things, and both are needed for a rectangular magnet:

- **`orientation`** places the *body* — which way the block's edges point. It uses the same axis+angle
  convention as a fixture's own orientation.
- **The magnetization direction** is separate: for shapes with a symmetry axis it comes from
  `polarization`, and for a cuboid it comes from `magDir`.

**Polarization modes** (cylinder, ring, sphere):

- **axial** — magnetized along the magnet's local +Z axis.
- **diametric** — uniform transverse magnetization (perpendicular to the axis), rotated by `polAngle` about the axis. (Cylinder, sphere — sphere is always diametric.)
- **radial** (ring only) — multipole: the ring is split into `2·polePairs` equal sectors, each uniformly magnetized in its local radial direction with **alternating sign**. `polePairs = 1` is equivalent to a diametric (2-pole) ring; `polePairs = 2` gives one alternating pole per quadrant; etc.
  - **`poleSplit`** (ring radial): each sector is further split axially into a top half and a bottom half, where the bottom half has the opposite polarity. A 2-pole-pair ring with `poleSplit` looks like four curved magnets arranged in a ring.

**Rectangular magnets** use `magDir` instead of a polarization mode. A block has no symmetry axis, so
"axial" and "diametric" have nothing to refer to — and between them they could only ever express the
local +Z direction or the local XY plane, never a diagonal. `magDir` is a free vector in the magnet's
own frame, so `(0,0,1)` is magnetized through the `sz` faces, `(1,0,0)` through the `sx` faces, and
`(1,0,1)` diagonally.

> **Migrating older configs:** magnets used to carry a single `northPole` vector, from which the axis
> was derived. That is enough for a cylinder or sphere, but it leaves the rotation *about* that axis
> undefined — so a rectangular magnet could not be placed. Configs with `northPole` are converted
> automatically on load (using the same rotation the old code derived) and behave identically; a
> cuboid without `magDir` gets one derived from its old `polarization`.

Use **+ Add Magnet** inside a fixture card to add magnets to that fixture, and the trash icon to remove them.

---

## Sensors

Each sensor is a linear Hall effect sensor positioned in the **world frame** (absolute coordinates, independent of fixture motion). The sensor reads the component of the magnetic field along its sensitive axis.

| Field                | Description                                                       |
| -------------------- | ----------------------------------------------------------------- |
| `name` (optional)    | Label for the plot legend, tooltip and CSV; usable in outputs     |
| `position` (x, y, z) | Sensor location in the **world frame** (mm)                       |
| `axis` (x, y, z)     | Sensitive axis unit vector in the **world frame**                 |

The simulation output for each sensor is a single scalar value in mT: the dot product of the total field vector at that point with the sensor axis.

Use **+ Add Sensor** in the sidebar to add sensors.

A sensor **name** can be used in output formulas in place of `S<i>`, provided it is a valid
identifier, unique, and not a parameter name; otherwise it stays a label only (the field is outlined
in amber and its tooltip says why). Names make formulas robust to renumbering — and when a sensor is
removed, `S<i>` references in outputs are renumbered automatically (references to the removed sensor
become `S<i>_removed`, which shows as an error rather than silently reading another sensor).

---

## Outputs

An **output** is a formula of the sensor readings, plotted and exported alongside them — for
example a differential signal `S0 - S1`, a magnitude `hypot(hx, hy)` or an angle `atan2(hy, hx)`.

| Field            | Description                                                                        |
| ---------------- | ---------------------------------------------------------------------------------- |
| `name`           | Legend label and CSV column (`out_<name>`)                                          |
| `expr`           | Formula: `S0`, `S1`… or sensor names (mT), parameters, and the functions above      |
| `unit`           | Shown in the legend and on the right-hand axis                                      |
| `yaxis`          | `left` = the mT axis shared with the sensors; `right` = a secondary axis           |
| `unwrap`         | Removes ±360° jumps, so an `atan2` angle plots as one continuous line              |
| `dofs`           | Which DOF sweeps show / export this output (indices; ticked as **Show in sweeps**) |

Outputs are dashed lines. They are computed from the finished sweep, so editing a formula, a name,
or the sweep selection redraws the plots **without** re-running the simulation. A step where the
formula is undefined (e.g. `sqrt` of a negative) is left as a gap in the plot and empty in the CSV.
A new output is shown in every current sweep, and a newly added DOF shows every existing output —
untick the sweeps where a formula isn't meaningful (an angle readout in a push sweep, say).

---

## Degrees of freedom (DOFs)

DOFs describe how the fixtures can move. The app starts with **two** DOFs (A and B); use **+ Add
DOF** to add a third and fourth (**up to 4**, labelled A–D), and the ✕ on a DOF section to remove it
(down to a minimum of one). Each DOF gets its own slider in the viewport and its own panel in the
bottom plot strip, which divides into one column per DOF.

During a sweep, the swept DOF is varied across its full range while **every other DOF is held at its
current slider step**. The DOF sliders control the displayed pose.

Each DOF drives a **selectable subset of fixtures**. Each DOF section has a **Drives fixtures**
checklist — one checkbox per fixture. A DOF only moves the fixtures it is checked for; unchecked
fixtures stay put while that DOF is swept. A newly added fixture is checked for **all** existing DOFs
by default, and a newly added DOF drives **all** existing fixtures by default. In a config file this
is stored as a `fixtures` array of fixture indices on each DOF (e.g. `"fixtures": [0]`).

Each DOF has five types:

| Type                | Description                                                               |
| ------------------- | ------------------------------------------------------------------------- |
| `translation`       | Translates the fixture along a direction vector, in the **fixture frame** |
| `rotation`          | Rotates the fixture around an axis in the **fixture frame**               |
| `world-translation` | Translates the fixture along a direction vector in the **world frame**    |
| `world-rotation`    | Rotates the fixture around an axis in the **world frame**                 |
| `parameter`         | Sets a **parameter** (`param`) — see below                                |

### Parameter DOFs

A `parameter` DOF moves nothing directly: its slider sets the value of one parameter, and everything
defined through that parameter follows — magnet sizes, Br, positions, even sensor positions. Sweeping
it answers design questions such as *how does the signal change with the air gap or the magnet
diameter?* Its `from`/`to`/`steps` give the parameter's range; direction and fixture fields are not
used. While a DOF drives a parameter, the slider value replaces the parameter's own value (the
Parameters section says *set by DOF B slider*). Two DOFs may not drive the same parameter.

Every DOF's `from`, `to` and `steps` are evaluated with the parameters' **own** values, never with a
value another slider is setting, so a slider's range doesn't move while you drag a different one.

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
4. Click **Export CSV** to download the results. Columns: `step_index`, `phys_value`, then one per
   sensor — `sensor_0_mT`, or `sensor_0_<name>_mT` for a named sensor — then one per output shown in
   that sweep (`out_<name>`). Configs without names or outputs produce exactly the old columns.

**When you change something, plots are dimmed rather than cleared.** The last result stays visible
but faded, with *outdated* in its title, and Export is disabled until you simulate again (the CSV
would no longer match the config). Tick **persistence** in a plot's toolbar to keep earlier results
behind new sweeps, like an oscilloscope's persistence: each new sweep is drawn on top and older ones
fade further (the last 8 are kept). Dimmed traces keep their colours but have no legend entry and no
hover values. Unticking it clears the history. A typical use: tick persistence, then change a
parameter and re-simulate a few times to compare the variants in one plot.

**To see a plot larger**, click **⤢** at the right of its toolbar. It opens over about 90 % of the
window, with bigger text and Plotly's toolbar (box zoom, pan, reset axes, download as PNG). Close it
with **✕**, **Esc**, or a click outside the frame. It follows the panel: a config change or a new
sweep updates it as well. Zooming inside it does not affect the small panel.

---

## Config files

### Loading a config

Click **Load** in the sidebar toolbar and select a `.json` file. The app ships with `default_config.json` as a starting point.

### Saving a config

Click **Store** to download the current configuration as `magnet_sim_config.json`.

### Config file format

```json
{
  "params": [
    { "name": "gap", "value": 10, "description": "Magnet to sensor plane (mm)" }
  ],
  "fixtures": [
    {
      "name": "Fixture 0",
      "origin": { "x": 0, "y": 0, "z": 0 },
      "orientation": { "ax": 0, "ay": 1, "az": 0, "angle": 0 },
      "magnets": [
        {
          "Br": 1000,
          "shape": "cylinder",
          "polarization": "axial",
          "diameter": 5,
          "height": 3,
          "position": { "x": 0, "y": 0, "z": 0 },
          "orientation": { "ax": 0, "ay": 1, "az": 0, "angle": 0 }
        },
        {
          "Br": 1320,
          "shape": "cuboid",
          "sx": 10, "sy": 6, "sz": 2,
          "magDir": { "x": 0, "y": 0, "z": 1 },
          "position": { "x": 12, "y": 0, "z": 0 },
          "orientation": { "ax": 0, "ay": 0, "az": 1, "angle": 30 }
        }
      ]
    }
  ],
  "sensors": [
    {
      "name": "hz",
      "position": { "x": 0, "y": 0, "z": "gap" },
      "axis": { "x": 0, "y": 0, "z": 1 }
    }
  ],
  "dofs": [
    {
      "type": "translation",
      "px": 0, "py": 0, "pz": 0,
      "x": 0, "y": 0, "z": 1,
      "from": 0, "to": 10, "steps": 20,
      "fixtures": [0]
    },
    {
      "type": "rotation",
      "px": 0, "py": 0, "pz": 0,
      "x": 0, "y": 0, "z": 1,
      "from": 0, "to": 90, "steps": 20,
      "fixtures": [0]
    },
    {
      "type": "parameter",
      "param": "gap",
      "from": 6, "to": 14, "steps": 8
    }
  ],
  "outputs": [
    { "name": "hz_x2", "expr": "2 * hz", "unit": "mT", "yaxis": "left", "unwrap": false, "dofs": [0, 2] }
  ]
}
```

Required top-level keys: `fixtures`, `sensors`, and `dofs` (a 1–4 element array). Each DOF's
`fixtures` array lists the indices of the fixtures it drives; if omitted, the DOF defaults to driving
**all** fixtures.

**Backward compatibility:** older configs are migrated automatically on load:

- A single-fixture config — one top-level `fixture` object plus a flat `magnets` array — is wrapped
  into a one-element `fixtures` array.
- The legacy two-DOF keys `dofA` / `dofB` are collapsed into the `dofs` array (`[dofA, dofB]`).
- DOFs without a `fixtures` array default to driving all fixtures, and magnet entries missing
  `shape`/`polarization`/dimension fields are normalized to an axial cylinder.
- A magnet's legacy `northPole` vector is converted to an `orientation` (axis + angle) using the same
  minimal rotation the old code derived from it, so the geometry and field are unchanged. A `cuboid`
  without `magDir` gets its magnetization direction derived from its old `polarization`/`polAngle`.

- `params`, `outputs` and sensor `name`s are optional; configs without them load and behave exactly
  as before. An output without `dofs` is shown in every sweep.

So configs from any earlier version continue to load unchanged. (The reverse is not true: a config
that uses expressions cannot be opened by an older copy of the app.)

---

## URL parameter automation

You can drive the app entirely from URL parameters — useful for scripted batch runs or repeatable exports.

| Parameter       | Values                         | Effect                                         |
| --------------- | ------------------------------ | ---------------------------------------------- |
| `config`        | relative file path             | Fetch and load a JSON config file on page load |
| `stepA`…`stepD` | integer (0 … that DOF.steps)   | Set the slider for DOF A/B/C/D to this step    |
| `simulate`      | letters, e.g. `A`, `AB`, `ABC` | Run the specified sweep(s) automatically       |
| `export`        | letters, e.g. `A`, `AB`, `ABC` | Download CSV(s) after simulation               |
| `param.<name>`  | number or expression           | Override a parameter of the loaded config      |

Letters map to DOFs by position: `A` → first DOF, `B` → second, `C` → third, `D` → fourth. Letters
beyond the number of configured DOFs are ignored.

Parameters are processed in order: config load → parameter overrides → set sliders → simulate →
export. `param.<name>` lets one config be batch-run as many design variants, e.g.
`?config=demos/demo1_differential_button.json&param.pitch=12&simulate=A&export=A`; an unknown name
is ignored with a console warning. A parameter that a DOF slider drives takes the slider's value.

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

All 30 checks print `[PASS]` or `[FAIL]` and the script exits non-zero on any failure.

---

## License

Released under the [MIT License](LICENSE): free to use, copy, modify and redistribute, including
commercially, as long as the copyright notice and license text are kept.
