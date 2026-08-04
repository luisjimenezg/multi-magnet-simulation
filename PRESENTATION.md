# Multi-Magnet Simulation — Presentation Outline

> **One-line pitch:** TIMSS answers "what does *one* magnet do?". Real products have several
> magnets on several moving parts. This tool answers the question we actually have.

---

## Slide 1 — Where we started

We were designing a magnetically-encoded mechanical control: a moving part carrying magnets, a
fixed PCB carrying linear Hall sensors, and a requirement that every mechanical position map to a
distinguishable field pattern.

The obvious starting point was TI's magnetic sensing simulation tool (TIMSS). It is genuinely good
at what it does — pick a magnet, pick a sensor, sweep a simple motion, read the curve.

**But it models a single magnet.**

That is fine for a proximity switch. It is not enough for anything where the *pattern* is the
signal rather than the magnitude.

---

## Slide 2 — The gap

Every design we actually wanted to evaluate broke one of TIMSS's assumptions:

| What the design needed | Why one magnet isn't enough |
| --- | --- |
| **Several magnets** | Differential pairs, stray-field rejection, position *coding* |
| **Several independently moving bodies** | A knob and a plunger move separately, not together |
| **More than one degree of freedom** | Tilt-X, tilt-Y and push are three axes on one part |
| **Cross-axis behaviour** | "Is the push channel disturbed when the knob turns?" |
| **Arbitrary sensor placement / orientation** | Sensors on a PCB, each with its own sensitive axis |

The last one is the killer. **The interesting failure mode is always coupling** — one axis
leaking into another. A single-magnet, single-DOF tool cannot express the question, let alone
answer it.

---

## Slide 3 — What we built

A browser-based simulator with a Python physics backend.

- **Fixtures** — 1..N independently movable rigid bodies, each carrying its own set of magnets
- **Magnets** — cylinder, cuboid, ring, sphere; axial / diametric / radial multipole polarisation
- **Degrees of freedom** — 1..4 (A–D), each local or world, translation or rotation
- **DOF → fixture mapping** — every DOF selects *which* fixtures it drives, via a checklist
- **Sensors** — arbitrary world position and sensitive axis
- **Sweep semantics** — sweep one DOF while every other DOF is held at its slider position

That last point is the whole value proposition: **you sweep one axis and hold the rest wherever you
like**, so cross-axis coupling becomes something you can plot rather than something you discover in
hardware.

Physics is [Magpylib](https://magpylib.readthedocs.io/) (analytic, not FEA) — milliseconds per
sweep, so the 3D view and the plots stay interactive.

---

## Slide 4 — Demo 1: Differential push button

**Load:** `http://localhost:8000/index.html?config=demos/demo1_differential_button.json`

Two anti-parallel magnets, two sensors, one translation DOF. Press = magnets rise toward the PCB.

**Talk track:** "This is the simplest thing TIMSS structurally cannot represent — and it is the
single most common trick in the field."

**What to show:** drag the slider, watch the two traces split symmetrically.

| Travel | Sensor 0 | Sensor 1 | Difference |
| --- | --- | --- | --- |
| 0 mm | +25.98 mT | −25.98 mT | 51.96 mT |
| 4 mm | +91.37 mT | −91.37 mT | 182.74 mT |

**The point:** the two sensors are *exactly* antisymmetric. Take the difference and you double the
signal; any uniform stray field (a nearby motor, the earth's field) lands on both sensors with the
same sign and **cancels completely**. That robustness argument requires two magnets to even state.

---

## Slide 5 — Demo 2: Rotary knob with push (2 fixtures, 2 DOF)

**Load:** `http://localhost:8000/index.html?config=demos/demo2_rotary_push.json`

A diametric rotor turning about Z (**DOF A**, drives fixture 0 only) and a plunger pressing along Z
(**DOF B**, drives fixture 1 only). Sensors 0/1 are a co-located X/Y pair; sensor 2 sits above.

**Talk track:** "Two mechanisms, two motions, one PCB. Do they interfere?"

Rotor angle vs. the X/Y pair — `atan2(By, Bx)` tracks the shaft **1:1**:

| Rotor angle | S0 (Bx) | S1 (By) | S2 (Bz) | atan2 → |
| --- | --- | --- | --- | --- |
| 0° | −73.69 | +0.00 | −22.26 | 180° |
| 45° | −52.11 | −52.11 | −22.26 | 225° |
| 90° | −0.00 | −73.69 | −22.26 | 270° |
| 180° | +73.69 | −0.00 | −22.26 | 360° |
| 270° | +0.00 | +73.69 | −22.26 | 90° |

Push channel, rotor held at 0°:

| Push | S0 (Bx) | S1 (By) | S2 (Bz) |
| --- | --- | --- | --- |
| 0 mm | −73.69 | +0.00 | −22.26 |
| −3 mm | −73.69 | +0.00 | −78.94 |

**The point — read the columns, not the rows:**
- **S2 is −22.26 mT at every rotor angle.** Turning the knob does not touch the push channel.
- **S0/S1 are bit-identical before and after the press.** Pushing does not touch the angle channel.

Two perfectly orthogonal channels, proven by holding one DOF while sweeping the other. **This
requires two fixtures and two DOFs simultaneously** — it is not expressible as two separate
single-magnet simulations, because the sensors see the *sum* of both magnets at all times.

---

## Slide 6 — Demo 3: 3-DOF joystick

**Load:** `http://localhost:8000/index.html?config=demos/demo3_joystick_3dof.json`

One magnet on a stick pivoting at (0, 0, 10). **DOF A** tilts about X, **DOF B** tilts about Y,
**DOF C** is the push. Four sensors in a cross below.

**Talk track:** "Here is where it stops being a nicety and starts being the only way to get the
answer."

Tilt about X, ±15°:

| Tilt | S0 (x = −5) | S1 (x = +5) | S2 (y = −5) | S3 (y = +5) |
| --- | --- | --- | --- | --- |
| −15° | −23.21 | −23.21 | **−87.87** | **+1.55** |
| 0° | −41.09 | −41.09 | −41.09 | −41.09 |
| +15° | −23.21 | −23.21 | **+1.55** | **−87.87** |

**Three things to point at, in order:**
1. **At centre, all four sensors read −41.09 mT.** The geometry is clean and symmetric.
2. **Tilting about X splits the Y-pair hard** (−87.87 vs +1.55) — that is your Y-axis readout.
3. **The X-pair stays matched to each other, but both move −41.09 → −23.21.** That is
   **cross-axis coupling**: a pure Y tilt shifts the X channel's common mode by 44 %.

Point 3 is the slide. It is a real effect, it will bite you in calibration, and **you cannot see it
without holding two DOFs while sweeping a third.** Then add the push DOF and ask the same question
again.

---

## Slide 7 — How it works

```
Browser (index.html)                    Python (server.py)
─────────────────────                   ──────────────────
• Three.js 3D viewport                  • Flask
• Fixture / magnet / sensor editor      • Magpylib analytic field
• Per-DOF pose interpolation    ──POST──▶ • Returns B projected on
• Plotly plots + CSV export     ◀────────   each sensor's axis
```

The browser owns geometry and pose maths; it computes each magnet's **world pose per step** and
posts a flat list to `/api/field`. The backend is deliberately **fixture- and DOF-agnostic** — it
just sees posed magnets and sensors. That keeps the physics simple and testable
(`test_backend.py`, analytic symmetry and falloff properties).

Units: mm, mT, degrees. Right-handed, Z-up.

---

## Slide 8 — Where it goes next

- 2-D sweeps and surface / heat-map plots (today: one DOF at a time, rest held)
- Sensor models — saturation, noise, quantisation, temperature drift
- Automatic separation / distinguishability metrics between encoded positions
- Tolerance and Monte-Carlo analysis on magnet placement and magnetisation

---

## Appendix — running the demos

```bash
pip install -r requirements.txt
python server.py
```

Then open any of:

```
http://localhost:8000/index.html?config=demos/demo1_differential_button.json
http://localhost:8000/index.html?config=demos/demo2_rotary_push.json
http://localhost:8000/index.html?config=demos/demo3_joystick_3dof.json
```

Or use **Load** in the sidebar and pick the file. Every number quoted in this deck was produced
by the backend from exactly these three config files.

**Live-demo tips**
- Demo 2 and 3 ship with `sliderSteps` preset to an interesting starting pose, not to zero.
- Hover any magnet or sensor in the 3D view for a label; hovering a sensor highlights its axis arrow.
- Drag the bar between the viewport and the plots if you need more room for either.
- The Simulate buttons need the backend running — from `file://` the viewport works but sweeps fail.

---

### One thing to check before presenting

The framing above states that TIMSS models a single magnet, per your brief. Tool capabilities
change between releases — worth a quick look at TI's current documentation so the comparison slide
is accurate on the day, especially if anyone from TI might be in the room. The argument doesn't
depend on it: even if TIMSS gained multi-magnet support, Demos 2 and 3 (multiple independent
fixtures, 3 DOFs, held-axis cross-coupling) are still the differentiator.
