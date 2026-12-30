// The simulation logic without any user interface: design schema and migration, formulas, poses,
// sweep requests, outputs, CSV and studies (measurements across parameter variants).
//
// Nothing here reads the page or global state: every function gets the design it works on. `cfg` is
// a RAW config (fields may be formulas), `st` a RESOLVED one (numbers only, from resolveConfig).
// The app uses it for the design being edited; other code can run the same functions on any variant
// of a design. Tests: test_core.js (run with `python test_app.py`).
//
// A classic script, not an ES module, because the app must also open from file://, where browsers
// refuse local modules. It defines one global: createSimCore(THREE) -> the functions below. THREE is
// passed in (only its matrix / quaternion maths is used).

function createSimCore(THREE) {
  'use strict';

  // ---- Design schema: defaults and migration ----

  function defaultMagnet() {
    return { Br: 1000,
             shape: 'cylinder',            // 'cylinder' | 'cuboid' | 'ring' | 'sphere'
             polarization: 'axial',        // 'axial' | 'diametric' (cyl/sphere) | 'radial' (ring); unused for cuboid
             polAngle: 0,                  // transverse polarization azimuth (deg)
             polePairs: 1,                 // ring radial multipole: 2*polePairs sectors
             poleSplit: false,             // ring radial: split each sector axially into 2 halves (flipped polarity)
             magDir: { x: 0, y: 0, z: 1 }, // cuboid only: magnetization direction in the magnet LOCAL frame
             diameter: 5, height: 3,       // cylinder dims
             sx: 5, sy: 5, sz: 3,          // cuboid dims (local X/Y/Z edge lengths)
             innerDiameter: 3, outerDiameter: 6, // ring dims (+ height)
             position: { x: 0, y: 0, z: 0 },
             // Body orientation in the fixture frame (axis + degrees), same convention as a fixture.
             // A cuboid is not axially symmetric, so the full rotation must be specified — a single
             // "north pole" direction leaves the spin about that axis undefined.
             orientation: { ax: 0, ay: 1, az: 0, angle: 0 } };
  }

  function quatToAxisAngle(q) {
    // THREE.Quaternion -> { ax, ay, az, angle(deg) }
    const w = Math.min(1, Math.max(-1, q.w));
    const s = Math.sqrt(1 - w * w);
    if (s < 1e-8) return { ax: 0, ay: 1, az: 0, angle: 0 };   // no rotation: axis is arbitrary
    return { ax: q.x / s, ay: q.y / s, az: q.z / s, angle: 2 * Math.acos(w) * 180 / Math.PI };
  }

  function normalizeMagnet(m) {
    // Fill any fields missing from an older config so it still loads (defaults => axial cylinder).
    const out = Object.assign(defaultMagnet(), m);
    out.position    = Object.assign({ x: 0, y: 0, z: 0 }, out.position);
    out.magDir      = Object.assign({ x: 0, y: 0, z: 1 }, out.magDir);
    out.orientation = Object.assign({ ax: 0, ay: 1, az: 0, angle: 0 }, out.orientation);

    // Legacy configs stored a `northPole` direction instead of a full orientation. Convert it
    // with the same minimal +Z -> northPole rotation the old code used, so they load unchanged.
    if (m && m.northPole && !m.orientation) {
      const np = new THREE.Vector3(m.northPole.x, m.northPole.y, m.northPole.z);
      if (np.lengthSq() > 1e-10) {
        const q = new THREE.Quaternion()
          .setFromUnitVectors(new THREE.Vector3(0, 0, 1), np.normalize());
        out.orientation = quatToAxisAngle(q);
      }
    }
    delete out.northPole;

    // Coerce polarization to a value valid for the shape (matches the shape-change UI logic and
    // the backend, which always treats a sphere as diametric and a ring as axial/radial).
    if (out.shape === 'sphere') out.polarization = 'diametric';
    if (out.shape === 'ring'   && out.polarization === 'diametric') out.polarization = 'axial';
    if (out.shape !== 'ring'   && out.polarization === 'radial')    out.polarization = 'axial';

    // A cuboid has no symmetry axis, so axial/diametric is meaningless for it — it carries an
    // explicit magnetization vector instead. Derive one from a legacy polarization if needed.
    if (out.shape === 'cuboid' && !(m && m.magDir)) out.magDir = polarizationToMagDir(out);
    return out;
  }

  function polarizationToMagDir(m) {
    // Explicit local magnetization vector equivalent to an axial/diametric polarization. Rounded
    // so e.g. polAngle 90° shows as (0, 1, 0) in the inputs, not (6.1e-17, 1, 0).
    const r = v => Math.abs(v) < 1e-12 ? 0 : +v.toFixed(12);
    const a = (m.polAngle || 0) * Math.PI / 180;
    return m.polarization === 'diametric'
      ? { x: r(Math.cos(a)), y: r(Math.sin(a)), z: 0 }
      : { x: 0, y: 0, z: 1 };
  }

  function defaultSensor() {
    return { position: { x: 0, y: 0, z: 10 }, axis: { x: 0, y: 0, z: 1 } };
  }

  function defaultDOF() {
    // `fixtures` = indices of the fixtures this DOF drives (callers set membership).
    return { type: 'translation', px: 0, py: 0, pz: 0, x: 0, y: 0, z: 1, from: 0, to: 0, steps: 20, fixtures: [] };
  }

  const MAX_DOFS = 4;
  function dofLabel(i) { return String.fromCharCode(65 + i); }   // 0->A, 1->B, ...

  function defaultFixture(name = 'Fixture') {
    return {
      name,
      origin: { x: 0, y: 0, z: 0 },
      orientation: { ax: 0, ay: 1, az: 0, angle: 0 },
      magnets: []
    };
  }

  function normalizeFixture(f) {
    const base = defaultFixture(f && f.name);
    const out  = Object.assign(base, f);
    out.origin      = Object.assign({ x: 0, y: 0, z: 0 }, out.origin);
    out.orientation = Object.assign({ ax: 0, ay: 1, az: 0, angle: 0 }, out.orientation);
    out.magnets     = (out.magnets || []).map(normalizeMagnet);
    return out;
  }

  function defaultConfig() {
    const fix = defaultFixture('Fixture 0');
    fix.magnets = [defaultMagnet()];
    const dofA = defaultDOF(); dofA.fixtures = [0];
    const dofB = defaultDOF(); dofB.fixtures = [0];
    return { params: [], fixtures: [fix], sensors: [], dofs: [dofA, dofB], outputs: [] };
  }

  function defaultParam(name) { return { name, value: 0, description: '' }; }

  function defaultOutput(name, expr, dofs = []) {
    // yaxis: 'left' = the mT axis shared with the sensors; 'right' = a secondary axis for
    // outputs in other units (angles, ratios). unwrap: remove ±360° jumps (atan2 outputs).
    // dofs: indices of the DOF sweeps this output is shown in / exported with — a formula is
    // often only meaningful for one motion (e.g. an angle for the rotation sweep).
    // Optional `calibrate` (absent = none): see normalizeCalibration.
    return { name, expr, unit: '', yaxis: 'left', unwrap: false, dofs };
  }

  function normalizeCalibration(c, nDofs) {
    // { dof, degree, odd, frozen }: turn the output into an estimate of DOF `dof` with a polynomial
    // fitted to each sweep of that DOF, or (frozen = [[power, coefficient], …]) with fixed
    // coefficients in any sweep. -> repaired object, or null if there is no usable one.
    if (!c || typeof c !== 'object' || !Number.isInteger(c.dof) || c.dof < 0 || c.dof >= nDofs) return null;
    const ok = Array.isArray(c.frozen) && c.frozen.length
      && c.frozen.every(t => Array.isArray(t) && Number.isInteger(t[0]) && t[0] >= 0 && Number.isFinite(t[1]));
    return { dof: c.dof, degree: Number.isInteger(c.degree) && c.degree >= 1 && c.degree <= 9 ? c.degree : 3,
             odd: !!c.odd, frozen: ok ? c.frozen : null };
  }

  function outputWithoutDof(o, k) {
    // Updates output `o` in place after DOF k was removed (later DOFs move down one letter).
    o.dofs = o.dofs.filter(j => j !== k).map(j => (j > k ? j - 1 : j));
    o.expr = renumberDofRefs(o.expr, k);
    if (o.calibrate && o.calibrate.dof === k) delete o.calibrate;
    else if (o.calibrate && o.calibrate.dof > k) o.calibrate.dof--;
  }

  function migrateConfig(loaded) {
    // Bring older single-fixture configs up to the multi-fixture schema in place.
    if (!loaded.fixtures && loaded.fixture && loaded.magnets) {
      loaded.fixtures = [{
        name: 'Fixture 0',
        origin: loaded.fixture.origin,
        orientation: loaded.fixture.orientation,
        magnets: loaded.magnets
      }];
      delete loaded.fixture;
      delete loaded.magnets;
    }
    loaded.fixtures = (loaded.fixtures || []).map(normalizeFixture);
    // Legacy two-DOF configs used `dofA`/`dofB`; collapse them into the `dofs` array.
    if (!Array.isArray(loaded.dofs)) {
      loaded.dofs = [loaded.dofA, loaded.dofB].filter(Boolean);
      delete loaded.dofA;
      delete loaded.dofB;
    }
    // A DOF without an explicit fixtures list drives every fixture (legacy behavior).
    const allIdx = loaded.fixtures.map((_, i) => i);
    loaded.dofs = loaded.dofs.filter(Boolean).map(d => {
      const out = Object.assign(defaultDOF(), d);
      // The optional DOF name was first saved as `description`.
      if (out.name == null && typeof out.description === 'string') out.name = out.description;
      delete out.description;
      if (!Array.isArray(d.fixtures)) out.fixtures = allIdx.slice();
      return out;
    });
    // Sensors: backfill position/axis so a hand-edited config can't crash the 3D view.
    if (Array.isArray(loaded.sensors)) {
      loaded.sensors = loaded.sensors.map(s => {
        const out = Object.assign(defaultSensor(), s);
        out.position = Object.assign({ x: 0, y: 0, z: 0 }, out.position);
        out.axis     = Object.assign({ x: 0, y: 0, z: 1 }, out.axis);
        return out;
      });
    }
    // Parameters and outputs are optional: configs from before they existed have neither.
    loaded.params  = (Array.isArray(loaded.params) ? loaded.params : [])
      .map(p => Object.assign(defaultParam(''), p, { name: String(p.name ?? '') }));
    // An output without a `dofs` list applies to every sweep.
    const allDofs = loaded.dofs.map((_, k) => k);
    loaded.outputs = (Array.isArray(loaded.outputs) ? loaded.outputs : []).map((o, i) => {
      const out = Object.assign(defaultOutput(`out${i}`, ''), o);
      if (out.calibrate !== undefined) {
        out.calibrate = normalizeCalibration(out.calibrate, allDofs.length);
        if (!out.calibrate) delete out.calibrate;
      }
      out.dofs = Array.isArray(o.dofs) ? o.dofs.filter(k => k >= 0 && k < allDofs.length) : allDofs.slice();
      return out;
    });
    if (loaded.study !== undefined) loaded.study = normalizeStudy(loaded.study, loaded.dofs.length);
    return loaded;
  }


  // ---- Expressions, parameters and config resolution ----

  // compileExpr is a small recursive-descent parser -> closure. Deliberately NOT eval /
  // new Function: configs are shared files, and must not be able to run code.
  // Trig is in DEGREES (sin/cos/tan take degrees; asin/acos/atan/atan2 return degrees),
  // matching every angle in the app.

  const DEG = Math.PI / 180;
  // n = exact argument count, -1 = one or more.
  const EXPR_FUNCS = {
    sin:   { n: 1, f: a => Math.sin(a * DEG) },
    cos:   { n: 1, f: a => Math.cos(a * DEG) },
    tan:   { n: 1, f: a => Math.tan(a * DEG) },
    asin:  { n: 1, f: a => Math.asin(a) / DEG },
    acos:  { n: 1, f: a => Math.acos(a) / DEG },
    atan:  { n: 1, f: a => Math.atan(a) / DEG },
    atan2: { n: 2, f: (y, x) => Math.atan2(y, x) / DEG },
    sqrt:  { n: 1, f: Math.sqrt },
    abs:   { n: 1, f: Math.abs },
    sign:  { n: 1, f: Math.sign },
    exp:   { n: 1, f: Math.exp },
    ln:    { n: 1, f: Math.log },
    log10: { n: 1, f: Math.log10 },
    round: { n: 1, f: Math.round },
    floor: { n: 1, f: Math.floor },
    ceil:  { n: 1, f: Math.ceil },
    min:   { n: -1, f: Math.min },
    max:   { n: -1, f: Math.max },
    hypot: { n: -1, f: Math.hypot }
  };
  const EXPR_CONSTS = { pi: Math.PI };

  // Typographic lookalikes that text copied from Word, PDFs, web pages or chat brings along,
  // mapped to what they mean in a formula. The tokenizer accepts them (so files and the JSON
  // editor work too), and parseRawInput / pasting store the plain-ASCII form.
  const EXPR_LOOKALIKES = {
    '\u2212': '-', '\u2013': '-', '\u2014': '-', '\u2012': '-', '\u2010': '-', '\u2011': '-',
    '\uFE63': '-', '\uFF0D': '-',                                        // minus, dashes, hyphens
    '\uFF0B': '+', '\uFE62': '+',
    '\u00D7': '*', '\u22C5': '*', '\u00B7': '*', '\u2219': '*', '\u2715': '*', '\u2217': '*', '\uFF0A': '*',
    '\u00F7': '/', '\u2215': '/', '\u2044': '/', '\uFF0F': '/',
    '\uFF3E': '^', '\u02C6': '^',
    '\uFF08': '(', '\uFF09': ')', '\uFF0C': ',',
    '\u03C0': 'pi', '\u00B2': '^2', '\u00B3': '^3',
    '\u00B0': ' ',                                    // 30° — angles are in degrees anyway
    '\u200B': '', '\u200C': '', '\u200D': '', '\u2060': '', '\uFEFF': '', '\u00AD': ''   // invisible
  };
  const LOOKALIKE_RE = new RegExp(`[${Object.keys(EXPR_LOOKALIKES).join('')}]`, 'g');
  const normalizeExprText = text => String(text).replace(LOOKALIKE_RE, c => EXPR_LOOKALIKES[c]);

  function tokenizeExpr(src) {
    // -> [{ t: 'num'|'id'|'op', v, s, e }]  (s/e = source offsets, used for rewriting)
    const toks = [];
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      if (/\s/.test(c)) { i++; continue; }
      const rest = src.slice(i);
      let m;
      if ((m = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(rest))) {
        toks.push({ t: 'num', v: parseFloat(m[0]), s: i, e: i + m[0].length }); i += m[0].length; continue;
      }
      if ((m = /^[A-Za-z_]\w*/.exec(rest))) {
        toks.push({ t: 'id', v: m[0], s: i, e: i + m[0].length }); i += m[0].length; continue;
      }
      if (rest.startsWith('**')) { toks.push({ t: 'op', v: '^', s: i, e: i + 2 }); i += 2; continue; }
      if ('+-*/^(),'.includes(c)) { toks.push({ t: 'op', v: c, s: i, e: i + 1 }); i++; continue; }
      if (Object.hasOwn(EXPR_LOOKALIKES, c)) {    // its ASCII meaning, spanning the one source char
        tokenizeExpr(EXPR_LOOKALIKES[c]).forEach(t => toks.push({ ...t, s: i, e: i + 1 }));
        i++; continue;
      }
      const code = 'U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
      throw new Error(/[\x21-\x7e]/.test(c) ? `unexpected character '${c}'` : `unexpected character '${c}' (${code})`);
    }
    return toks;
  }

  const STEPS = Symbol('steps');     // scope[STEPS] = { scopes, xs, disturb }: the sweep a measurement runs over

  function _compileExpr(src, measures = null) {
    // Grammar: add := mul (('+'|'-') mul)* ; mul := unary (('*'|'/') unary)* ;
    //          unary := ('-'|'+') unary | pow ; pow := primary ('^' unary)? ;
    //          primary := number | name | func '(' args ')' | '(' add ')'
    // so -2^2 = -4 and 2^-1 = 0.5, as in maths.
    // `measures` (measureDef) also allows functions over a whole sweep: see compileMeasure.
    const toks = tokenizeExpr(src);
    if (!toks.length) throw new Error('empty expression');
    let p = 0;
    const vars = new Set(), stepVars = new Set();
    let perStep = false;               // inside a measurement function's arguments
    const isOp = v => p < toks.length && toks[p].t === 'op' && toks[p].v === v;
    const where = () => (p < toks.length ? `'${src.slice(toks[p].s)}'` : 'end of expression');
    const expect = v => { if (!isOp(v)) throw new Error(`expected '${v}' at ${where()}`); p++; };

    function add() {
      let left = mul();
      while (isOp('+') || isOp('-')) {
        const op = toks[p++].v, a = left, b = mul();
        left = op === '+' ? s => a(s) + b(s) : s => a(s) - b(s);
      }
      return left;
    }
    function mul() {
      let left = unary();
      while (isOp('*') || isOp('/')) {
        const op = toks[p++].v, a = left, b = unary();
        left = op === '*' ? s => a(s) * b(s) : s => a(s) / b(s);
      }
      return left;
    }
    function unary() {
      if (isOp('-')) { p++; const a = unary(); return s => -a(s); }
      if (isOp('+')) { p++; return unary(); }
      return pow();
    }
    function pow() {
      const base = primary();
      if (isOp('^')) { p++; const ex = unary(); return s => Math.pow(base(s), ex(s)); }
      return base;
    }
    function primary() {
      if (p >= toks.length) throw new Error('unexpected end of expression');
      const t = toks[p];
      if (t.t === 'num') { p++; const v = t.v; return () => v; }
      if (t.t === 'id') {
        p++;
        if (isOp('(')) {
          p++;
          const whole = measures && measures(t.v) ? measureCall(t.v, measures(t.v)) : null;
          if (whole) return whole;
          if (!Object.hasOwn(EXPR_FUNCS, t.v)) throw new Error(unknownFunction(t.v, !!measures));
          const fn = EXPR_FUNCS[t.v];
          const args = [];
          if (!isOp(')')) { args.push(add()); while (isOp(',')) { p++; args.push(add()); } }
          expect(')');
          if (fn.n >= 0 ? args.length !== fn.n : args.length < 1) {
            const want = fn.n >= 0 ? fn.n : 'at least 1';
            throw new Error(`${t.v}() takes ${want} argument${fn.n === 1 ? '' : 's'}`);
          }
          const f = fn.f;
          return s => f(...args.map(a => a(s)));
        }
        if (Object.hasOwn(EXPR_CONSTS, t.v)) { const v = EXPR_CONSTS[t.v]; return () => v; }
        const name = t.v;
        (perStep ? stepVars : vars).add(name);
        return s => {
          const v = s[name];
          if (typeof v !== 'number') throw new Error(`unknown name '${name}'`);
          return v;
        };
      }
      if (t.t === 'op' && t.v === '(') { p++; const e = add(); expect(')'); return e; }
      throw new Error(`unexpected '${t.v}'`);
    }

    function measureCall(name, def) {
      // name( … ) with its arguments evaluated at every step, just after the '('. null = min / max
      // with several arguments, or inside another measurement: the ordinary function.
      const ordinary = Object.hasOwn(EXPR_FUNCS, name);
      if (perStep) {
        if (ordinary) return null;
        throw new Error(`${name}() can't be used inside another measurement`);
      }
      if (ordinary) {                    // several arguments, e.g. max(mean(a), mean(b))
        let depth = 1;
        for (let q = p; q < toks.length && depth; q++) {
          const v = toks[q].t === 'op' ? toks[q].v : '';
          if (v === ',' && depth === 1) return null;
          depth += (v === '(') - (v === ')');
        }
      }
      const args = [];
      perStep = true;
      try {
        if (!isOp(')')) { args.push(add()); while (isOp(',')) { p++; args.push(add()); } }
      } finally { perStep = false; }
      expect(')');
      if (args.length !== def.args.length) throw new Error(`${name}() takes ${def.args.length} argument${def.args.length === 1 ? '' : 's'}`);
      return s => {
        const { scopes, xs, disturb } = s[STEPS];
        const perStepValues = (a, at, when = '') => {
          const v = at.map(a), gaps = v.filter(x => !Number.isFinite(x)).length;
          if (gaps) throw new Error(`undefined at ${gaps} of ${v.length} steps${when}`);
          return v;
        };
        const vals = args.map((a, i) => {
          if (def.args[i] === 'c') return a(scopes[0]);
          const v = perStepValues(a, scopes);
          if (def.args[i] !== 'd') return v;
          return (kind, mT) => {
            if (!(mT >= 0)) throw new Error(`${name}(): the field must be 0 or more (mT)`);
            return disturb(kind, mT).map(pair => pair.map(at => perStepValues(a, at, ' with the disturbance').map((x, k) => x - v[k])));
          };
        });
        return def.f(...vals, xs);
      };
    }

    const fn = add();
    if (p < toks.length) throw new Error(`unexpected ${where()}`);
    return { fn, vars, stepVars };
  }

  const _exprCache = new Map();
  function compileExpr(src) {
    // -> { fn, vars } or { error }. Cached: the same strings are re-evaluated on every edit.
    const key = String(src);
    let c = _exprCache.get(key);
    if (!c) {
      try { c = _compileExpr(key); } catch (err) { c = { error: err.message }; }
      if (_exprCache.size > 5000) _exprCache.clear();
      _exprCache.set(key, c);
    }
    return c;
  }

  function evalExpr(src, scope) {
    // scope: object of name -> number (null-prototype, so 'constructor' etc. are not names).
    const c = compileExpr(src);
    if (c.error) return { error: c.error };
    let v;
    try { v = c.fn(scope); } catch (err) { return { error: err.message }; }
    if (!Number.isFinite(v)) return { error: 'result is not a finite number' };
    return { value: v };
  }

  // What the user typed into a numeric field: a plain number is stored as a number (so
  // configs without expressions look exactly as before); anything else as an expression.
  const PLAIN_NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
  function parseRawInput(text) {
    const t = normalizeExprText(text).trim();     // so a pasted "−5" is the number -5
    return PLAIN_NUMBER.test(t) ? parseFloat(t) : t;
  }

  function nameProblem(name) {
    // Why `name` can't be a parameter / expression variable (null if it can).
    if (!/^[A-Za-z_]\w*$/.test(name)) return 'use letters, digits and _ (not starting with a digit)';
    if (Object.hasOwn(EXPR_FUNCS, name) || Object.hasOwn(EXPR_CONSTS, name)) return `'${name}' is a built-in function or constant`;
    if (/^S\d+$/.test(name)) return `'${name}' is reserved for sensor values`;
    if (/^dof[A-Z]$/.test(name)) return `'${name}' is reserved for DOF values`;
    return null;
  }

  function resolveParams(params, overrides) {
    // -> { scope (name -> value), errors (path -> message) }. Parameters may use each other
    // in any order; `overrides` (name -> number) replace a parameter's own value — used by
    // parameter DOFs, whose slider drives the parameter.
    const scope = Object.create(null);
    const errors = new Map();
    const byName = new Map();
    params.forEach((p, i) => {
      const name = p.name ?? '';
      const prob = nameProblem(name);
      if (prob) { errors.set(`params.${i}.name`, prob); return; }
      if (byName.has(name)) { errors.set(`params.${i}.name`, `duplicate name '${name}'`); return; }
      byName.set(name, i);
    });

    const status = new Map();   // name -> 'visiting' | 'ok' | 'failed'
    function resolve(name) {
      const st = status.get(name);
      if (st === 'ok') return 'ok';
      if (st === 'failed') return 'failed';
      if (st === 'visiting') return 'cycle';
      const i = byName.get(name), path = `params.${i}.value`;
      const fail = msg => { errors.set(path, msg); status.set(name, 'failed'); return 'failed'; };
      if (overrides && Object.hasOwn(overrides, name)) {
        scope[name] = overrides[name]; status.set(name, 'ok'); return 'ok';
      }
      status.set(name, 'visiting');
      const raw = params[i].value;
      if (typeof raw === 'number') {
        if (!Number.isFinite(raw)) return fail('not a finite number');
        scope[name] = raw; status.set(name, 'ok'); return 'ok';
      }
      const c = compileExpr(raw ?? '');
      if (c.error) return fail(c.error);
      for (const v of c.vars) {
        if (!byName.has(v)) continue;                 // reported by evalExpr as unknown
        const r = resolve(v);
        if (r === 'cycle')  return fail(`circular reference through '${v}'`);
        if (r === 'failed') return fail(`uses '${v}', which has an error`);
      }
      const r = evalExpr(raw, scope);
      if (r.error) return fail(r.error);
      scope[name] = r.value; status.set(name, 'ok'); return 'ok';
    }
    byName.forEach((_, name) => resolve(name));
    return { scope, errors };
  }

  // Keys whose values are labels / enums, never numbers. Booleans pass through untouched.
  const STRING_KEYS  = new Set(['name', 'shape', 'polarization', 'type', 'param', 'description']);
  const INTEGER_KEYS = new Set(['steps', 'polePairs']);

  function getAtPath(obj, path) {
    let cur = obj;
    for (const k of path.split('.')) {
      if (cur == null) return undefined;
      cur = cur[isNaN(k) ? k : +k];
    }
    return cur;
  }

  function resolveTree(node, path, key, scope, errors, prev) {
    if (Array.isArray(node)) return node.map((v, i) => resolveTree(v, `${path}.${i}`, key, scope, errors, prev));
    if (node && typeof node === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        const p = path ? `${path}.${k}` : k;
        out[k] = STRING_KEYS.has(k) ? v : resolveTree(v, p, k, scope, errors, prev);
      }
      return out;
    }
    if (typeof node !== 'string') return node;           // number / boolean / null
    const r = evalExpr(node, scope);
    let err = r.error;
    if (!err && INTEGER_KEYS.has(key) && Math.abs(r.value - Math.round(r.value)) > 1e-9) {
      err = `must be a whole number (got ${fmtNum(r.value)})`;
    }
    if (!err) return INTEGER_KEYS.has(key) ? Math.round(r.value) : r.value;
    errors.set(path, err);
    // Keep the last good value so the scene doesn't collapse while an expression is being
    // typed; sweeps are blocked anyway while any field has an error.
    const last = prev ? getAtPath(prev, path) : undefined;
    return typeof last === 'number' ? last : 0;
  }

  function resolveConfig(cfg, steps, prev) {
    // -> { state, errors }. `steps` = slider step per DOF (only parameter DOFs use it here).
    // Pass 1 evaluates everything with the parameters' own values. Parameter DOFs then
    // override their parameter with the slider value, and pass 2 re-evaluates with that.
    // Every DOF's from/to/steps are always taken from pass 1, so a slider's range never
    // depends on a parameter that another slider is moving.
    const errors = new Map();
    const params = cfg.params || [];
    const body = { fixtures: cfg.fixtures, sensors: cfg.sensors, dofs: cfg.dofs };
    const base = resolveParams(params, null);
    base.errors.forEach((m, p) => errors.set(p, m));
    const pass1 = resolveTree(body, '', '', base.scope, errors, prev);

    const overrides = {};
    pass1.dofs.forEach((d, k) => {
      if (d.type !== 'parameter' || !d.param) return;
      const step = Math.min(Math.max(0, (steps && steps[k]) || 0), d.steps);
      overrides[d.param] = dofValueAt(d, step);
    });

    let st = pass1, scope = base.scope;
    if (Object.keys(overrides).length) {
      const ov = resolveParams(params, overrides);
      scope = ov.scope;
      st = resolveTree(body, '', '', scope, errors, prev);
      st.dofs.forEach((d, k) => {
        d.from = pass1.dofs[k].from; d.to = pass1.dofs[k].to; d.steps = pass1.dofs[k].steps;
      });
    }
    st.params = scope;          // resolved parameter values (with overrides applied)
    return { state: st, errors };
  }

  function fmtNum(v) {
    return Number.isFinite(v) ? String(+v.toPrecision(6)) : '?';
  }

  function renumberSensorRefs(src, removed) {
    // Rewrite S<k> references in an output expression after sensor `removed` was deleted:
    // higher indices shift down; references to the removed sensor become an unknown name
    // (S<k>_removed), so they show up as an error rather than silently reading another sensor.
    return renumberRefs(src, removed, /^S(\d+)$/, m => +m[1], k => `S${k}`);
  }

  function renumberDofRefs(src, removed) {
    // Same for dofA/dofB/… after DOF `removed` was deleted (dofC -> dofB, dofB -> dofB_removed).
    return renumberRefs(src, removed, /^dof([A-Z])$/, m => m[1].charCodeAt(0) - 65, k => `dof${dofLabel(k)}`);
  }

  function renumberRefs(src, removed, re, indexOf, nameOf) {
    if (typeof src !== 'string') return src;
    let toks;
    try { toks = tokenizeExpr(src); } catch { return src; }
    let out = '', last = 0;
    for (const t of toks) {
      const m = t.t === 'id' ? re.exec(t.v) : null;
      if (!m) continue;
      const k = indexOf(m);
      const rep = k === removed ? `${nameOf(k)}_removed` : k > removed ? nameOf(k - 1) : null;
      if (rep === null) continue;
      out += src.slice(last, t.s) + rep;
      last = t.e;
    }
    return out + src.slice(last);
  }



  // ---- Poses ----

  function magnetOrientationQuat(m) {
    // Body rotation of a magnet within its fixture, from orientation {ax,ay,az,angle(deg)}.
    const o = m.orientation || { ax: 0, ay: 1, az: 0, angle: 0 };
    const axis = new THREE.Vector3(o.ax, o.ay, o.az);
    if (axis.lengthSq() < 1e-10) axis.set(0, 1, 0); else axis.normalize();
    return new THREE.Quaternion().setFromAxisAngle(axis, (o.angle || 0) * Math.PI / 180);
  }

  function magLocalDir(m) {
    // Magnetization direction in the magnet's LOCAL frame (unit vector).
    // Cuboid: explicit vector — it has no symmetry axis, so axial/diametric does not apply.
    // Others: derived from the symmetry-based polarization mode.
    if (m.shape === 'cuboid') {
      const d = new THREE.Vector3(m.magDir.x, m.magDir.y, m.magDir.z);
      return d.lengthSq() < 1e-10 ? new THREE.Vector3(0, 0, 1) : d.normalize();
    }
    const a = (m.polAngle || 0) * Math.PI / 180;
    return m.polarization === 'axial'
      ? new THREE.Vector3(0, 0, 1)
      : new THREE.Vector3(Math.cos(a), Math.sin(a), 0);
  }

  function magnetLocalToFixture(m) {
    // Matrix4 that maps the magnet local frame into the fixture frame: T(position) · R(orientation).
    const m4 = new THREE.Matrix4().makeRotationFromQuaternion(magnetOrientationQuat(m));
    m4.setPosition(m.position.x, m.position.y, m.position.z);
    return m4;
  }

  function dofValueAt(dof, step) {
    return dof.from + (step / Math.max(dof.steps, 1)) * (dof.to - dof.from);
  }

  function dofOffsetMatrix(dof, step) {
    const val = dof.from + (step / Math.max(dof.steps, 1)) * (dof.to - dof.from);
    const m4  = new THREE.Matrix4();

    if (dof.type.includes('rotation')) {
      const axis = new THREE.Vector3(dof.x, dof.y, dof.z);
      if (axis.lengthSq() < 1e-10) return m4;
      axis.normalize();
      const p   = new THREE.Vector3(dof.px ?? 0, dof.py ?? 0, dof.pz ?? 0);
      const rad = val * (Math.PI / 180);
      const T1  = new THREE.Matrix4().makeTranslation(-p.x, -p.y, -p.z);
      const R   = new THREE.Matrix4().makeRotationAxis(axis, rad);
      const T2  = new THREE.Matrix4().makeTranslation(p.x, p.y, p.z);
      m4.multiplyMatrices(T2, R).multiply(T1);
    } else {
      const dir = new THREE.Vector3(dof.x, dof.y, dof.z);
      if (dir.lengthSq() < 1e-10) return m4;
      dir.normalize();
      m4.makeTranslation(dir.x * val, dir.y * val, dir.z * val);
    }
    return m4;
  }

  function fixtureBaseMatrix(fi, st) {
    // base = T(origin) * R(orientation): the fixture's pose before any DOF moves it.
    const fx  = st.fixtures[fi];
    const fo  = fx.origin;
    const ori = fx.orientation;
    const result = new THREE.Matrix4().makeTranslation(fo.x, fo.y, fo.z);
    const axLen = Math.hypot(ori.ax, ori.ay, ori.az);
    if (axLen > 1e-10 && Math.abs(ori.angle) > 1e-10) {
      const axis = new THREE.Vector3(ori.ax / axLen, ori.ay / axLen, ori.az / axLen);
      result.multiply(new THREE.Matrix4().makeRotationAxis(axis, ori.angle * Math.PI / 180));
    }
    return result;
  }

  function dofFrameMatrix(k, fi, steps, st) {
    // Matrix taking DOF k's own coordinates (its axis position px/py/pz and direction x/y/z)
    // to world, as that DOF acts on fixture fi in fixtureWorldMatrix: a world DOF is only
    // affected by the world DOFs applied after it; a local DOF lives in the fixture frame as
    // moved by the local DOFs before it, then carried by every world DOF.
    const d = st.dofs[k];
    const drives = e => e.type !== 'parameter' && e.fixtures.includes(fi);
    const isWorld = e => e.type.startsWith('world-');
    const A = new THREE.Matrix4();
    if (isWorld(d)) {
      st.dofs.forEach((e, j) => { if (j > k && drives(e) && isWorld(e)) A.premultiply(dofOffsetMatrix(e, steps[j])); });
      return A;
    }
    A.copy(fixtureBaseMatrix(fi, st));
    st.dofs.forEach((e, j) => { if (j < k && drives(e) && !isWorld(e)) A.multiply(dofOffsetMatrix(e, steps[j])); });
    st.dofs.forEach((e, j) => { if (drives(e) && isWorld(e)) A.premultiply(dofOffsetMatrix(e, steps[j])); });
    return A;
  }

  function fixtureWorldMatrix(fi, steps, st) {
    // World pose of fixture `fi` in the resolved config `st`. `steps` = one step value per DOF.
    // Parameter DOFs move nothing here (they act through resolveConfig instead).
    const result = fixtureBaseMatrix(fi, st);

    // A DOF acts on this fixture only if its `fixtures` list includes fi.
    // Two passes preserve the original A-then-B order: locals post-multiply the base, then
    // worlds pre-multiply the result.
    st.dofs.forEach((d, k) => {
      if (d.type === 'parameter' || !d.fixtures.includes(fi) || d.type.startsWith('world-')) return;
      result.multiply(dofOffsetMatrix(d, steps[k]));
    });
    st.dofs.forEach((d, k) => {
      if (d.type === 'parameter' || !d.fixtures.includes(fi) || !d.type.startsWith('world-')) return;
      result.premultiply(dofOffsetMatrix(d, steps[k]));
    });
    return result;
  }


  // ---- Sweeps ----

  function magnetDims(m) {
    // Shape-specific dimensions for the backend payload (mm).
    if (m.shape === 'cuboid') return { sx: m.sx, sy: m.sy, sz: m.sz };
    if (m.shape === 'ring')   return { innerDiameter: m.innerDiameter, outerDiameter: m.outerDiameter, height: m.height };
    if (m.shape === 'sphere') return { diameter: m.diameter };
    return { diameter: m.diameter, height: m.height };
  }

  const _poseP = new THREE.Vector3(), _poseQ = new THREE.Quaternion(), _poseS = new THREE.Vector3();
  function magnetWorldPose(fi, m, steps, st) {
    // World position + orientation (quaternion) of one magnet on fixture `fi` at a given pose.
    // `steps` = one step value per DOF (indexed like st.dofs); `st` = a resolved config.
    // l2w = fixtureWorldMatrix(fi) · magnetLocalToFixture  (both reused from the field/pose sections).
    const l2w = new THREE.Matrix4().multiplyMatrices(fixtureWorldMatrix(fi, steps, st), magnetLocalToFixture(m));
    l2w.decompose(_poseP, _poseQ, _poseS);
    return { position: [_poseP.x, _poseP.y, _poseP.z], quaternion: [_poseQ.x, _poseQ.y, _poseQ.z, _poseQ.w] };
  }

  function magnetEntries(st) {
    // Flatten every fixture's magnets into backend payload stubs, tracking the owning
    // fixture index so each magnet is posed by its own fixtureWorldMatrix.
    const entries = [];   // { fi, m, payload }
    st.fixtures.forEach((f, fi) => {
      f.magnets.forEach(m => {
        const payload = {
          shape: m.shape, polarization: m.polarization, Br: m.Br,
          polAngle: m.polAngle, polePairs: m.polePairs, poleSplit: m.poleSplit || false,
          dims: magnetDims(m), position: [], orientation: []
        };
        if (m.shape === 'cuboid') {
          const d = magLocalDir(m);
          payload.magDir = [d.x, d.y, d.z];   // unit vector in the magnet local frame
        }
        entries.push({ fi, m, payload });
      });
    });
    return entries;
  }

  function sensorPayload(st) {
    return st.sensors.map(s => ({
      position: [s.position.x, s.position.y, s.position.z],
      axis:     [s.axis.x, s.axis.y, s.axis.z]
    }));
  }

  function buildSweep(cfg, dofIndex, fixedSteps, prev = null) {
    // The /api/field request for sweeping DOF `dofIndex` of the raw config `cfg` across steps
    // 0..dof.steps, holding every other DOF at the step given in `fixedSteps` (one per DOF).
    // -> { body, n, xs, paramScopes, axes, dofHeld, dofIndex, errors }: xs = DOF values,
    // paramScopes[i] = parameter values at step i (output expressions may use them), errors =
    // the config's expression errors at the held steps. `prev`: see resolveTree.
    //
    // Motion DOF: the geometry is fixed, only poses change -> ONE request with a pose path.
    // Parameter DOF: the geometry itself can change per step (a size, Br, a sensor position)
    //   -> the config is re-resolved at every step and sent as one frame per step.
    const steps = fixedSteps.slice();   // per-DOF held steps; swept DOF overridden each iteration
    const { state: base, errors } = resolveConfig(cfg, steps, prev);
    const dof   = base.dofs[dofIndex];
    const n     = dof.steps + 1;
    const xs    = new Float64Array(n);
    for (let i = 0; i < n; i++) xs[i] = dofValueAt(dof, i);
    // Physical value of every DOF during this sweep (null = the swept one, whose value is xs[i]);
    // exposed to output formulas as dofA, dofB, …
    const dofHeld = base.dofs.map((d, k) => (k === dofIndex ? null : dofValueAt(d, steps[k] ?? 0)));

    let body, paramScopes, axes;       // axes[i] = every sensor's unit axis at step i
    const unitAxes = st => st.sensors.map(({ axis: a }) => { const n = Math.hypot(a.x, a.y, a.z) || 1; return [a.x / n, a.y / n, a.z / n]; });
    if (dof.type === 'parameter') {
      const frames = [];
      paramScopes = [];
      axes = [];
      for (let i = 0; i < n; i++) {
        steps[dofIndex] = i;
        const st = resolveConfig(cfg, steps, prev).state;
        paramScopes.push(st.params);
        axes.push(unitAxes(st));
        const entries = magnetEntries(st);
        entries.forEach(({ fi, m, payload }) => {
          const pose = magnetWorldPose(fi, m, steps, st);
          payload.position.push(pose.position);
          payload.orientation.push(pose.quaternion);
        });
        frames.push({ nSteps: 1, magnets: entries.map(e => e.payload), sensors: sensorPayload(st) });
      }
      body = { frames };
    } else {
      const entries = magnetEntries(base);
      for (let i = 0; i < n; i++) {
        steps[dofIndex] = i;
        entries.forEach(({ fi, m, payload }) => {
          const pose = magnetWorldPose(fi, m, steps, base);
          payload.position.push(pose.position);
          payload.orientation.push(pose.quaternion);
        });
      }
      body = { nSteps: n, magnets: entries.map(e => e.payload), sensors: sensorPayload(base) };
      paramScopes = new Array(n).fill(base.params);
      axes = new Array(n).fill(unitAxes(base));
    }

    return { body, n, xs, paramScopes, axes, dofHeld, dofIndex, errors };
  }

  async function computeSweep(cfg, dofIndex, fixedSteps, request, prev = null) {
    // A complete sweep: builds it, has `request(body)` compute the field, and returns
    // { n, xs, results, paramScopes, axes, dofHeld, dofIndex }, results[s] = Float64Array per sensor.
    const { body, errors, ...sweep } = buildSweep(cfg, dofIndex, fixedSteps, prev);
    sweep.results = (await request(body)).map(arr => Float64Array.from(arr));
    return sweep;
  }

  async function computePoint(cfg, steps, request, prev = null) {
    // The reading of every sensor (mT) with each DOF at the step given in `steps`: the same numbers
    // a sweep has there, without sweeping. -> Float64Array, one value per sensor.
    const st = resolveConfig(cfg, steps, prev).state;
    const magnets = magnetEntries(st).map(({ fi, m, payload }) => {
      const pose = magnetWorldPose(fi, m, steps, st);
      return { ...payload, position: [pose.position], orientation: [pose.quaternion] };
    });
    return Float64Array.from(await request({ nSteps: 1, magnets, sensors: sensorPayload(st) }), r => r[0]);
  }

  function sweepProblem(st, i) {
    // Why DOF i of the resolved config `st` can't be swept meaningfully (null => it can).
    // Expression errors are the caller's business (resolveConfig returns them).
    const dof = st.dofs[i];
    const totalMagnets = st.fixtures.reduce((sum, f) => sum + f.magnets.length, 0);
    if (!totalMagnets)         return 'Add a magnet to simulate';
    if (!st.sensors.length) return 'Add a sensor to simulate';
    if (!(dof.steps >= 1))     return 'Steps must be ≥ 1';
    if (Math.abs(dof.to - dof.from) < 1e-12) return 'Empty range (from = to)';
    if (dof.type === 'parameter') {
      if (!dof.param) return 'Choose the parameter this DOF sets';
      if (!(dof.param in st.params)) return `Unknown parameter '${dof.param}'`;
      const other = st.dofs.findIndex((d, k) => k !== i && d.type === 'parameter' && d.param === dof.param);
      if (other !== -1) return `Parameter '${dof.param}' is also set by DOF ${dofLabel(other)}`;
      return null;
    }
    if (Math.hypot(dof.x, dof.y, dof.z) < 1e-10) return 'Direction / axis is zero';
    if (!dof.fixtures.some(fi => fi >= 0 && fi < st.fixtures.length))
      return 'DOF drives no fixture';
    return null;
  }

  // ---- Outputs and export ----

  function usableSensorNames(cfg) {
    // -> { names: [name|null per sensor], warnings: Map(path -> message) }.
    // A sensor name is usable in output formulas if it is a valid identifier, not reserved,
    // not a parameter name and not shared with another sensor. Otherwise it stays a label.
    const paramNames = new Set(cfg.params.map(p => p.name));
    const counts = new Map();
    cfg.sensors.forEach(s => { if (s.name) counts.set(s.name, (counts.get(s.name) || 0) + 1); });
    const warnings = new Map();
    const names = cfg.sensors.map((s, i) => {
      const n = (s.name || '').trim();
      if (!n) return null;
      const why = nameProblem(n) || (paramNames.has(n) ? `'${n}' is also a parameter name`
                : counts.get(s.name) > 1 ? `another sensor is also named '${n}'` : null);
      if (why) { warnings.set(`sensors.${i}.name`, `Label only — not usable in outputs: ${why}. Use S${i}.`); return null; }
      return n;
    });
    return { names, warnings };
  }

  function usableOutputNames(cfg) {
    // -> { names: [name|null per output], warnings }. Like sensor names: an output's name can be
    // used in other output formulas if it is a valid identifier, not reserved, not a parameter
    // or usable sensor name, and not shared with another output. Otherwise it is a label only.
    const taken = new Set([...cfg.params.map(p => p.name), ...usableSensorNames(cfg).names.filter(Boolean)]);
    const counts = new Map();
    cfg.outputs.forEach(o => { const n = (o.name || '').trim(); if (n) counts.set(n, (counts.get(n) || 0) + 1); });
    const warnings = new Map();
    const names = cfg.outputs.map((o, i) => {
      const n = (o.name || '').trim();
      if (!n) return null;
      const why = nameProblem(n) || (taken.has(n) ? `'${n}' is also a parameter or sensor name`
                : counts.get(n) > 1 ? `another output is also named '${n}'` : null);
      if (why) { warnings.set(`outputs.${i}.name`, `Label only — other outputs can't use it: ${why}.`); return null; }
      return n;
    });
    return { names, warnings };
  }

  function outputPlan(cfg) {
    // Dependency order of the outputs (an output may use other outputs by name, in any order).
    // -> { order: [index…] (each after the outputs it uses), deps: [[index…]…], errors: Map }.
    // Outputs on a circular chain are left out of `order` and get an error.
    const { names } = usableOutputNames(cfg);
    const byName = new Map();
    names.forEach((n, i) => { if (n) byName.set(n, i); });
    const deps = cfg.outputs.map(o => {
      const c = compileExpr(o.expr ?? '');
      return c.error ? [] : [...c.vars].filter(v => byName.has(v)).map(v => byName.get(v));
    });
    const errors = new Map(), order = [], mark = new Array(deps.length).fill(0);   // 0 new, 1 visiting, 2 done
    const visit = (i, path) => {
      if (mark[i] === 2) return true;
      if (mark[i] === 1) {
        const loop = [...path.slice(path.indexOf(i)), i].map(k => names[k]).join(' → ');
        path.slice(path.indexOf(i)).forEach(k => errors.set(`outputs.${k}.expr`, `circular reference: ${loop}`));
        return false;
      }
      mark[i] = 1;
      const ok = deps[i].every(d => visit(d, [...path, i]));
      mark[i] = 2;
      // An output that merely uses one on a loop is still evaluated (it reports that use).
      if (!errors.has(`outputs.${i}.expr`)) order.push(i);
      return ok;
    };
    deps.forEach((_, i) => visit(i, []));
    return { order, deps, errors };
  }

  function outputProblems(cfg, params) {
    // Validate output formulas without a sweep (`params` = resolved parameter values): syntax, every name must exist, no circular use.
    const errors = new Map();
    const known = new Set(Object.keys(params));
    cfg.sensors.forEach((_, i) => known.add(`S${i}`));
    cfg.dofs.forEach((_, k) => known.add(`dof${dofLabel(k)}`));
    usableSensorNames(cfg).names.forEach(n => { if (n) known.add(n); });
    usableOutputNames(cfg).names.forEach(n => { if (n) known.add(n); });
    cfg.outputs.forEach((o, i) => {
      const c = compileExpr(o.expr ?? '');
      if (c.error) { errors.set(`outputs.${i}.expr`, c.error); return; }
      const unknown = [...c.vars].filter(v => !known.has(v));
      if (unknown.length) errors.set(`outputs.${i}.expr`, `unknown name '${unknown[0]}'`);
    });
    outputPlan(cfg).errors.forEach((msg, path) => { if (!errors.has(path)) errors.set(path, msg); });
    return errors;
  }

  function unwrapDeg(vals) {
    // Remove ±360° jumps (e.g. atan2 crossing ±180°) so an angle plots as one continuous line.
    const out = new Float64Array(vals.length);
    let offset = 0, prev = NaN;
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i];
      if (Number.isFinite(v) && Number.isFinite(prev)) {
        const d = v - prev;
        if (d > 180) offset -= 360 * Math.round(d / 360);
        else if (d < -180) offset += 360 * Math.round(-d / 360);
      }
      if (Number.isFinite(v)) prev = v;
      out[i] = v + offset;
    }
    return out;
  }

  function sweepScopes(cfg, sweep, normal = null) {
    // Computes every output of a finished sweep. -> { scopes (per step: name -> value of sensors,
    // parameters, DOFs and outputs), result(i) = output i's { values, error, fit (if calibrated) } }.
    // `normal` = sweepScopes() of the undisturbed sweep, when this one has disturbed readings: each
    // calibration then keeps the curve fitted without the disturbance (a device isn't recalibrated
    // for it), and unwrapped angles stay next to their undisturbed value.

    // Outputs are computed in dependency order (outputPlan), all of them, so
    // an output may use another one that is not shown in this sweep; the value it sees is the
    // other output's final one (after unwrap and calibration).
    const { names } = usableSensorNames(cfg);
    const outNames = usableOutputNames(cfg).names;
    const plan = outputPlan(cfg);
    const scopes = Array.from({ length: sweep.n }, (_, i) => {
      const scope = Object.create(sweep.paramScopes[i] || null);
      (sweep.dofHeld || []).forEach((v, k) => { scope[`dof${dofLabel(k)}`] = v === null ? sweep.xs[i] : v; });
      sweep.results.forEach((arr, si) => {
        scope[`S${si}`] = arr[i];
        if (names[si]) scope[names[si]] = arr[i];
      });
      return scope;
    });
    const computed = new Map();   // output index -> { values, raw (before calibration), error }
    const evalOne = index => {
      const o = cfg.outputs[index];
      const c = compileExpr(o.expr ?? '');
      if (c.error) return { values: null, error: c.error };
      const bad = plan.deps[index].find(d => !computed.get(d)?.values);
      if (bad !== undefined) return { values: null, error: `uses output '${outNames[bad]}', which has an error` };
      const vals = new Float64Array(sweep.n);
      let firstErr = null, any = false;
      for (let i = 0; i < sweep.n; i++) {
        const r = evalExpr(o.expr, scopes[i]);
        if (r.error) { vals[i] = NaN; if (!firstErr) firstErr = r.error; }
        else { vals[i] = r.value; any = true; }
      }
      if (!any) return { values: null, error: firstErr };
      const was = normal && normal.result(index);
      const done = !o.unwrap ? vals : was?.raw ? vals.map((v, i) => v + 360 * Math.round((was.raw[i] - v) / 360)) : unwrapDeg(vals);
      if (!o.calibrate) return { values: done, raw: done, error: null };
      const cal = was?.fit ? { ...o.calibrate, frozen: was.fit.terms } : o.calibrate;
      return { raw: done, ...calibrated(cal, Array.from(done), scopes, sweep) };
    };
    plan.order.forEach(index => {
      const res = evalOne(index);
      computed.set(index, res);
      if (res.values && outNames[index]) scopes.forEach((sc, i) => { sc[outNames[index]] = res.values[i]; });
    });
    const result = i => computed.get(i) || { values: null, error: plan.errors.get(`outputs.${i}.expr`) || 'not evaluated' };
    return { scopes, result };
  }

  function calibrated(cal, x, scopes, sweep) {
    // Output values x -> { values: polynomial(x), error, fit: { terms: [[power, coefficient]],
    // maxError (against the real DOF position), reversed (x turns back: no curve can fix that) } }.
    const letter = dofLabel(cal.dof), target = scopes.map(s => s[`dof${letter}`]);
    let terms = cal.frozen;
    const ok = x.map((_, i) => i).filter(i => Number.isFinite(x[i]));
    if (!terms) {
      if (sweep.dofIndex !== cal.dof) return { values: null, error: `calibrated to DOF ${letter}: only available in its sweep, unless the calibration is frozen` };
      try {
        const pows = powers(cal.degree, cal.odd), { coefs } = polyFit(ok.map(i => x[i]), ok.map(i => target[i]), pows);
        terms = pows.map((p, k) => [p, coefs[k]]);
      } catch (err) { return { values: null, error: `calibration: ${err.message}` }; }
    }
    const values = Float64Array.from(x, v => terms.reduce((sum, [p, c]) => sum + c * Math.pow(v, p), 0));
    const d = diffs(ok.map(i => x[i]));
    return { values, error: null, fit: {
      terms, maxError: maxAbs(ok.map(i => values[i] - target[i])),
      reversed: sweep.dofIndex === cal.dof && !(d.every(v => v > 0) || d.every(v => v < 0)) } };
  }

  function outputFits(cfg, sweep) {
    // Per output: null (not calibrated) or { fit, error } for this sweep.
    const { result } = sweepScopes(cfg, sweep);
    return cfg.outputs.map((o, i) => { const { fit = null, error } = result(i); return o.calibrate ? { fit, error } : null; });
  }

  function disturber(cfg, sweep, normal) {
    // -> (kind, mT) => [[scopes with +, scopes with -], …], one pair per independent disturbance:
    // 'noise' = each sensor on its own is off by mT; 'stray' = a uniform outside field of mT along
    // the world X, Y and Z axes, which each sensor sees through its own axis.
    const done = new Map();
    return (kind, mT) => {
      const key = `${kind} ${mT}`;
      if (done.has(key)) return done.get(key);
      const shifts = kind === 'noise' ? sweep.results.map((_, k) => si => (si === k ? mT : 0))
        : [0, 1, 2].map(k => (si, i) => mT * sweep.axes[i][si][k]);
      const pairs = shifts.map(shift => [1, -1].map(sign => sweepScopes(cfg,
        { ...sweep, results: sweep.results.map((arr, si) => arr.map((v, i) => v + sign * shift(si, i))) }, normal).scopes));
      done.set(key, pairs);
      return pairs;
    };
  }

  function evalOutputs(cfg, sweep) {
    // Evaluate every output formula at every step of a finished sweep.
    // -> [{ name, unit, yaxis, values: Float64Array | null, error }]. A step where the formula
    // is undefined (sqrt of a negative, division by 0) is NaN: a gap in the plot, empty in CSV.
    // Only outputs ticked for this sweep's DOF are returned; `index` keeps each output's
    // colour/name stable.
    const { result } = sweepScopes(cfg, sweep);
    return cfg.outputs.map((o, index) => ({ o, index }))
      .filter(({ o }) => (o.dofs || []).includes(sweep.dofIndex))
      .map(({ o, index }) => ({ ...o, index, ...result(index) }));
  }

  function csvSafe(s) { return String(s).replace(/[^\w.-]+/g, '_'); }

  function buildCSV(cfg, sweep) {
    // Columns: step_index, phys_value, one per sensor (sensor_<i>_mT, or
    // sensor_<i>_<name>_mT when named), then one per output (out_<name>).
    const outs = evalOutputs(cfg, sweep);
    const header = ['step_index', 'phys_value',
      ...sweep.results.map((_, i) => {
        const n = cfg.sensors[i] && cfg.sensors[i].name;
        return n ? `sensor_${i}_${csvSafe(n)}_mT` : `sensor_${i}_mT`;
      }),
      ...outs.map(o => `out_${csvSafe(o.name || `out${o.index}`)}`)
    ].join(',');
    const cell = v => (Number.isFinite(v) ? v.toFixed(6) : '');
    const rows = Array.from({ length: sweep.n }, (_, i) =>
      [i, sweep.xs[i].toFixed(4),
       ...sweep.results.map(arr => arr[i].toFixed(6)),
       ...outs.map(o => (o.values ? cell(o.values[i]) : ''))].join(',')
    );
    return [header, ...rows].join('\n');
  }

  // ---- Studies: measurements over a sweep, across parameter variants ----

  // A measurement is a formula giving ONE number for a whole sweep. It is an ordinary formula plus
  // the functions below, whose arguments are evaluated at every step: maxabs(theta - dofA).
  // `args`: s = a formula with one value per step, c = a single number. f gets those (arrays for s)
  // and xs, the swept DOF's values. min / max count here only with ONE argument; min(a, b) stays the
  // ordinary function. d = a formula to be evaluated again with disturbed readings: f gets
  // changes(kind, mT) -> [[change with +, change with -] per disturbance], each one value per step.
  const diffs = v => Array.from({ length: v.length - 1 }, (_, i) => v[i + 1] - v[i]);
  const least = v => v.reduce((a, b) => Math.min(a, b));
  const most  = v => v.reduce((a, b) => Math.max(a, b));
  const maxAbs = v => most(v.map(Math.abs));
  const rmsOf  = v => Math.sqrt(v.reduce((a, b) => a + b * b, 0) / v.length);
  const slopes = (v, xs) => { const dx = diffs(xs); return diffs(v).map((d, i) => Math.abs(d / dx[i])); };
  const mean = v => v.reduce((a, b) => a + b, 0) / v.length;
  // Besides `args` and `f`, each entry documents itself: the Study tab's add form, explanations and
  // function list are made from it (help.html repeats it; test_app.py checks that it is complete).
  // sig = how to write it; group, title = its place in the lists; says(…arguments as text) = what it
  // gives; read = how to judge the number; goal, limit = the usual ones; unit = 'x' (that of the first
  // argument), 'y', 'pos' (the swept DOF's), 'x/pos' or ''; numbers = [label, starting value] per c.
  const MEASURE_FUNCS = {
    mean: { args: 's', f: mean, group: 'Values', sig: 'mean(x)', title: 'Average', goal: 'none', unit: 'x',
      says: x => `Average of ${x} over the sweep` },
    min: { args: 's', f: least, group: 'Values', sig: 'min(x)', title: 'Smallest value', goal: 'max', unit: 'x',
      says: x => `Smallest value of ${x} in the sweep`, read: 'For a signal strength, this is its weakest point.' },
    max: { args: 's', f: most, group: 'Values', sig: 'max(x)', title: 'Largest value', goal: 'max', unit: 'x',
      says: x => `Largest value of ${x} in the sweep` },
    maxabs: { args: 's', f: maxAbs, group: 'Values', sig: 'maxabs(x)', title: 'Largest size, ignoring the sign', goal: 'min', unit: 'x',
      says: x => `Largest size of ${x} in the sweep, positive or negative`, read: 'For an error, this is the worst case and 0 is perfect.' },
    span: { args: 's', f: v => most(v) - least(v), group: 'Values', sig: 'span(x)', title: 'Range (largest minus smallest)', goal: 'max', unit: 'x',
      says: x => `How much ${x} changes in total: largest minus smallest` },
    rms: { args: 's', f: rmsOf, group: 'Values', sig: 'rms(x)', title: 'Typical size (RMS)', goal: 'min', unit: 'x',
      says: x => `Typical size of ${x} over the sweep (root mean square)`, read: 'Less affected by one bad position than the largest size.' },
    std: { args: 's', f: v => { const m = mean(v); return rmsOf(v.map(x => x - m)); }, group: 'Values', sig: 'std(x)', title: 'Variation around the average', goal: 'min', unit: 'x',
      says: x => `Typical distance of ${x} from its own average (standard deviation)`, read: '0 means it stays constant.' },
    monotonic: { args: 's', f: v => { const d = diffs(v); return +(d.every(x => x > 0) || d.every(x => x < 0)); }, group: 'Shape', sig: 'monotonic(x)', title: 'Always rises or always falls (1 = yes)', goal: 'max', limit: 1, unit: '',
      says: x => `1 if ${x} always rises or always falls, otherwise 0`, read: '1 means every reading belongs to a single position. With a limit of 1, variants that turn back fail.' },
    minslope: { args: 's', f: (v, xs) => least(slopes(v, xs)), group: 'Shape', sig: 'minslope(x)', title: 'Flattest slope', goal: 'max', unit: 'x/pos',
      says: x => `Slope of ${x} where it is flattest`, read: 'Low means small movements are hard to detect there.' },
    maxslope: { args: 's', f: (v, xs) => most(slopes(v, xs)), group: 'Shape', sig: 'maxslope(x)', title: 'Steepest slope', goal: 'max', unit: 'x/pos',
      says: x => `Slope of ${x} where it is steepest` },
    at: { args: 'sc', f: (v, x, xs) => valueAt(v, x, xs), group: 'Positions', sig: 'at(x, position)', title: 'Value at one position', goal: 'none', unit: 'x', numbers: [['position', 'middle']],
      says: (x, p) => `Value of ${x} where the swept DOF is at ${p}` },
    crossing: { args: 'sc', f: (v, level, xs) => crossingOf(v, level, xs), group: 'Positions', sig: 'crossing(x, level)', title: 'Position where it reaches a level', goal: 'none', unit: 'pos', numbers: [['level', 0]],
      says: (x, l) => `First position in the sweep where ${x} reaches ${l}`, read: 'Useful for a switching point. A variant that never reaches the level gets no value.' },
    posmin: { args: 's', f: (v, xs) => xs[v.indexOf(least(v))], group: 'Positions', sig: 'posmin(x)', title: 'Position of the smallest value', goal: 'none', unit: 'pos',
      says: x => `Position where ${x} is smallest`, read: 'Only as exact as the steps of the sweep.' },
    posmax: { args: 's', f: (v, xs) => xs[v.indexOf(most(v))], group: 'Positions', sig: 'posmax(x)', title: 'Position of the largest value', goal: 'none', unit: 'pos',
      says: x => `Position where ${x} is largest`, read: 'Only as exact as the steps of the sweep.' },
    noise: { args: 'dc', f: (changes, mT) => worstChange(changes('noise', mT)), group: 'Robustness', sig: 'noise(x, mT)', title: 'Error caused by sensor noise', goal: 'min', unit: 'x', numbers: [['sensor noise (mT RMS)', 0.05]],
      says: (x, n) => `How much ${x} typically scatters with random noise of ${n} mT on every sensor, at the worst position`,
      read: 'Single readings can be off by about three times this. Take the mT value from the sensor’s data sheet.' },
    stray: { args: 'dc', f: (changes, mT) => worstChange(changes('stray', mT)), group: 'Robustness', sig: 'stray(x, mT)', title: 'Error caused by an outside field', goal: 'min', unit: 'x', numbers: [['outside field (mT)', 0.5]],
      says: (x, n) => `How much ${x} shifts in a uniform outside field of ${n} mT, for the worst direction and position`,
      read: '0 means the formula cancels it, as differences between parallel sensors do. The field of a magnet close by is not uniform, so it can still disturb.' },
    fiterror: { args: 'ssc', f: (x, y, n) => maxAbs(polyFit(x, y, powers(n, false)).residuals), group: 'Accuracy', sig: 'fiterror(x, y, degree)', title: 'Error left after a calibration curve', goal: 'min', unit: 'y', numbers: [['degree', 3]],
      says: (x, y, n) => `Largest error left when ${y} is calculated from ${x} with the best curve of degree ${n}`, read: 'The curve is fitted again for every variant, so this shows how well each one could be calibrated.' },
    oddfiterror: { args: 'ssc', f: (x, y, n) => maxAbs(polyFit(x, y, powers(n, true)).residuals), group: 'Accuracy', sig: 'oddfiterror(x, y, degree)', title: 'Error left after a symmetric curve', goal: 'min', unit: 'y', numbers: [['degree', 3]],
      says: (x, y, n) => `Largest error left when ${y} is calculated from ${x} with the best curve of degree ${n} that has only odd powers`, read: 'For signals that behave the same on both sides of zero.' },
    fitcoef: { args: 'sscc', f: (x, y, n, k) => fitCoef(x, y, n, k, false), group: 'Accuracy', sig: 'fitcoef(x, y, degree, power)', title: 'One factor of a calibration curve', goal: 'none', unit: '', numbers: [['degree', 3], ['power', 1]],
      says: (x, y, n, k) => `Factor of x^${k} in the best curve of degree ${n} that gives ${y} from ${x}` },
    oddfitcoef: { args: 'sscc', f: (x, y, n, k) => fitCoef(x, y, n, k, true), group: 'Accuracy', sig: 'oddfitcoef(x, y, degree, power)', title: 'One factor of a symmetric curve', goal: 'none', unit: '', numbers: [['degree', 3], ['power', 1]],
      says: (x, y, n, k) => `Factor of x^${k} in the best curve of degree ${n} with only odd powers that gives ${y} from ${x}` }
  };
  // Other names people try, accepted as the same function.
  const MEASURE_ALIASES = { average: 'mean', avg: 'mean', stdev: 'std', stddev: 'std', range: 'span', maximum: 'max', minimum: 'min' };
  const measureName = name => (Object.hasOwn(MEASURE_ALIASES, name) ? MEASURE_ALIASES[name] : name);
  const measureDef = name => (Object.hasOwn(MEASURE_FUNCS, measureName(name)) ? MEASURE_FUNCS[measureName(name)] : null);

  function unknownFunction(name, inMeasure) {
    // The message for a function that doesn't exist here, with what was probably meant.
    const low = name.toLowerCase();
    if (!inMeasure && measureDef(low)) return `${name}() works on a whole sweep: use it in a measurement in the Study tab`;
    const known = [...Object.keys(EXPR_FUNCS), ...(inMeasure ? [...Object.keys(MEASURE_FUNCS), ...Object.keys(MEASURE_ALIASES)] : [])];
    const near = known.map(k => [editDistance(low, k), k]).sort((a, b) => a[0] - b[0])[0];
    return `unknown function '${name}'${near[0] <= (low.length > 4 ? 2 : 1) ? `: did you mean ${near[1]}()?` : ''}`;
  }
  function editDistance(a, b) {
    let row = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
      row = next;
    }
    return row[b.length];
  }

  function measureCalls(src) {
    // The measurement functions in a (valid) formula -> [{ name, args: [text], whole }]; whole = it
    // is the entire formula.
    const text = String(src), toks = tokenizeExpr(text), calls = [];
    for (let i = 0; i + 1 < toks.length; i++) {
      if (toks[i].t !== 'id' || toks[i + 1].v !== '(' || !measureDef(toks[i].v)) continue;
      const name = measureName(toks[i].v), args = [];
      let depth = 0, from = toks[i + 1].e, j = i + 1;
      for (; j < toks.length; j++) {
        const { t, v, s, e } = toks[j];
        if (t !== 'op') continue;
        if (v === '(') depth++;
        else if (v === ')' && --depth === 0) { args.push(text.slice(from, s).trim()); break; }
        else if (v === ',' && depth === 1) { args.push(text.slice(from, s).trim()); from = e; }
      }
      if (args.length !== MEASURE_FUNCS[name].args.length) continue;     // max(a, b): the ordinary function
      calls.push({ name, args, whole: i === 0 && j === toks.length - 1 });
      i = j;
    }
    return calls;
  }

  const posUnit = d => (!d || d.type === 'parameter' ? '' : d.type.includes('rotation') ? '°' : 'mm');
  function unitOf(cfg, src) {
    // Unit of a formula that only adds and subtracts signals of one unit; '' when it isn't clear.
    let toks;
    try { toks = tokenizeExpr(src); } catch { return ''; }
    if (toks.some(t => t.t === 'op' && !'+-()'.includes(t.v))) return '';
    const sensors = usableSensorNames(cfg).names, outs = usableOutputNames(cfg).names;
    const units = toks.filter(t => t.t === 'id').map(({ v }) => {
      const out = outs.indexOf(v), dof = /^dof([A-Z])$/.exec(v);
      const u = out >= 0 ? cfg.outputs[out].unit || '' : dof ? posUnit(cfg.dofs[dof[1].charCodeAt(0) - 65])
        : /^S\d+$/.test(v) || sensors.includes(v) ? 'mT' : '';
      return /^deg(rees?)?$/i.test(u) ? '°' : u;
    });
    return new Set(units).size === 1 ? units[0] : '';
  }

  function explainMeasure(cfg, dofIndex, src) {
    // What a measurement formula means on this design -> null if it has a problem, else { calls:
    // [{ name, says (formulas in `backticks`), read, still }], unit, uses: [{ name, expr, calibrated }] }. still = the names in
    // a call that only uses values that stay the same during a sweep; uses = the outputs in it.
    if (measureProblem(cfg, dofIndex, src)) return null;
    const moving = perStepNames(cfg, dofIndex), calls = measureCalls(src);
    const outs = usableOutputNames(cfg).names, uses = [];
    const info = calls.map(({ name, args }) => {
      const def = MEASURE_FUNCS[name];
      const names = [...new Set(args.flatMap((a, i) => (def.args[i] === 'c' ? [] : [...compileExpr(a).vars])))];
      names.forEach(n => {
        const o = cfg.outputs[outs.indexOf(n)];
        if (o && !uses.some(u => u.name === n)) uses.push({ name: n, expr: o.expr, calibrated: o.calibrate ? `DOF ${dofLabel(o.calibrate.dof)}` : null });
      });
      return { name, says: def.says(...args.map(x => (PLAIN_NUMBER.test(x) ? x : `\`${x}\``))), read: def.read || '', still: names.some(n => moving.has(n)) ? null : names };
    });
    let unit = '';
    if (calls.length === 1 && calls[0].whole) {
      const { name, args } = calls[0], kind = MEASURE_FUNCS[name].unit;
      const x = unitOf(cfg, args[0]), pos = posUnit(cfg.dofs[dofIndex]);
      unit = kind === 'x' ? x : kind === 'y' ? unitOf(cfg, args[1]) : kind === 'pos' ? pos : kind === 'x/pos' && x && pos ? `${x}/${pos}` : '';
    }
    return { calls: info, unit, uses };
  }

  function worstChange(pairs) {
    // The disturbances combined at each step as a root sum of squares; the worst step counts. For
    // independent noise that is the RMS error; for the X, Y and Z parts of an outside field, the
    // error for its worst direction. Averaging + and - also catches formulas like abs(S0) at 0.
    if (!pairs.length) return 0;
    const worst = most(pairs[0][0].map((_, i) => Math.sqrt(pairs.reduce((sum, [p, m]) => sum + (p[i] * p[i] + m[i] * m[i]) / 2, 0))));
    return worst < 1e-10 ? 0 : worst;       // rounding residue of an effect that cancels
  }

  function valueAt(v, x, xs) {
    // Value of a per-step signal where the swept DOF is x, interpolated between steps.
    for (let i = 0; i + 1 < xs.length; i++) {
      const t = (x - xs[i]) / (xs[i + 1] - xs[i]);
      if (t >= -1e-9 && t <= 1 + 1e-9) return v[i] + t * (v[i + 1] - v[i]);
    }
    throw new Error(`at(): ${fmtNum(x)} is outside the sweep (${fmtNum(xs[0])} to ${fmtNum(xs[xs.length - 1])})`);
  }

  function crossingOf(v, level, xs) {
    // First position where a per-step signal reaches `level`, interpolated between steps.
    if (v[0] === level) return xs[0];
    for (let i = 0; i + 1 < v.length; i++) {
      const a = v[i] - level, b = v[i + 1] - level;
      if (b === 0 || a * b < 0) return xs[i] + (xs[i + 1] - xs[i]) * a / (a - b);
    }
    throw new Error(`never reaches ${fmtNum(level)} (goes from ${fmtNum(least(v))} to ${fmtNum(most(v))})`);
  }

  function powers(n, odd) {
    if (!Number.isInteger(n) || n < 1 || n > 9) throw new Error('the fit degree must be a whole number from 1 to 9');
    return Array.from({ length: n + 1 }, (_, k) => k).filter(k => !odd || k % 2);
  }

  function polyFit(x, y, pows) {
    // Least-squares fit y = sum c_k x^k over the powers `pows` -> { coefs, residuals }.
    // x is scaled to +-1 and the basis orthogonalised (Gram-Schmidt, done twice), which keeps
    // high degrees accurate where the plain normal equations would not be.
    const scale = maxAbs(x) || 1, m = pows.length;
    const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
    const Q = [], R = pows.map(() => new Array(m).fill(0));
    pows.forEach((k, j) => {
      const col = x.map(v => Math.pow(v / scale, k)), size = Math.sqrt(dot(col, col));
      for (let pass = 0; pass < 2; pass++) {
        Q.forEach((q, i) => { const r = dot(q, col); R[i][j] += r; q.forEach((v, t) => { col[t] -= r * v; }); });
      }
      const len = Math.sqrt(dot(col, col));
      if (!(len > 1e-10 * size)) throw new Error(`not enough different values for a fit with ${m} coefficients`);
      R[j][j] = len;
      Q.push(col.map(v => v / len));
    });
    const residuals = y.slice(), b = [];
    Q.forEach((q, i) => { b[i] = dot(q, residuals); q.forEach((v, t) => { residuals[t] -= b[i] * v; }); });
    const c = new Array(m).fill(0);
    for (let i = m - 1; i >= 0; i--) {
      let v = b[i];
      for (let j = i + 1; j < m; j++) v -= R[i][j] * c[j];
      c[i] = v / R[i][i];
    }
    return { coefs: c.map((v, j) => v / Math.pow(scale, pows[j])), residuals };
  }

  function fitCoef(x, y, n, k, odd) {
    const pows = powers(n, odd), i = pows.indexOf(k);
    if (i < 0) throw new Error(`this fit has no x^${fmtNum(k)} term`);
    return polyFit(x, y, pows).coefs[i];
  }

  function compileMeasure(src) {
    // -> { fn(scope), vars (used directly), stepVars (used inside a measurement function) } | { error }.
    try { return _compileExpr(String(src), measureDef); } catch (err) { return { error: err.message }; }
  }

  function perStepNames(cfg, dofIndex) {
    // Every name whose value changes along a sweep of DOF `dofIndex` -> Set.
    const names = new Set(cfg.sensors.map((_, i) => `S${i}`));
    cfg.dofs.forEach((_, k) => names.add(`dof${dofLabel(k)}`));
    usableSensorNames(cfg).names.forEach(n => { if (n) names.add(n); });
    usableOutputNames(cfg).names.forEach(n => { if (n) names.add(n); });
    const d = cfg.dofs[dofIndex];
    if (d && d.type === 'parameter') {
      // The swept parameter and everything that depends on it.
      const moving = new Set([d.param]);
      for (let grown = true; grown;) {
        grown = false;
        cfg.params.forEach(p => {
          if (moving.has(p.name) || typeof p.value !== 'string') return;
          if ([...(compileExpr(p.value).vars || [])].some(v => moving.has(v))) { moving.add(p.name); grown = true; }
        });
      }
      moving.forEach(n => names.add(n));
    }
    return names;
  }

  function measureProblem(cfg, dofIndex, src) {
    // Why the measurement formula can't work on this design, without running anything (null = fine).
    const c = compileMeasure(src ?? '');
    if (c.error) return c.error;
    const moving = perStepNames(cfg, dofIndex), params = new Set(cfg.params.map(p => p.name));
    for (const v of c.vars) {
      if (moving.has(v)) return `'${v}' has one value per step: choose what to take from the sweep, e.g. mean(${v}) or max(${v})`;
      if (!params.has(v)) return `unknown name '${v}'`;
    }
    for (const v of c.stepVars) if (!moving.has(v) && !params.has(v)) return `unknown name '${v}'`;
    return null;
  }

  function evalMeasure(cfg, sweep, src, prepared = sweepScopes(cfg, sweep)) {
    // -> { value } or { error } for one measurement formula on a finished sweep.
    const problem = measureProblem(cfg, sweep.dofIndex, src);
    if (problem) return { error: problem };
    const c = compileMeasure(src);
    // A name that is an output without a result: say why, instead of "unknown name".
    const outNames = usableOutputNames(cfg).names;
    for (const v of c.stepVars) {
      const i = outNames.indexOf(v), r = i >= 0 && prepared.result(i);
      if (r && !r.values) return { error: `output '${v}': ${r.error}` };
    }
    const scope = Object.create(sweep.paramScopes[0] || null);
    prepared.disturb ??= disturber(cfg, sweep, prepared);      // shared by all measurements of a sweep
    scope[STEPS] = { scopes: prepared.scopes, xs: Array.from(sweep.xs), disturb: prepared.disturb };
    try {
      const value = c.fn(scope);
      return Number.isFinite(value) ? { value } : { error: 'result is not a finite number' };
    } catch (err) { return { error: err.message }; }
  }

  const STUDY_MAX_VARIANTS = 20000;
  function defaultStudy() {
    // dof: the DOF that is swept; across: repeat at `positions` positions of another DOF and keep
    // each measurement's worst value, or the average if it has no better direction (goal 'none').
    // across = null: the other DOFs stay at their sliders.
    return { dof: 0, across: null, vary: [], measures: [] };
  }
  function defaultMeasure(name, expr) { return { name, expr, goal: 'min', limit: '' }; }

  function normalizeStudy(s, nDofs) {
    // Fill in / repair a study from a file. Unknown DOFs fall back to "the first" / "none".
    const out = Object.assign(defaultStudy(), s && typeof s === 'object' && !Array.isArray(s) ? s : {});
    const isDof = k => Number.isInteger(k) && k >= 0 && k < nDofs;
    if (!isDof(out.dof)) out.dof = 0;
    out.across = out.across && isDof(out.across.dof) ? { dof: out.across.dof, positions: out.across.positions ?? 5 } : null;
    const list = v => (Array.isArray(v) ? v : []).filter(x => x && typeof x === 'object');
    out.vary = list(out.vary).map(v => ({ param: String(v.param ?? ''), values: String(v.values ?? '') }));
    out.measures = list(out.measures).map((m, i) => ({
      name: String(m.name ?? `m${i}`), expr: String(m.expr ?? ''), goal: ['max', 'none'].includes(m.goal) ? m.goal : 'min', limit: m.limit ?? '' }));
    return out;
  }

  function studyWithoutDof(study, k) {
    // The study after DOF k was removed from the design (later DOFs move down one letter).
    const shift = j => (j > k ? j - 1 : j);
    const out = structuredClone(study);
    out.dof = study.dof === k ? 0 : shift(study.dof);
    if (out.across) out.across = study.across.dof === k ? null : { ...out.across, dof: shift(study.across.dof) };
    if (out.across && out.across.dof === out.dof) out.across = null;
    out.measures.forEach(m => { m.expr = renumberDofRefs(m.expr, k); });
    return out;
  }

  function expandValues(text, scope) {
    // "6, 8, 10", ranges "8:12" (step 1) or "8:12:0.5" (both ends included), formulas "pitch/2"
    // -> { values: [number | formula] } or { error }. The same notation as automate_export.py.
    const items = splitTop(normalizeExprText(text), ',').map(t => t.trim()).filter(Boolean);
    if (!items.length) return { error: 'enter values, e.g. 6, 8, 10 or 8:12:0.5' };
    const values = [];
    for (const item of items) {
      const parts = splitTop(item, ':');
      if (parts.length > 3) return { error: `'${item}': expected from:to or from:to:step` };
      const nums = [];
      for (const p of parts) {
        const r = evalExpr(p, scope);
        if (r.error) return { error: `'${p.trim()}': ${r.error}` };
        nums.push(r.value);
      }
      if (parts.length === 1) { values.push(parseRawInput(item)); continue; }
      const [from, to, step = 1] = nums;
      if (!(step > 0)) return { error: `'${item}': the step must be positive` };
      if (to < from) return { error: `'${item}': the range ends below its start` };
      const n = Math.floor((to - from) / step + 1e-9) + 1;
      if (n > STUDY_MAX_VARIANTS) return { error: `'${item}': too many values (${n})` };
      for (let i = 0; i < n; i++) values.push(+(from + i * step).toFixed(10));
    }
    return { values };
  }
  function splitTop(text, sep) {
    // Split at `sep` outside parentheses, so a formula like max(a, b) stays one item.
    const out = ['']; let depth = 0;
    for (const c of text) {
      if (c === '(') depth++; else if (c === ')') depth--;
      if (c === sep && depth === 0) out.push(''); else out[out.length - 1] += c;
    }
    return out;
  }

  function checkStudy(cfg, steps) {
    // Everything that would keep cfg.study from running, found without running it.
    // -> { errors: Map(path in the study -> message), variants, sweeps, lists }.
    const study = cfg.study, errors = new Map();
    const { state, errors: designErrors } = resolveConfig(cfg, steps, null);
    if (designErrors.size) {
      const [path, msg] = designErrors.entries().next().value;
      errors.set('design', `the design has an error (${path}: ${msg})`);
    } else {
      const why = sweepProblem(state, study.dof);
      if (why) errors.set('dof', why);
    }
    let positions = 1;
    if (study.across) {
      const n = study.across.positions, max = state.dofs[study.across.dof].steps + 1;
      if (study.across.dof === study.dof) errors.set('across', 'choose a DOF other than the swept one');
      else if (!Number.isInteger(n) || n < 2) errors.set('across', 'use 2 or more positions');
      else positions = Math.min(n, max);
    }
    const seen = new Set();
    const lists = study.vary.map((v, i) => {
      const p = cfg.params.find(q => q.name === v.param);
      const driver = cfg.dofs.findIndex(d => d.type === 'parameter' && d.param === v.param);
      if (!p) errors.set(`vary.${i}.param`, v.param ? `there is no parameter '${v.param}'` : 'choose a parameter');
      else if (seen.has(v.param)) errors.set(`vary.${i}.param`, `'${v.param}' is already varied`);
      else if (driver >= 0) errors.set(`vary.${i}.param`, `'${v.param}' is set by DOF ${dofLabel(driver)}'s slider`);
      seen.add(v.param);
      const r = expandValues(v.values, state.params);
      if (r.error) { errors.set(`vary.${i}.values`, r.error); return []; }
      return r.values;
    });
    if (!study.measures.length) errors.set('measures', 'add at least one measurement');
    study.measures.forEach((m, i) => {
      const why = measureProblem(cfg, study.dof, m.expr);
      if (why) errors.set(`measures.${i}.expr`, why);
      if (m.limit !== '' && m.goal !== 'none') { const r = evalExpr(m.limit, state.params); if (r.error) errors.set(`measures.${i}.limit`, r.error); }
    });
    const variants = lists.reduce((n, l) => n * l.length, 1);
    if (variants > STUDY_MAX_VARIANTS) errors.set('vary', `${variants} variants: the maximum is ${STUDY_MAX_VARIANTS}`);
    return { errors, variants, positions, sweeps: variants * positions, lists, params: state.params };
  }

  function withParams(cfg, values) {
    // The design with some parameters set to other values. Shares everything else with `cfg`.
    return { ...cfg, params: cfg.params.map(p => (Object.hasOwn(values, p.name) ? { ...p, value: values[p.name] } : p)) };
  }

  async function runStudy(cfg, steps, request, { onProgress = () => {}, cancelled = () => false } = {}) {
    // Runs cfg.study with the DOFs that are not swept at `steps`. -> { params, measures, rows,
    // complete }. rows[0] is the design as it is; the others are the variants, the first varied
    // parameter changing slowest. A row: { current, set (name -> value to use), params (resolved
    // numbers), values, errors (one per measurement), pass (null without limits) }.
    // An invalid variant (a ring thicker than its hole, …) is an error in its row, not a stop.
    const plan = checkStudy(cfg, steps);
    if (plan.errors.size) throw new Error(plan.errors.values().next().value);
    const { dof, across, vary, measures } = cfg.study;
    const names = vary.map(v => v.param);
    const limits = measures.map(m => (m.limit === '' || m.goal === 'none' ? null : evalExpr(m.limit, plan.params).value));

    const positions = [];
    if (across) {
      const top = resolveConfig(cfg, steps, null).state.dofs[across.dof].steps;
      for (let i = 0; i < plan.positions; i++) positions.push(Math.round(i * top / (plan.positions - 1)));
    } else positions.push(null);

    let combos = [[]];
    plan.lists.forEach(list => { combos = combos.flatMap(c => list.map(v => [...c, v])); });
    const own = Object.fromEntries(names.map(n => [n, cfg.params.find(p => p.name === n).value]));
    const sets = [own, ...(names.length ? combos.map(c => Object.fromEntries(c.map((v, i) => [names[i], v]))) : [])];
    const rows = sets.map((set, i) => ({ current: i === 0, set, params: {}, values: measures.map(() => null), errors: measures.map(() => null), pass: null }));

    const fail = (row, msg) => { row.errors = row.errors.map(e => e || msg); };
    const record = (job, results) => {
      const { body, errors, ...sweep } = job.built;
      sweep.results = results.map(a => Float64Array.from(a));
      const prepared = sweepScopes(job.cfg, sweep);
      measures.forEach((m, k) => {
        const r = evalMeasure(job.cfg, sweep, m.expr, prepared), was = job.row.values[k];
        if (r.error) job.row.errors[k] = job.row.errors[k] || r.error;
        else if (m.goal === 'none') job.row.values[k] = (was ?? 0) + r.value / positions.length;     // the average
        else if (was === null || (m.goal === 'max' ? r.value < was : r.value > was)) job.row.values[k] = r.value;   // the worst so far
      });
    };
    const compute = async jobs => {
      // Several sweeps in one request, as consecutive frames: one round trip instead of many.
      const frames = jobs.flatMap(j => j.built.body.frames || [j.built.body]);
      let results;
      try { results = await request({ frames }); }
      catch (e) {
        if (!e.fromBackend) throw e;                            // the engine is gone, not a bad variant
        if (jobs.length === 1) { fail(jobs[0].row, e.message.replace(/^step \d+: /, '')); return; }
        for (const j of jobs) await compute([j]);              // find the invalid one(s)
        return;
      }
      let at = 0;
      jobs.forEach(j => { record(j, results.map(r => r.slice(at, at + j.built.n))); at += j.built.n; });
    };

    const total = rows.length * positions.length;
    let done = 0, size = 1, stopped = false;
    while (done < total) {
      if (cancelled()) { stopped = true; break; }
      const t0 = Date.now(), jobs = [], end = Math.min(total, done + size);
      for (; done < end; done++) {
        const row = rows[Math.floor(done / positions.length)], pos = positions[done % positions.length];
        const variant = withParams(cfg, row.set), at = steps.slice();
        if (pos !== null) at[across.dof] = pos;
        const { state, errors } = resolveConfig(variant, at, null);
        names.forEach(n => { row.params[n] = state.params[n]; });
        const why = errors.size ? errors.values().next().value : sweepProblem(state, dof);
        if (why) { fail(row, why); continue; }
        jobs.push({ row, cfg: variant, built: buildSweep(variant, dof, at) });
      }
      if (jobs.length) await compute(jobs);
      // Aim at a fraction of a second per request: quick, yet Cancel and the progress bar react.
      const ms = Date.now() - t0;
      if (ms < 150) size = Math.min(size * 2, 64); else if (ms > 500) size = Math.max(1, size >> 1);
      onProgress(done, total);
    }

    const finished = rows.slice(0, Math.floor(done / positions.length));
    finished.forEach(row => {
      row.errors.forEach((e, k) => { if (e) row.values[k] = null; });
      if (limits.every(l => l === null)) return;
      row.pass = measures.every((m, k) => limits[k] === null
        || (row.values[k] !== null && (m.goal === 'max' ? row.values[k] >= limits[k] : row.values[k] <= limits[k])));
    });
    return { params: names, measures: measures.map((m, k) => ({ ...m, limitValue: limits[k] })), rows: finished, complete: !stopped };
  }

  function studyCSV(result) {
    // One line per variant: its parameters, its measurements (empty = error), pass and the errors.
    const q = s => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const limited = result.measures.some(m => m.limitValue !== null);
    const head = ['variant', ...result.params, ...result.measures.map((m, i) => m.name || `m${i}`), ...(limited ? ['pass'] : []), 'error'];
    const num = v => (Number.isFinite(v) ? String(+v.toPrecision(9)) : '');
    const lines = result.rows.map((r, i) => [r.current ? 'current' : i, ...result.params.map(n => num(r.params[n])),
      ...r.values.map(num), ...(limited ? [r.pass ? 'yes' : 'no'] : []), [...new Set(r.errors.filter(Boolean))].join('; ')]);
    return [head, ...lines].map(l => l.map(v => q(String(v))).join(',')).join('\n');
  }

  return {
    normalizeMagnet, normalizeFixture, defaultMagnet, polarizationToMagDir, defaultSensor, defaultDOF, MAX_DOFS, dofLabel,
    defaultFixture, defaultConfig, defaultParam, defaultOutput, migrateConfig,
    normalizeExprText, tokenizeExpr, compileExpr, evalExpr, PLAIN_NUMBER, parseRawInput, nameProblem, resolveParams, getAtPath, resolveConfig, fmtNum,
    renumberSensorRefs, renumberDofRefs,
    magnetOrientationQuat, magLocalDir, magnetLocalToFixture, dofValueAt, dofOffsetMatrix, dofFrameMatrix, fixtureWorldMatrix,
    magnetWorldPose, buildSweep, computeSweep, computePoint, sweepProblem,
    usableSensorNames, usableOutputNames, outputPlan, outputProblems, unwrapDeg, evalOutputs, outputFits, outputWithoutDof, buildCSV,
    defaultStudy, defaultMeasure, studyWithoutDof, expandValues, EXPR_FUNCS, MEASURE_FUNCS, measureCalls, measureProblem, explainMeasure, evalMeasure, checkStudy, withParams, runStudy, studyCSV
  };
}
