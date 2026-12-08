# Third-party notices

Multi-Magnet Simulation is released under the [MIT License](LICENSE). It uses the following
open-source software.

## Redistributed with this project

### Magpylib 5.2.3 — field physics

`vendor/magpylib-5.2.3-py3-none-any.whl` is an unmodified copy of the wheel published on PyPI,
served by the web version so the in-browser engine does not depend on PyPI.
<https://github.com/magpylib/magpylib>

```
Copyright (c) 2022, Silicon Austria Labs, Magpylib Developers.
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:

1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above
   copyright notice, this list of conditions and the following
   disclaimer in the documentation and/or other materials provided
   with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR
IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR
CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER
IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF
THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## Loaded at run time (not redistributed)

Loaded by the browser from the jsDelivr CDN, or installed by `pip` for the local version. Each is
under its own license:

| Software | Used for | License |
| --- | --- | --- |
| [Three.js](https://threejs.org/) r170 | 3D viewport | MIT |
| [Plotly.js](https://plotly.com/javascript/) 2.35.2 | plots | MIT |
| [Pico CSS](https://picocss.com/) v2 | styling | MIT |
| [Pyodide](https://pyodide.org/) 0.29.3 | Python in the browser (web version) | MPL-2.0 |
| [NumPy](https://numpy.org/) | numerics | BSD-3-Clause |
| [SciPy](https://scipy.org/) | rotations, special functions | BSD-3-Clause |
| [Matplotlib](https://matplotlib.org/) | imported by Magpylib (colour tables) | Matplotlib License (PSF-based) |
| [Flask](https://flask.palletsprojects.com/) | local server | BSD-3-Clause |
