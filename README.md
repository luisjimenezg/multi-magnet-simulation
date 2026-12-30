# Multi-Magnet Simulation

A single-file browser app for simulating the magnetic field produced by an array of magnets (cylinder, cuboid, ring, or sphere) at a set of linear Hall effect sensors. The intended use case is designing a device that encodes a mechanical button position as a detectable magnetic field pattern.

---

## Quick start

The field is computed with [Magpylib](https://magpylib.readthedocs.io) (analytic solutions for
cylinder, rectangular (cuboid), ring, and sphere magnets with axial, diametric, radial-multipole,
and — for cuboids — free-direction magnetization). The browser handles the UI, the 3D viewport, and
pose interpolation. The same physics module, [`field_core.py`](field_core.py), runs in one of two
places:

| | **Web version** | **Local version** |
| --- | --- | --- |
| How | Open the published page | Download, then start `start_server.bat` / `start_server.sh` |
| Calculation engine | In your browser: Python compiled to WebAssembly ([Pyodide](https://pyodide.org)), in a Web Worker | Native Python: `server.py` on your computer |
| Speed | 1.4–2.8× slower than native for the compute (fine for typical sweeps) | Fastest |
| Start-up | ~6 s the first time the engine is needed (loaded in the background) | Immediate |
| Needs | A browser | Python 3.11+ |

The app picks the engine by itself: if the page comes from a local `server.py` (it answers
`GET /api/health`), sweeps go to it; otherwise the in-browser engine loads. The sidebar shows which
one is active (*⚙ Engine: …*); `?engine=browser` or `?engine=server` forces one. Results are
identical either way (verified to ≤ 1e-8 mT — see [`experiments/`](experiments/)).

### Privacy: your designs stay on your computer

Both versions compute everything on the user's own computer. Configurations, results and exports
are never uploaded — **Load** reads the file locally, **Save** and **Export CSV** save to disk.
Each browser tab keeps a working copy of its design in its own `sessionStorage` (inside the browser,
that tab only) so a reload doesn't lose it.
The published site has no analytics or cookies, and its Content-Security-Policy
([`_headers`](_headers), also applied by `server.py` locally) lets the page connect only to its own
site and to jsDelivr (the CDN serving Three.js, Plotly, Pico CSS and Pyodide). The host and the CDN
see a visitor's IP address and which files are downloaded, never the design. Click the 🔒 line in
the sidebar for the in-app version of this statement.

URL parameters in the query string (`?param.gap=3`) reach the host's request logs like any URL; put
them after `#` instead (`index.html#config=…&param.gap=3`), which browsers never send.

### Run the local version

**Windows:** double-click **`start_server.bat`**. **macOS / Linux:** run `sh start_server.sh`.

The first start creates a private Python environment in `.venv` and installs the dependencies
(about a minute); later starts are immediate, and it reinstalls only when `requirements.txt`
changes. The script then starts the server and opens `http://localhost:8000/index.html`. Close the
window (or Ctrl+C) to stop it. Set `MAGNETSIM_NO_BROWSER=1` to start without opening a browser.

Manually:

```bash
pip install -r requirements.txt
python server.py            # then open http://localhost:8000/index.html
```

`server.py` refuses to start if port 8000 is already taken (typically an older copy still running —
on Windows a second server could otherwise bind the same port silently and requests would keep going
to the old one). Stop the other copy, or use `python server.py --port 8010`.

> Opening `index.html` directly via `file://` gives you the geometry/viewport only: browsers don't
> allow the in-browser engine or `?config=` there. Use the start script, or the web version.

### Publish the web version (Cloudflare Pages)

The web version is static — no server code runs online. [`build_site.py`](build_site.py) copies an
explicit allow-list into `site/`: `index.html`, `sim_core.js`, `help.html`, `field_core.py`, `field_worker.js`, the pinned
Magpylib wheel in `vendor/`, `default_config.json`, `demos/*.json`, `_headers`, `LICENSE`,
`THIRD_PARTY_NOTICES.md`, plus a `404.html`. Nothing else in the repository (local configs,
exports, notes, tooling) is published.

In Cloudflare Pages: *Create a project → Connect to Git* → this repository, framework preset
*None*, **build command** `python build_site.py`, **build output directory** `site`. Every push
redeploys. The free plan is enough (static files only; no Workers or Functions are used).

To try the static site locally: `python build_site.py`, then `python -m http.server 8020 --directory site`
and open `http://localhost:8020` — it has no `/api/health`, so the in-browser engine is used.

Pinned for the web engine (in `field_worker.js`): Pyodide 0.29.3 and Magpylib 5.2.3. Magpylib ≥ 5.2.2
declares `scipy>=1.17` while every Pyodide release ships SciPy 1.14, so the wheel is unpacked
directly rather than installed with `micropip`; results were verified identical. Re-run the
benchmark in `experiments/` before changing either version.

### Download links

The app's 🔒 dialog links to the source code and to `…/releases/latest` for the local version.
Publish a GitHub release (its automatic *Source code (zip)* is the download) whenever you want the
local version updated.

### Demos

Three ready-to-load configs live in [`demos/`](demos/), each exercising a different capability.
With the local server running, open (or use the same paths on the web version):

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

- **Sidebar (left)** — collapsible sections for parameters, fixtures (each with its own magnets), DOFs, sensors and outputs, plus Load / Save / Save as… buttons, **?** (Help), the theme button and, last, a collapsed *Advanced: JSON* editor. Under them, the active calculation engine and the 🔒 privacy line (both open an *About* dialog with the privacy details, the source code and the local-version download). Drag its right edge to resize it (double-click resets).
- **3D viewport (top right)** — interactive Three.js scene showing magnets (red=north, blue=south) and sensors (arrow + ring). Drag to orbit, scroll to zoom.
- **Plot strip (bottom right)** — one Plotly chart per DOF showing the sensor readings across a sweep. Drag the horizontal divider to resize.

**Field at the sensors** — while a DOF slider is hovered or moved, each sensor shows its reading at the current slider positions as a solid
arrow along its sensitive axis (backwards = negative), over a translucent arrow for its range in the
sweeps run so far. All sensors share one scale; hover one to read its value. The checkbox at the top
right of the 3D view switches the arrows off.

**Guides** — while a position, axis or direction field has focus, the 3D view draws what it refers to
(dashed, violet, on top of the magnets): fixture origin + local axes, magnet outline / centre / rotation
axis and angle / magnetization arrow, sensor position and axis. A DOF's fields, or hovering / dragging its
slider, show the rotation axis with the range arc and current angle, and each driven magnet's path over
the range. All are placed with the simulation's own transforms at the current slider positions, so
fixture-frame values follow their fixture and world values stay fixed.

**Theme** — the round button next to **?** cycles *automatic* ◐ (follows the system's light/dark
setting), *light* ☀ and *dark* ☾; the 3D view and the plots follow it. The theme and the sidebar width
are display preferences kept in the browser's `localStorage`, not in design files.

**Help** — the **?** next to the file buttons opens a help window over the app (close it with ✕, Esc, a
click outside, or the browser's **Back** button) with a guided start, worked examples for every section and troubleshooting tips.
Each sidebar section title, and the enlarged plot view, has its own small **?** that opens the help at
that topic. The same content is the standalone page [`help.html`](help.html) (*Open in a new tab*).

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
- Typographic signs from pasted text (`−` minus, `– —` dashes, `× · ÷`, `π`, `² ³`, full-width
  brackets, zero-width spaces) are read as their plain equivalents; pasting into a field replaces
  them. Any other unusual character is an error naming its code point.
- **Trig uses degrees**, like the rest of the app: `sin cos tan` take degrees, `asin acos atan
  atan2(y, x)` return degrees.
- `steps` and `polePairs` must evaluate to whole numbers.
- Parameter names: letters, digits and `_`, not starting with a digit; not a function name, `pi`, or
  `S0`, `S1`… (reserved for sensor values), nor `dofA`…`dofD` (reserved for DOF values).
- Arrow Up/Down still step a field that holds a plain number (Shift = ×10).

Expressions are evaluated by a small built-in parser, not JavaScript `eval`, so a shared config file
cannot run code. Save keeps the formulas as typed.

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
| `name`           | Legend label, CSV column (`out_<name>`), and the name other outputs use for it      |
| `expr`           | Formula: `S0`, `S1`… or sensor names (mT), parameters, `dofA`…`dofD`, other outputs, and the functions above |
| `unit`           | Shown in the legend and on the right-hand axis                                      |
| `yaxis`          | `left` = the mT axis shared with the sensors; `right` = a secondary axis           |
| `unwrap`         | Removes ±360° jumps, so an `atan2` angle plots as one continuous line              |
| `calibrate`      | Optional: `{dof, degree, odd, frozen}` turns the output into a position estimate (see below) |
| `dofs`           | Which DOF sweeps show / export this output (indices; ticked as **Show in sweeps**) |

**Calibration** (*Calibrate to DOF …* on an output) fits a polynomial from the formula's value to the DOF's
real position after each sweep of that DOF. The output becomes the estimated position, and its
coefficients and largest error are shown under it. **Freeze** keeps the coefficients, to see how the error
grows when the design changes.

Outputs are dashed lines. They are computed from the finished sweep, so editing a formula, a name,
or the sweep selection redraws the plots **without** re-running the simulation. A step where the
formula is undefined (e.g. `sqrt` of a negative) is left as a gap in the plot and empty in the CSV.
A new output is shown in every current sweep, and a newly added DOF shows every existing output —
untick the sweeps where a formula isn't meaningful (an angle readout in a push sweep, say).

`dofA`, `dofB`… are the DOF values at each step: the swept DOF runs through its range, the others
keep the value of their slider. They are in mm or degrees, or the parameter's value for a parameter
DOF. For example, `atan2(hy, hx) - dofA` is the error of an angle readout against the true rotation.
When a DOF is removed, the later letters move down in every formula (`dofC` → `dofB`), and a
reference to the removed one becomes an error (`dofB_removed`).

**An output can use other outputs** by name, so a long formula can be split into steps:

| name    | expression                          | unit |
| ------- | ----------------------------------- | ---- |
| `psi`   | `atan2(SB_X - SA_X, SB_Y - SA_Y)`   | °    |
| `theta` | `a1*psi + a3*psi^3`                 | °    |

(`a1`, `a3` are parameters.) The order of the outputs in the list doesn't matter, and the value used
is the other output's final one — after **unwrap** if that output has it ticked. An output used by
another is computed even in sweeps where it isn't shown, so you can untick an intermediate step to
keep it out of the plot and the CSV. A circular use (`psi` using `theta` using `psi`) is shown as an
error on those formulas. To be usable this way an output name must follow the parameter-name rules
and not repeat a parameter, a sensor name or another output; otherwise it stays a plain label and its
field turns amber. The line under the Outputs section lists every name a formula can use.

---

## Studies: comparing variants

The **Study** tab (above the 3D view) repeats one DOF sweep for every combination of some parameter
values and reduces each sweep to a few numbers, e.g. "largest readout error for magnet distances 8 to
12 mm". It is optional: a design without a study is saved exactly as before.

- **Vary**: parameters and values: `6, 8, 10`, `8:12` (step 1) or `8:12:0.5`.
- **Sweep**: the DOF to sweep, and optionally another DOF across which the worst result is kept.
- **Measure**: formulas giving one number per sweep, with an optional pass/fail limit. An add form
  writes them (what to measure, of which signal), each one is explained in words for the open design,
  and a clickable list shows every function and name. Functions:
  - values: `mean` (or `average`) `min max maxabs span rms std`
  - accuracy: `fiterror(x, y, n)`, `oddfiterror(x, y, n)`, `fitcoef(x, y, n, k)`, `oddfitcoef(x, y, n, k)`:
    polynomial fits, redone for every variant
  - robustness: `noise(x, mT)`, `stray(x, mT)`: error of x from sensor noise / a uniform outside field
  - shape: `monotonic minslope maxslope`
  - positions: `at(x, position)`, `crossing(x, level)`, `posmin posmax`

Results are a sortable table, a line plot or heatmap, and a CSV. **Use** puts a variant into the design.
The setup is stored in the config as `study`; the in-app help explains each function.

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

Each DOF can also have an optional **Name** (up to 60 characters, e.g. *Dial rotation*; stored as
`"name"` — files saved while it was called *Description* (`"description"`) are converted on load). It
becomes the DOF's section title, with the type under it, and is shown next to its slider label; hover
the label, the section title or the **Simulate** button to read it in full. Editing it does not clear
the plots.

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

**The slider position is marked in the plots** while a DOF slider is hovered or moved, or the mouse is
over the plot, by a vertical line, with a dot on each curve and the
values next to the legend. Drag the line or click in the plot to move the slider. If another DOF has
moved since the sweep, the line is dashed and has no values, because the curves no longer describe the
position shown.

**When you change something, plots are dimmed rather than cleared.** The last result stays visible
but faded, with *outdated* in its title, and Export is disabled until you simulate again (the CSV
would no longer match the config). Tick **persistence** in a plot's toolbar to keep earlier results
behind new sweeps, like an oscilloscope's persistence: each new sweep is drawn on top and older ones
fade further (the last 8 are kept). Dimmed traces keep their colours but have no legend entry and no
hover values. Unticking it clears the history. A typical use: tick persistence, then change a
parameter and re-simulate a few times to compare the variants in one plot.

**To see a plot larger**, click **⤢** at the right of its toolbar. It opens over about 90 % of the
window, with bigger text and Plotly's toolbar (box zoom, pan, reset axes, download as PNG). Close it
with **✕**, **Esc**, a click outside the frame, or the browser's **Back** button (which closes the
help, About and enlarged-plot windows rather than leaving the app). It follows the panel: a config change or a new
sweep updates it as well. Zooming inside it does not affect the small panel. The checkboxes above the
plot (or a click on a legend entry) hide or show each signal in this view only — its dimmed earlier
results too — and the axes rescale to what is visible; they all come back each time the view is
opened.

---

## Config files

### Loading a config

Click **Load** in the sidebar toolbar and select a `.json` file. The app ships with `default_config.json` as a starting point.

### Saving a config

**Load** (Ctrl+O) opens a design file; **Save** (Ctrl+S) and **Save as…** (Ctrl+Shift+S) write one.
In Chrome and Edge (File System Access API) Load and Save as… use the system dialogs and Save writes
back to the same file in place; Firefox and Safari can't write files from a page, so there Save / Save
as… ask for a name (default: the loaded file's name, else `magnet_sim_config.json`) and download it.
**Export CSV** also uses the Save dialog in Chrome/Edge. The current file name is shown under the
buttons and in the tab title.

**Advanced: JSON** — the last sidebar section (collapsed) shows the design as JSON and follows the form
while untouched. Edits apply on **Apply** / Ctrl+Enter through the same path as Load; it's checked as you
type (syntax errors with line/column, structure errors that block Apply, and formula errors named like
the form, which don't). Format and Revert buttons; pending edits survive form changes with a note.

### Unsaved work

A **●** on **Save** (and in the tab title) marks changes since the design was last saved, loaded or
opened from a link; it clears only once the file was actually written.
Each browser tab keeps a working copy of its design (and slider positions) in `sessionStorage`, so
**Reload**, **Back** then **Forward**, or reopening a closed tab restores it — even when the page was
opened with `?config=` (the working copy wins over the link on a reload). Tabs are independent. With
unsaved changes, leaving the page shows the browser's *Leave site?* confirmation. The copy disappears
when the tab is closed for good, so **Save** remains the way to keep a design. Results are not kept:
simulate again after a reload.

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
| `engine`        | `browser` or `server`          | Force the calculation engine (default: auto)   |

All of them may also be given after `#` instead of `?` (both are read; `#` is never sent to the
server, so it keeps design values out of the host's logs).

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

> **Note:** these parameters need the app served over HTTP (the local server or the web version), not `file://`: `?config=` has to fetch the JSON and sweeps need a calculation engine. A warning is printed to the browser console if `?config=` is used under `file://`. `automate_export.py` uses the local server.

---

## Batch export with `automate_export.py`

`automate_export.py` generates many CSV files in one run, without any manual interaction: plain sweeps, or the [studies](#studies-comparing-variants) saved in your designs.

### Requirements

```bash
pip install -r requirements-automation.txt   # the local version's requirements + playwright
playwright install chromium
```

### How it works

1. Reads each config file and checks the batch first: DOF letters that don't exist, unknown
   parameter names, and parameters a DOF slider already drives are errors (nothing runs);
   out-of-range steps are warnings (the app clamps them).
2. Starts **its own** `server.py` on a free port (waits until it answers) — so an already-running
   copy, possibly older, is never used by accident.
3. Opens the app once in headless Chromium (Playwright) and runs its simulation code
   (`sim_core.js`) for every job, several at a time. The CSVs are the same as the app's own.
4. Saves each CSV to `exports/` and updates `exports/manifest.csv`, then stops the server. A job
   that produced no CSV prints the app's reason (e.g. an expression error) and the script exits
   with code 1.

### Option 1 — settings in the file (same as before)

Edit the constants at the top of `automate_export.py` and run `python automate_export.py`:

| Constant             | Default                      | Description                                                                 |
| -------------------- | ---------------------------- | --------------------------------------------------------------------------- |
| `CONFIGS`            | `["default_config.json"]`    | Config files to process (paths relative to the project folder)              |
| `SWEEP_A_B_FIXED`    | `range(13)` — steps 0 … 12   | Sweep DOF A; B is held at each of these step indices (`[]` = no A sweeps)   |
| `SWEEP_B_A_FIXED`    | `[0, 5, 10, 15, 20]`         | Sweep DOF B; A is held at each of these step indices (`[]` = no B sweeps)   |
| `PARAM_VARIANTS`     | `{}`                         | e.g. `{"gap": [6, 8, 10], "pitch": [12, 14]}`: every job runs once per combination |
| `DOWNLOAD_TIMEOUT_S` | `60`                         | Longest wait for one calculation request, in seconds                        |
| `PARALLEL_PAGES`     | `4`                          | Jobs run at the same time                                                   |

### Option 2 — command line (no file editing)

```bash
# sweep A with B held at steps 0..8, once per gap value
python automate_export.py my_design.json --sweep A --hold B=0:8 --param gap=6,8,10

# two parameters -> every combination; sweep both A and B
python automate_export.py my_design.json --sweep AB --hold A=0,20 --hold B=0:12:4 --param pitch=12:16:2 --param gap=5,7

# the studies saved in two designs
python automate_export.py design_a.json design_b.json --study

# list the jobs (and run the checks) without running anything
python automate_export.py my_design.json --sweep A --param gap=6,8 --dry-run
```

| Option | Meaning |
| --- | --- |
| `CONFIG …` | one or more config files (inside the project folder) |
| `--sweep A` | DOF letter(s) to sweep: `A`, `AB`, `ABC` … (default `A`) |
| `--study` | run the study saved in each config (Study tab) instead of plain sweeps; one CSV per config, one line per variant. `--hold` and `--param` still apply to whatever the study doesn't move or vary itself |
| `--hold B=0:12` | hold DOF B at each of these steps (repeatable). A DOF that is neither swept nor held stays at the config's saved slider position |
| `--param gap=6,8,10` | run once per value (repeatable → every combination). Values may be expressions, e.g. `--param "pitch=2*gap"` |
| `--out DIR` | output folder (default `exports/`) |
| `--parallel N`, `--timeout S`, `--port P` | jobs at a time (4), longest wait for one calculation request in seconds (60), server port (a free one) |
| `--dry-run` | print the jobs and checks only |

Value lists: `6,8,10`, or an inclusive range `0:12`, or with a step `0:12:3` / `1.5:3:0.5`.

A parameter that a DOF slider drives (a *parameter DOF*) can't be overridden — vary it with
`--hold` on that DOF, or sweep that DOF.

Progress is printed as each file is saved:

```
Starting server.py on port 59757 ...
[1/39] sweep A | my_design.json | B=0 | gap=6 ... saved -> my_design_dofA_Bstep0_gap6.csv
...
Done in 3.1 s: 39/39 CSV file(s) in .../exports  (index: manifest.csv)
```

### Output files

```
exports/<config_stem>_dof<swept>[_<held>step<N> …][_<param><value> …].csv
```

- `my_design_dofA_Bstep3.csv` — DOF A swept, B held at step 3 (same names as before when no
  parameters vary, so existing spreadsheets keep working)
- `my_design_study.csv`: the results table of the design's saved study (`--study`)
- `my_design_dofB_Astep20_gap8_pitch14.csv` — DOF B swept, A at step 20, `gap = 8`, `pitch = 14`

`exports/manifest.csv` lists every file with its config, swept DOF, held steps and parameter
values (one row per file; rows from earlier runs are kept), handy for loading a whole batch into a
spreadsheet or script.

Each CSV has the same columns as a manual export: `step_index`, `phys_value`, `sensor_0_mT`, `sensor_1_mT`, …

---

## Backend tests

`test_backend.py` verifies that `build_sources` (in `field_core.py`, re-exported by `server.py`) correctly maps each shape and polarization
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
python test_backend.py       # physics
python test_app.py           # the app in a headless browser (needs requirements-automation.txt)
```

Every check prints `[PASS]` or `[FAIL]` and each script exits non-zero on any failure.

---

## License

Released under the [MIT License](LICENSE): free to use, copy, modify and redistribute, including
commercially, as long as the copyright notice and license text are kept.
