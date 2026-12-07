# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

A browser app (`index.html`) that simulates the magnetic field produced by one or more **fixtures** — independently movable rigid bodies, each carrying its own set of magnets (cylinder, cuboid, ring, or sphere) — at a set of linear Hall effect sensors. The use case is designing a device that encodes a mechanical button position as a detectable magnetic field pattern. There are 1–4 degrees of freedom (A, B, …, addable/removable in the UI), and each drives a selectable subset of the fixtures. Field computation runs on a Python backend (`server.py`) using Magpylib; the browser owns the UI, the 3D viewport, and pose interpolation.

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
   - **UI — sidebar form rendering** — `renderSidebar`, `buildFixturesSection` (→ `buildFixtureCard` → nested `buildMagnetItem`), `buildDOFsSection` (→ `buildDOFSection(i, dof)` incl. per-DOF fixture checklist + remove button + **+ Add DOF**), `buildSensorsSection`, `attachSidebarListeners`
   - **UI — DOF sliders + plot panels** — `renderDynamicControls` (generates `#dof-sliders` + `#plots` from `state.dofs`), `currentSteps`, `syncSliders`, delegated slider `input` listener
   - **UI — simulate buttons and CSV export** — `executeSweep`/`runSweep` (per DOF index), delegated `#plots` click listener, `drawPlot`/`buildCSV`/`downloadCSV`/`clearPlots`
   - **Three.js scene** — `initThreeScene`, `resizeRenderer`, `makeMagnetMesh`, `makeSensorMesh`, `dofOffsetMatrix`, `fixtureWorldMatrix`, `rebuildScene`, `applyFixturePose`, `animate`
   - **Plotly charts** — (stub)
   - **Bootstrap / init**

### Core domains

**Configuration** — User-editable parameters for:

- Fixtures (array): `state.fixtures` is a list of rigid bodies, each `{ name, origin {x,y,z}, orientation {ax,ay,az,angle} (axis + degrees, both world frame), magnets: [...] }`. Each fixture owns its own magnets. `defaultFixture(name)` / `normalizeFixture(f)` build/backfill a fixture (origin/orientation defaults + `magnets.map(normalizeMagnet)`).
- Magnets (flat object, nested under a fixture's `magnets`): `Br` (mT), `shape` (`cylinder`/`cuboid`/`ring`/`sphere`), `polarization` (`axial`/`diametric` for cyl/sphere, `axial`/`radial` for ring — **not used for cuboid**), `polAngle` (deg), `polePairs` (int, ring radial), `poleSplit` (bool, ring radial — splits each sector axially into two halves with flipped polarity), `magDir {x,y,z}` (**cuboid only** — magnetization direction in the magnet's own local frame), shape dims (`diameter`/`height`, or `sx`/`sy`/`sz` edge lengths along local X/Y/Z, or `innerDiameter`/`outerDiameter`/`height`, or `diameter` alone for sphere), `position {x,y,z}` and `orientation {ax,ay,az,angle}` (axis + degrees) in the **owning fixture's frame**. `normalizeMagnet` backfills missing fields so old configs load as axial cylinders.
  - **Body orientation vs. magnetization are independent.** `orientation` places the body; the magnetization direction comes from `polarization` (symmetric shapes) or `magDir` (cuboid). A cuboid has no symmetry axis, so `axial`/`diametric` is meaningless for it — and those two modes could only ever express local +Z or the local XY plane, never a diagonal.
  - **Legacy `northPole` migration:** older configs stored a single `northPole {x,y,z}` direction, from which the code derived the *minimal* rotation taking local +Z onto it. That leaves the spin about that axis undefined — harmless for a cylinder/sphere, but it makes a cuboid unplaceable. `normalizeMagnet` converts `northPole` → `orientation` using that same minimal rotation (via `quatToAxisAngle`), so old configs load and simulate bit-identically, then deletes the key. A cuboid without `magDir` also has one derived from its legacy `polarization`/`polAngle`.
- DOFs (array): `state.dofs` is a **1–4 element** list (`MAX_DOFS = 4`; labels via `dofLabel(i)` → A,B,C,D; default `[defaultDOF(), defaultDOF()]`). Each DOF is a flat object that drives a **subset of fixtures** via a `fixtures` index array:
  
  ```js
  // Translation
  { type: 'translation'|'world-translation', px,py,pz, x,y,z, from, to, steps, fixtures: [i,…] }
  // Rotation
  { type: 'rotation'|'world-rotation', px,py,pz, x,y,z, from, to, steps, fixtures: [i,…] }
  ```
  
  `px/py/pz` = axis position (used only for rotation); `x/y/z` = direction/axis; `from/to` = range (mm or deg); `steps` = integer; `fixtures` = indices of the fixtures this DOF moves. A newly added fixture is appended to **every** DOF's list; a newly added DOF defaults to driving **all** fixtures; on fixture removal each DOF's list is filtered + reindexed.
- Sensors: `position {x,y,z}` and `axis {x,y,z}` sensitive-axis unit vector, both in world frame (world-fixed — not attached to any fixture).

**Pose interpolation** — `dofOffsetMatrix(dof, step)` returns a Matrix4. At step *i*: `val = lerp(from, to, i/steps)`.

- Translation: translate by `val` along direction vector
- Rotation: Rodrigues T₂·R·T₁ around axis through `(px,py,pz)` by `val` degrees

`fixtureWorldMatrix(fixtureIndex, steps)` composes the world pose of **one** fixture from `base_f = T(origin_f)·R(orientation_f)` and a per-DOF `steps[]` array (one step value per `state.dofs` entry).

- A DOF contributes its matrix **only if `dof.fixtures.includes(fixtureIndex)`**; otherwise it is skipped, so untargeted fixtures stay put during that DOF's sweep.
- Two passes over `state.dofs` **in array order** preserve the original A-then-B ordering for N DOFs: first all **local** DOFs post-multiply the base, then all **world** DOFs pre-multiply the result.
- `type.startsWith('world-')` identifies world DOFs; `type.includes('rotation')` identifies rotation DOFs

**Magnetic field computation (backend, `server.py`)** — `POST /api/field` builds Magpylib sources from posed magnets and returns the field projected onto each sensor axis. `build_sources(mag)` maps shape+polarization to Magpylib magnets in the magnet **local frame** (local +Z = axis), then sets each source's `position`/`orientation` to the per-step world pose path:

- axial polarization → `(0,0,Br)`; diametric → `Br·(cos polAngle, sin polAngle, 0)`
- cylinder → `magpy.magnet.Cylinder`; cuboid → `Cuboid`; ring → `CylinderSegment`; sphere → `Sphere` (always diametric)
- cuboid → polarization is `Br · unit(magDir)` from the payload's `magDir` (any direction, diagonals included). A payload without `magDir` falls back to the old `axial`/`diametric` mapping, so pre-`magDir` clients and `test_backend.py` keep working.
- ring radial → `2·polePairs` `CylinderSegment` sectors, each polarized radially with alternating sign (`polePairs=1` ≡ diametric 2-pole ring); `polAngle` applied as a rigid Z-spin on the world orientation (not per-sector rotation) to keep sectors in unspun frame
- ring radial `poleSplit` → each sector becomes **two** `CylinderSegment` sources (height h/2), one at local +h/4 (original polarity) and one at local −h/4 (flipped polarity); offsets rotated into world space via `rot.apply(local_off)` before adding to world position
- `build_sources` returns a flat list; internally uses `pieces = [(src, local_offset), …]` to track per-source local Z offsets; non-zero only for poleSplit halves
- Units: mT in → mT out (field is linear in polarization, scale-invariant in length — no conversion factor). v5 `polarization=` / v4 `magnetization=` fallback.
- One `Collection`, `getB(observers)` over the path → shape `(nSteps, nSensors, 3)`, projected per sensor.

The retained in-browser `bCylinder`/`fieldAtPoint`/`computeSensors` are the original cylinder reference (validation only, not called at runtime). `test_backend.py` tests `server.build_sources` using analytic properties (symmetry, equivalences, falloff exponents) — not against `bCylinder`, since Magpylib is now the runtime and any such comparison would be circular.

**3D visualization** — Three.js r170 via ES module importmap. Z-up convention (`camera.up = (0,0,1)`). Camera starts at `(30,-40,25)`. Grid lies in XY plane (`GridHelper` rotated `PI/2` around X). Corner axes gizmo rendered via scissor test in bottom-left 120×120 px with `axesScene`/`axesCamera`. `makeMagnetMesh` renders:

- cylinder → `CylinderGeometry` (rotateX PI/2 so axis is +Z); cuboid → `BoxGeometry`; ring axial → `ExtrudeGeometry` of holed `Shape`; sphere → `SphereGeometry`
- All non-radial shapes use `paintPoles(geom, dir)` + `matPole` (vertex colors): hard coloring by the sign of `point · magnetization_dir`; dir comes from `magLocalDir(m)` — the shared helper that returns `magDir` for a cuboid, else +Z for axial / transverse at `polAngle` for diametric
- `paintPoles` **cuts triangles along the pole plane** (interpolating positions and normals at the cut), so the N/S boundary is exact for *any* direction — not just ones aligned with the mesh's own subdivision. Colouring whole triangles by centroid instead snapped the boundary to the nearest existing edge loop: on a 10 mm cuboid with 2 segments and `magDir=(1,0,1)` the split was drawn at x=0 rather than its true x=−1, and a diametric cylinder's split quantised to one of its 48 radial segments. The geometry subdivision hints (`heightSegments: 2`, extrude `steps: 2`) are consequently no longer load-bearing, only harmless.
- Ring radial → solid alternating-color wedges via `ringSectorGeom(ri, ro, h, a0, a1, zCenter=0)` + `matNorth`/`matSouth`. `ringSectorGeom` extrudes an annular sector arc and translates it to `zCenter`. With `poleSplit`: each sector renders two half-height wedges at `zCenter = ±h/4` with flipped materials
- Orientation: `magnetOrientationQuat(m)` builds the body rotation from `orientation` (axis + deg) — the same helper `magnetLocalToFixture` uses, so the drawn poles always match the simulated field; for ring radial an additional `qz` (polAngle about Z) is composed: `q.multiply(qz)`
- Sensors: ArrowHelper + TorusGeometry. DOF sliders start at step 0.
- **One Three.js `Group` per fixture** (`fixtureGroups[]`, replacing the old single `fixtureGroup`). `rebuildScene` removes the old groups, builds one group per `state.fixtures` entry (its magnet meshes added as children), and adds each to the scene. `applyFixturePose` decomposes `fixtureWorldMatrix(fi, currentSteps())` into each group's transform, so every fixture moves independently per the DOFs that drive it.

**Layout** — `#main` uses `flex-direction: column`. Between `#viewport` (flex:1) and `#plots` sits `#resize-handle` (6 px drag bar). Dragging updates `plots.style.height` and dispatches `window resize` so Plotly reflows. Min plot height 120 px, min viewport height 120 px. `#plots` is a CSS grid whose `grid-template-columns` is set inline to `repeat(N,1fr)` (N = DOF count) by `renderDynamicControls`, so the strip divides into one panel per DOF.

**Dynamic DOF controls** — the per-DOF sliders (`#dof-sliders`) and plot panels (`#plots`) are **generated from `state.dofs`** by `renderDynamicControls()` (ids `slider-${i}`/`slider-${i}-val`, `simulate-${i}`/`status-${i}`/`export-${i}`/`plot-${i}`; classes `.dof-panel`/`.dof-plot`). It preserves current slider values across a rebuild via an index-keyed snapshot. Called on init, config load, and add/remove DOF; `configChangeCallback` only rebuilds when `state.dofs.length !== renderedDofCount` (else just `syncSliders`), so editing a number never resets slider positions. The static `#dof-sliders`/`#plots` containers carry **delegated** listeners (slider `input`, panel `click` dispatched by `data-dof-index`/`data-act`), so regenerated DOM needs no re-binding.

**Config I/O** — **Load** opens a file picker (JSON); **Store** downloads `magnet_sim_config.json` (writes the current `state`). `default_config.json` ships alongside `index.html`. `migrateConfig(loaded)` (run by `applyConfig` before validation) upgrades older configs in place: a top-level `fixture` + flat `magnets` is wrapped into a one-element `fixtures` array (each passed through `normalizeFixture`); legacy `dofA`/`dofB` are collapsed into `dofs = [dofA, dofB]`; any DOF lacking a `fixtures` array defaults to driving **all** fixtures. Required keys after migration: `fixtures`, `sensors`, and `dofs` (length ≥ 1).

**Simulation** — async `sweepDOF(dofIndex, fixedSteps)` iterates step 0..`dof.steps`, sweeping `state.dofs[dofIndex]` while **holding every other DOF at the step given in `fixedSteps`** (one per DOF). It first flattens every fixture's magnets into one backend payload (tracking each magnet's owning fixture index), then for each step computes every magnet's world pose via `magnetWorldPose(fi, m, steps)` (decompose `fixtureWorldMatrix(fi, steps) · magnetLocalToFixture(m)` into position + quaternion), accumulates per-magnet `position`/`orientation` arrays, and POSTs `{ nSteps, magnets, sensors }` to `/api/field` once. The backend payload is a flat magnet list — **fixture- and DOF-agnostic** (fixtures/DOFs only affect how each magnet's pose path is computed client-side). Returns `{ n, xs, results }`. `runSweep(dofIndex)` builds `fixedSteps` from `currentSteps()` (the live slider positions). On fetch failure the status area shows a "backend required" message.

**Simulate button gating** — `sweepBlockReason(dof)` returns a string when a sweep cannot run meaningfully (no magnets across all fixtures, no sensors, `steps < 1`, `from === to`, or the DOF drives no existing fixture), or `null` when it can. `updateSimControls()` loops over `state.dofs`, disabling each `simulate-${i}` button, setting a tooltip, and writing the reason into `status-${i}`; called on init, every config change, and in `runSweep`'s `.finally`. When unblocked the status span shows the sweep result count and is never overwritten by `updateSimControls`.

**Plotting** — Plotly.js 2.35.2 via `Plotly.react` into `plot-${dofIndex}`. One trace per sensor with distinct colors (`TRACE_COLORS`). Dark theme. x-axis = physical DOF value, y-axis = B (mT). `drawPlot(dofIndex, sweep)` title lists the **held value of every other DOF** (e.g. `DOF A  (B = 12.00°, C = 3.00 mm)`) from `sweep.fixedSteps` via `dofValueAt`. `clearPlots()` (loops `state.dofs`) called on every config change. Simulate buttons set `aria-busy` while the async sweep awaits the backend, cleared in `.finally()`.

**Export** — `downloadCSV(dofIndex, sweep)`: columns `step_index, phys_value, sensor_0_mT, …` downloaded as `dof${label}_sweep.csv` (e.g. `dofA_sweep.csv`, `dofC_sweep.csv`).

### Coordinate system

Right-handed, Z-up. Units: mm for distances, mT for field values, degrees for angles.

## CDN libraries

| Library                | Version | CDN URL pattern                                                     |
| ---------------------- | ------- | ------------------------------------------------------------------- |
| Pico CSS               | v2      | `@picocss/pico@2/css/pico.min.css`                                  |
| Three.js               | r170    | `three@0.170.0/build/three.module.min.js` (ES module via importmap) |
| Three.js OrbitControls | r170    | `three@0.170.0/examples/jsm/controls/OrbitControls.js`              |
| Plotly.js              | 2.35.2  | `plotly.js-dist@2.35.2/plotly.min.js` (UMD, plain script tag)       |

All from `cdn.jsdelivr.net`. Three.js **must** use `examples/jsm/` (not `examples/js/`, dropped in r126).

### Key implementation notes

- `<script type="module">` is required for Three.js importmap; Plotly loaded via separate plain `<script>` before the module
- Rotation DOF: Rodrigues T₂·R·T₁ pattern — translate axis position to origin, rotate, translate back
- `bCylinder` unit correctness: with all lengths in mm and Br in mT, the `Br * R * dz * dphi / (4π * r³)` factor already yields mT
- `renderSidebar()` saves/restores `<details open>` states via `id`-keyed map before replacing innerHTML — prevents collapse on config edit
- `#sidebar` is a static element, so its delegated `input` listener is attached **once** (`sidebarInputBound`); per-element listeners on regenerated children are re-attached each render as before. Re-adding the delegated one per render stacked copies, making each keystroke run N scene rebuilds.
- `rebuildScene` disposes the old magnet **geometries** (not the shared `matPole`/`matNorth`/`matSouth` materials); sensors dispose geometry + per-sensor material via `disposeObject3D`.
- Sliders store their position as a range fraction (`data-frac`); when a DOF's `steps` changes, `syncSliders` keeps the fraction (same physical value), not the step index. DOF removal passes the shifted steps through `pendingSliderSteps` so survivors keep their positions.
- `configGeneration` is bumped on every config change; a sweep that resolves under an older generation is discarded. `/api/field` returns **400 `{error}`** for invalid geometry (Magpylib `MagpylibBadUserInput`); the client shows it as "Backend error: …" and only shows "requires the backend" when the fetch itself fails.
- Stable `<details>` ids: `det-fixtures`, `det-dof-${i}` (one per DOF), `det-sensors`
- Magnet field `data-path`s are nested: `fixtures.{fi}.magnets.{mi}.…` (`setAtPath` walks numeric segments). Magnet `<select>`/remove buttons carry both indices (`data-magnet-select="fixtures.{fi}.magnets.{mi}.shape"`, `data-remove-magnet="{fi}.{mi}"`); **+ Add Magnet** is per-fixture via `data-add-magnet="{fi}"`. Fixtures themselves use `data-remove-fixture="{fi}"` and the top-level `#add-fixture` button.
- DOF sections are keyed by **index**: data-paths `dofs.{i}.…`, type select `data-dof-type="{i}"` (→ `state.dofs[i].type`), fixture checkboxes `data-dof-fixture="{i}.{fi}"` (toggle `state.dofs[i].fixtures`, no re-render — only `notifyConfigChange`), remove button `data-remove-dof="{i}"` (hidden when 1 DOF left), and the top-level `#add-dof` button (disabled at `MAX_DOFS`). The fixture **name** field is a `type=text` input with `data-path`; the sidebar `input` listener has a `type === 'text'` branch that stores the value verbatim.
- Sidebar `<select>`s (`data-magnet-select` for shape/polarization, `data-dof-type` for DOF type) re-render the sidebar on change; changing `shape` coerces polarization: `sphere`→`diametric` (forced), `ring`+`diametric`→`axial`, non-ring+`radial`→`axial` (the shape-coerce handler looks up the magnet via `state.fixtures[fi].magnets[mi]` from the path). `poleSplit` is a `type=checkbox` with `data-path`; the sidebar `input` listener detects `e.target.type === 'checkbox'` and sets `e.target.checked` instead of parsing a number. Sphere always-diametric is shown as a static label (no `<select>`) in `polarizationRows`.
- `normalizeMagnet` applies the same shape→polarization coercion on config load, so a hand-edited or older config with `shape:"sphere", polarization:"axial"` is corrected before the display or backend sees it. It also converts legacy `northPole` → `orientation` and seeds a cuboid's `magDir` from its legacy polarization.
- Cuboids show no polarization `<select>`: `polarizationRows` returns a `magDir` xyz row instead. The shape-change handler seeds `magDir` when switching an existing magnet to `cuboid`.
- `server.py` serves static files (same-origin, no CORS) and `/api/field`; `automate_export.py` launches it instead of `python -m http.server`
- `handleURLParams` uses a **letter→DOF-index** mapping (`A`→`dofs[0]`, `B`→`dofs[1]`, …): `step{A..D}` set sliders, `simulate`/`export` strings contain letters, `window.__sim_export` is keyed by letter. Letters past the DOF count are ignored. This keeps `automate_export.py` (which uses `stepA`/`stepB`/`simulate=A`) working unchanged.
