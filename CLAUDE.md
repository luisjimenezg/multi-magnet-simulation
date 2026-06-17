# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

A browser app (`index.html`) that simulates the magnetic field produced by an array of magnets (cylinder, cuboid, ring, or sphere) at a set of linear Hall effect sensors. The use case is designing a device that encodes a mechanical button position as a detectable magnetic field pattern. Field computation runs on a Python backend (`server.py`) using Magpylib; the browser owns the UI, the 3D viewport, and pose interpolation.

## Running

```bash
pip install -r requirements.txt
python server.py        # serves the app + POST /api/field on http://localhost:8000
```

Open `http://localhost:8000/index.html`. The viewport and config editing work from `file://` too, but **sweeps require the backend** (they call `/api/field`). `default_config.json` ships alongside and loads via the **Load** button or `?config=`.

## Architecture

The frontend lives in one `index.html` file with inline `<style>` and `<script>` blocks (script tag is `type="module"` for Three.js ES module imports); CDN libraries only, no frontend build step. **Field physics lives in `server.py`** (Flask + Magpylib): the browser computes per-step magnet world poses (Three.js) and POSTs them with the sensors to `/api/field`, which returns the field projected onto each sensor axis. The in-browser `bCylinder`/`fieldAtPoint`/`computeSensors` are retained as the **original cylinder reference** and are **not called at runtime** (backend physics is covered by `test_backend.py`).

### File structure inside index.html

Sections in order:
1. `<style>` — full CSS (layout, sidebar, slider overlay)
2. `<script type="module">` containing sections:
   - **Configuration state** — `state` object, `defaultMagnet/Sensor/DOF()` factories, `normalizeMagnet`
   - **Magnetic field math (reference / validation only)** — `bCylinder`, `magnetLocalToFixture`, `fieldAtPoint`, `computeSensors` (not called at runtime; runtime uses the backend). `magnetLocalToFixture` is still used to build poses.
   - **Quaternion / rotation math** — (stub, Three.js handles this)
   - **Simulation engine** — `magnetDims`, `magnetWorldPose`, async `sweepDOF` (builds payload, POSTs `/api/field`)
   - **Config file I/O** — `storeConfig`, `loadConfig`
   - **UI — sidebar form rendering** — `renderSidebar`, `buildFixtureSection`, `buildMagnetsSection`, `buildDOFSection`, `buildSensorsSection`, `attachSidebarListeners`
   - **UI — DOF sliders** — `syncSliders`, slider input listeners
   - **UI — simulate buttons and CSV export** — (stub)
   - **Three.js scene** — `initThreeScene`, `resizeRenderer`, `makeMagnetMesh`, `makeSensorMesh`, `dofOffsetMatrix`, `fixtureWorldMatrix`, `rebuildScene`, `applyFixturePose`, `animate`
   - **Plotly charts** — (stub)
   - **Bootstrap / init**

### Core domains

**Configuration** — User-editable parameters for:
- Magnets (flat object): `Br` (mT), `shape` (`cylinder`/`cuboid`/`ring`/`sphere`), `polarization` (`axial`/`diametric` for cyl/cuboid/sphere, `axial`/`radial` for ring), `polAngle` (deg), `polePairs` (int, ring radial), `poleSplit` (bool, ring radial — splits each sector axially into two halves with flipped polarity), shape dims (`diameter`/`height`, or `sx`/`sy`/`sz`, or `innerDiameter`/`outerDiameter`/`height`, or `diameter` alone for sphere), `position {x,y,z}` and `northPole {x,y,z}` (axis = local +Z) in fixture frame. `normalizeMagnet` backfills missing fields so old configs load as axial cylinders.
- Fixture: `origin {x,y,z}` and `orientation {ax,ay,az,angle}` (axis + degrees), both in world frame
- DOFs: two independent degrees of freedom (A and B), each a flat object:
  ```js
  // Translation
  { type: 'translation'|'world-translation', px,py,pz, x,y,z, from, to, steps }
  // Rotation
  { type: 'rotation'|'world-rotation', px,py,pz, x,y,z, from, to, steps }
  ```
  `px/py/pz` = axis position (used only for rotation); `x/y/z` = direction/axis; `from/to` = range (mm or deg); `steps` = integer.
- Sensors: `position {x,y,z}` and `axis {x,y,z}` sensitive-axis unit vector, both in world frame

**Pose interpolation** — `dofOffsetMatrix(dof, step)` returns a Matrix4. At step *i*: `val = lerp(from, to, i/steps)`.
- Translation: translate by `val` along direction vector
- Rotation: Rodrigues T₂·R·T₁ around axis through `(px,py,pz)` by `val` degrees

`fixtureWorldMatrix(stepA, stepB)` composes: `result = base * localChain`, then world DOFs are pre-multiplied.
- Local DOFs: post-multiply the base (`result = base * mA * mB`)
- World DOFs: pre-multiply the result (`result = mA/mB * base * localChain`)
- `type.startsWith('world-')` identifies world DOFs; `type.includes('rotation')` identifies rotation DOFs

**Magnetic field computation (backend, `server.py`)** — `POST /api/field` builds Magpylib sources from posed magnets and returns the field projected onto each sensor axis. `build_sources(mag)` maps shape+polarization to Magpylib magnets in the magnet **local frame** (local +Z = axis), then sets each source's `position`/`orientation` to the per-step world pose path:
- axial polarization → `(0,0,Br)`; diametric → `Br·(cos polAngle, sin polAngle, 0)`
- cylinder → `magpy.magnet.Cylinder`; cuboid → `Cuboid`; ring → `CylinderSegment`; sphere → `Sphere` (always diametric)
- ring radial → `2·polePairs` `CylinderSegment` sectors, each polarized radially with alternating sign (`polePairs=1` ≡ diametric 2-pole ring); `polAngle` applied as a rigid Z-spin on the world orientation (not per-sector rotation) to keep sectors in unspun frame
- ring radial `poleSplit` → each sector becomes **two** `CylinderSegment` sources (height h/2), one at local +h/4 (original polarity) and one at local −h/4 (flipped polarity); offsets rotated into world space via `rot.apply(local_off)` before adding to world position
- `build_sources` returns a flat list; internally uses `pieces = [(src, local_offset), …]` to track per-source local Z offsets; non-zero only for poleSplit halves
- Units: mT in → mT out (field is linear in polarization, scale-invariant in length — no conversion factor). v5 `polarization=` / v4 `magnetization=` fallback.
- One `Collection`, `getB(observers)` over the path → shape `(nSteps, nSensors, 3)`, projected per sensor.

The retained in-browser `bCylinder`/`fieldAtPoint`/`computeSensors` are the original cylinder reference (validation only, not called at runtime). `test_backend.py` tests `server.build_sources` using analytic properties (symmetry, equivalences, falloff exponents) — not against `bCylinder`, since Magpylib is now the runtime and any such comparison would be circular.

**3D visualization** — Three.js r170 via ES module importmap. Z-up convention (`camera.up = (0,0,1)`). Camera starts at `(30,-40,25)`. Grid lies in XY plane (`GridHelper` rotated `PI/2` around X). Corner axes gizmo rendered via scissor test in bottom-left 120×120 px with `axesScene`/`axesCamera`. `makeMagnetMesh` renders:
- cylinder → `CylinderGeometry` (rotateX PI/2 so axis is +Z); cuboid → `BoxGeometry`; ring axial → `ExtrudeGeometry` of holed `Shape`; sphere → `SphereGeometry`
- All non-radial shapes use `paintPoles(geom, dir)` + `matPole` (vertex colors): hard per-triangle coloring by sign of `centroid · magnetization_dir`; dir = +Z for axial, transverse for diametric/sphere
- Ring radial → solid alternating-color wedges via `ringSectorGeom(ri, ro, h, a0, a1, zCenter=0)` + `matNorth`/`matSouth`. `ringSectorGeom` extrudes an annular sector arc and translates it to `zCenter`. With `poleSplit`: each sector renders two half-height wedges at `zCenter = ±h/4` with flipped materials
- Orientation: `qnp` aligns local +Z with `northPole`; for ring radial an additional `qz` (polAngle about Z) is composed: `qnp.multiply(qz)`
- Sensors: ArrowHelper + TorusGeometry. DOF sliders start at step 0.

**Layout** — `#main` uses `flex-direction: column`. Between `#viewport` (flex:1) and `#plots` sits `#resize-handle` (6 px drag bar). Dragging updates `plots.style.height` and dispatches `window resize` so Plotly reflows. Min plot height 120 px, min viewport height 120 px.

**Config I/O** — **Load** button opens a file picker (JSON); **Store** button downloads `magnet_sim_config.json`. `default_config.json` ships alongside `index.html`.

**Simulation** — async `sweepDOF(which, fixedStep)` iterates step 0..`dof.steps`. For each step it computes every magnet's world pose via `magnetWorldPose` (decompose `fixtureWorldMatrix(...) · magnetLocalToFixture(m)` into position + quaternion), accumulates per-magnet `position`/`orientation` arrays, then POSTs `{ nSteps, magnets, sensors }` to `/api/field` once. Returns `{ n, xs, results }` (`xs` = Float64Array of physical values; `results` = Array\<Float64Array\> one per sensor). On fetch failure the status area shows a "backend required" message.

**Simulate button gating** — `sweepBlockReason(dof)` returns a string when a sweep cannot run meaningfully (no magnets, no sensors, `steps < 1`, or `from === to`), or `null` when it can. `updateSimControls()` disables the relevant Simulate button, sets a tooltip, and writes the reason into the status span; called on init, every config change, and in `runSweep`'s `.finally`. When blocked, the status span shows the reason (e.g. *"Empty range (from = to)"*); when unblocked, it shows the sweep result count and is never overwritten by `updateSimControls`.

**Plotting** — Plotly.js 2.35.2 via `Plotly.react`. One trace per sensor with distinct colors (`TRACE_COLORS`). Dark theme. x-axis = physical DOF value, y-axis = B (mT). Title shows fixed DOF value. `clearPlots()` called on every config change. Simulate buttons set `aria-busy` while the async sweep awaits the backend, cleared in `.finally()`.

**Export** — `downloadCSV(which, sweep)`: columns `step_index, phys_value, sensor_0_mT, …` downloaded as `dofA_sweep.csv` / `dofB_sweep.csv`.

### Coordinate system

Right-handed, Z-up. Units: mm for distances, mT for field values, degrees for angles.

## CDN libraries

| Library | Version | CDN URL pattern |
|---------|---------|-----------------|
| Pico CSS | v2 | `@picocss/pico@2/css/pico.min.css` |
| Three.js | r170 | `three@0.170.0/build/three.module.min.js` (ES module via importmap) |
| Three.js OrbitControls | r170 | `three@0.170.0/examples/jsm/controls/OrbitControls.js` |
| Plotly.js | 2.35.2 | `plotly.js-dist@2.35.2/plotly.min.js` (UMD, plain script tag) |

All from `cdn.jsdelivr.net`. Three.js **must** use `examples/jsm/` (not `examples/js/`, dropped in r126).

### Key implementation notes

- `<script type="module">` is required for Three.js importmap; Plotly loaded via separate plain `<script>` before the module
- Rotation DOF: Rodrigues T₂·R·T₁ pattern — translate axis position to origin, rotate, translate back
- `bCylinder` unit correctness: with all lengths in mm and Br in mT, the `Br * R * dz * dphi / (4π * r³)` factor already yields mT
- `renderSidebar()` saves/restores `<details open>` states via `id`-keyed map before replacing innerHTML — prevents collapse on config edit
- All `<details>` have stable ids: `det-fixture`, `det-magnets`, `det-dof-a`, `det-dof-b`, `det-sensors`
- Sidebar `<select>`s (`data-magnet-select` for shape/polarization, `data-dof-type` for DOF type) re-render the sidebar on change; changing `shape` coerces polarization: `sphere`→`diametric` (forced), `ring`+`diametric`→`axial`, non-ring+`radial`→`axial`. `poleSplit` is a `type=checkbox` with `data-path`; the sidebar `input` listener detects `e.target.type === 'checkbox'` and sets `e.target.checked` instead of parsing a number. Sphere always-diametric is shown as a static label (no `<select>`) in `polarizationRows`.
- `normalizeMagnet` applies the same shape→polarization coercion on config load, so a hand-edited or older config with `shape:"sphere", polarization:"axial"` is corrected before the display or backend sees it.
- `server.py` serves static files (same-origin, no CORS) and `/api/field`; `automate_export.py` launches it instead of `python -m http.server`
