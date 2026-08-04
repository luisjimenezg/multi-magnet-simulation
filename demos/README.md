# Demo configurations

Three ready-to-load configs that each exercise a different capability of the simulator. Start the
backend first, then open any of the URLs below (or use **Load** in the sidebar and pick the file).

```bash
python server.py
```

All field values quoted here were computed by `server.py` from these exact files. Units are mm and
mT; magnets are Br = 1320 mT (≈ N42).

---

## 1. Differential push button

```
http://localhost:8000/index.html?config=demos/demo1_differential_button.json
```

**1 fixture · 2 magnets · 2 sensors · 1 DOF**

Two anti-parallel cylinder magnets sit under two sensors. The single translation DOF raises both
magnets toward the sensors (0 → 4 mm).

| Travel | Sensor 0 | Sensor 1 | Difference |
| --- | --- | --- | --- |
| 0 mm | +25.98 mT | −25.98 mT | 51.96 mT |
| 4 mm | +91.37 mT | −91.37 mT | 182.74 mT |

The two readings are exactly antisymmetric, so taking their difference doubles the useful signal
while any uniform stray field lands on both sensors with the same sign and cancels.

---

## 2. Rotary knob with push

```
http://localhost:8000/index.html?config=demos/demo2_rotary_push.json
```

**2 fixtures · 2 magnets · 3 sensors · 2 DOFs**

Two independently moving bodies: a diametric rotor turning about Z (**DOF A**, drives fixture 0
only) and a plunger pressing along Z (**DOF B**, drives fixture 1 only). Sensors 0 and 1 are a
co-located X/Y pair that resolve the rotor angle; sensor 2 sits above the plunger.

Rotor sweep — `atan2(By, Bx)` tracks the shaft 1:1:

| Rotor angle | S0 (Bx) | S1 (By) | S2 (Bz) |
| --- | --- | --- | --- |
| 0° | −73.69 | +0.00 | −22.26 |
| 45° | −52.11 | −52.11 | −22.26 |
| 90° | −0.00 | −73.69 | −22.26 |
| 180° | +73.69 | −0.00 | −22.26 |
| 270° | +0.00 | +73.69 | −22.26 |

Push sweep, rotor held at 0°:

| Push | S0 (Bx) | S1 (By) | S2 (Bz) |
| --- | --- | --- | --- |
| 0 mm | −73.69 | +0.00 | −22.26 |
| −3 mm | −73.69 | +0.00 | −78.94 |

Read the columns: S2 is −22.26 mT at every rotor angle, and S0/S1 are unchanged by the press. The
two channels are fully decoupled — which only becomes visible because each DOF drives its own
fixture while the sensors see the sum of both magnets.

---

## 3. Three-degree-of-freedom joystick

```
http://localhost:8000/index.html?config=demos/demo3_joystick_3dof.json
```

**1 fixture · 1 magnet · 4 sensors · 3 DOFs**

One magnet on a stick pivoting at (0, 0, 10). **DOF A** tilts about X, **DOF B** tilts about Y,
**DOF C** is the push along Z. Four sensors sit in a cross below the magnet.

Tilt about X (DOF B and C held at centre):

| Tilt | S0 (x = −5) | S1 (x = +5) | S2 (y = −5) | S3 (y = +5) |
| --- | --- | --- | --- | --- |
| −15° | −23.21 | −23.21 | −87.87 | +1.55 |
| 0° | −41.09 | −41.09 | −41.09 | −41.09 |
| +15° | −23.21 | −23.21 | +1.55 | −87.87 |

Three things happen at once: all four sensors agree at centre, the Y-pair splits hard with tilt
(the readout), and the X-pair — while staying matched to each other — shifts −41.09 → −23.21. That
last one is **cross-axis coupling**, and it is only observable because two DOFs can be held at
chosen positions while a third is swept.

---

## Notes

- Demos 2 and 3 open at a preset pose rather than at step 0, via the `sliderSteps` field.
- Sweeps require the backend; the 3D viewport and config editing work without it.
- Hover any magnet or sensor in the viewport for a label — hovering a sensor also highlights its
  axis arrow, which helps when sensors overlap (as in demo 2).
