# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

A single-file browser app (`index.html`) that simulates the magnetic field produced by an array of cylindrical magnets at a set of linear Hall effect sensors. The use case is designing a device that encodes a mechanical button position as a detectable magnetic field pattern.

## Running

Open `index.html` directly in a browser — no build step, no server required.
A `default_config.json` is included in the same directory and can be loaded via the **Load** button.

## Architecture

The entire application lives in one `index.html` file with inline `<style>` and `<script>` blocks. No external dependencies are allowed (all math must be implemented in-browser). The script tag is `type="module"` (required for Three.js ES module imports).

### File structure inside index.html

Sections in order:
1. `<style>` — full CSS (layout, sidebar, slider overlay)
2. `<script type="module">` containing sections:
   - **Configuration state** — `state` object, `defaultMagnet/Sensor/DOF()` factories
   - **Magnetic field math** — `bCylinder`, `magnetLocalToFixture`, `fieldAtPoint`, `computeSensors`, `debugFieldStep0`
   - **Quaternion / rotation math** — (stub, Three.js handles this)
   - **Simulation engine** — (stub, not yet implemented)
   - **Config file I/O** — `storeConfig`, `loadConfig`
   - **UI — sidebar form rendering** — `renderSidebar`, `buildFixtureSection`, `buildMagnetsSection`, `buildDOFSection`, `buildSensorsSection`, `attachSidebarListeners`
   - **UI — DOF sliders** — `syncSliders`, slider input listeners
   - **UI — simulate buttons and CSV export** — (stub)
   - **Three.js scene** — `initThreeScene`, `resizeRenderer`, `makeMagnetMesh`, `makeSensorMesh`, `dofOffsetMatrix`, `fixtureWorldMatrix`, `rebuildScene`, `applyFixturePose`, `animate`
   - **Plotly charts** — (stub)
   - **Bootstrap / init**

### Core domains

**Configuration** — User-editable parameters for:
- Magnets: `Br` (mT), diameter (mm), height (mm), `position {x,y,z}` in fixture frame, `northPole {x,y,z}` unit vector in fixture frame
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

**Magnetic field computation** — Biot-Savart integration over the cylinder surface modelled as a surface solenoid (K = Br/mu₀). All lengths in mm, Br in mT — result in mT with no unit conversion factor needed.

`bCylinder(Br, R, L, px, py, pz, nPhi=240, nZ=200)`:
- Integrates `c = Br * R * dz * dphi / (4π * r³)` over nPhi × nZ surface elements (~10× faster than Python reference nPhi=360/nZ=300, <1% error at typical distances)
- Returns `[Bx, By, Bz]` in magnet local frame (+Z = north pole axis)

`fieldAtPoint(wx, wy, wz, fixtureMatrix)` → `[Bx, By, Bz]` world frame, summed over all magnets:
1. Build `localToWorld = fixtureMatrix * magnetLocalToFixture(m)`
2. Transform sensor position into magnet local frame
3. Call `bCylinder`, rotate result back with the rotation part of `localToWorld`

`computeSensors(fixtureMatrix)` → array of scalar mT values, one per sensor (projected onto sensor axis).

**3D visualization** — Three.js r170 via ES module importmap. Z-up convention (`camera.up = (0,0,1)`). Camera starts at `(30,-40,25)`. Grid lies in XY plane (`GridHelper` rotated `PI/2` around X). Corner axes gizmo rendered via scissor test in bottom-left 120×120 px with `axesScene`/`axesCamera`. Magnets: bicolor cylinder (north=red, south=blue). Sensors: ArrowHelper + TorusGeometry. DOF sliders start at step 0.

**Layout** — `#main` uses `flex-direction: column`. Between `#viewport` (flex:1) and `#plots` sits `#resize-handle` (6 px drag bar). Dragging updates `plots.style.height` and dispatches `window resize` so Plotly reflows. Min plot height 120 px, min viewport height 120 px.

**Config I/O** — **Load** button opens a file picker (JSON); **Store** button downloads `magnet_sim_config.json`. `default_config.json` ships alongside `index.html`.

**Simulation** — `sweepDOF(which, fixedStep)` iterates step 0..`dof.steps`, calls `computeSensors(fixtureWorldMatrix(...))` at each step. Returns `{ n, xs, results }` where `xs` = Float64Array of physical values (mm or °), `results` = Array\<Float64Array\> one per sensor.

**Plotting** — Plotly.js 2.35.2 via `Plotly.react`. One trace per sensor with distinct colors (`TRACE_COLORS`). Dark theme. x-axis = physical DOF value, y-axis = B (mT). Title shows fixed DOF value. `clearPlots()` called on every config change. Simulate buttons use `aria-busy` + `setTimeout(10)` for spinner feedback before sync computation.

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
- `debugFieldStep0()` is a temporary console.log helper called on load and config change — remove when simulation engine is built
