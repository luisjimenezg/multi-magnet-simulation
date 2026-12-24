// The simulation logic without any user interface: design schema and migration, formulas, poses,
// sweep requests, outputs and CSV.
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
    return { name, expr, unit: '', yaxis: 'left', unwrap: false, dofs };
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
      out.dofs = Array.isArray(o.dofs) ? o.dofs.filter(k => k >= 0 && k < allDofs.length) : allDofs.slice();
      return out;
    });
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

  function _compileExpr(src) {
    // Grammar: add := mul (('+'|'-') mul)* ; mul := unary (('*'|'/') unary)* ;
    //          unary := ('-'|'+') unary | pow ; pow := primary ('^' unary)? ;
    //          primary := number | name | func '(' args ')' | '(' add ')'
    // so -2^2 = -4 and 2^-1 = 0.5, as in maths.
    const toks = tokenizeExpr(src);
    if (!toks.length) throw new Error('empty expression');
    let p = 0;
    const vars = new Set();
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
          if (!Object.hasOwn(EXPR_FUNCS, t.v)) throw new Error(`unknown function '${t.v}'`);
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
        vars.add(name);
        return s => {
          const v = s[name];
          if (typeof v !== 'number') throw new Error(`unknown name '${name}'`);
          return v;
        };
      }
      if (t.t === 'op' && t.v === '(') { p++; const e = add(); expect(')'); return e; }
      throw new Error(`unexpected '${t.v}'`);
    }

    const fn = add();
    if (p < toks.length) throw new Error(`unexpected ${where()}`);
    return { fn, vars };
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
    // -> { body, n, xs, paramScopes, dofHeld, dofIndex, errors }: xs = DOF values,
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

    let body, paramScopes;
    if (dof.type === 'parameter') {
      const frames = [];
      paramScopes = [];
      for (let i = 0; i < n; i++) {
        steps[dofIndex] = i;
        const st = resolveConfig(cfg, steps, prev).state;
        paramScopes.push(st.params);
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
    }

    return { body, n, xs, paramScopes, dofHeld, dofIndex, errors };
  }

  async function computeSweep(cfg, dofIndex, fixedSteps, request, prev = null) {
    // A complete sweep: builds it, has `request(body)` compute the field, and returns
    // { n, xs, results, paramScopes, dofHeld, dofIndex }, results[s] = Float64Array per sensor.
    const { body, errors, ...sweep } = buildSweep(cfg, dofIndex, fixedSteps, prev);
    sweep.results = (await request(body)).map(arr => Float64Array.from(arr));
    return sweep;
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

  function evalOutputs(cfg, sweep) {
    // Evaluate every output formula at every step of a finished sweep.
    // -> [{ name, unit, yaxis, values: Float64Array | null, error }]. A step where the formula
    // is undefined (sqrt of a negative, division by 0) is NaN: a gap in the plot, empty in CSV.
    // Only outputs ticked for this sweep's DOF are returned; `index` keeps each output's
    // colour/name stable. Outputs are computed in dependency order (outputPlan), all of them, so
    // an output may use another one that is not shown in this sweep; the value it sees is the
    // other output's final one (after unwrap).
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
    const computed = new Map();   // output index -> { values, error }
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
      return { values: o.unwrap ? unwrapDeg(vals) : vals, error: null };
    };
    plan.order.forEach(index => {
      const res = evalOne(index);
      computed.set(index, res);
      if (res.values && outNames[index]) scopes.forEach((sc, i) => { sc[outNames[index]] = res.values[i]; });
    });
    return cfg.outputs.map((o, index) => ({ o, index }))
      .filter(({ o }) => (o.dofs || []).includes(sweep.dofIndex))
      .map(({ o, index }) => ({ ...o, index,
        ...(computed.get(index) || { values: null, error: plan.errors.get(`outputs.${index}.expr`) || 'not evaluated' }) }));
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

  return {
    normalizeMagnet, normalizeFixture, defaultMagnet, polarizationToMagDir, defaultSensor, defaultDOF, MAX_DOFS, dofLabel,
    defaultFixture, defaultConfig, defaultParam, defaultOutput, migrateConfig,
    normalizeExprText, tokenizeExpr, compileExpr, evalExpr, PLAIN_NUMBER, parseRawInput, nameProblem, resolveParams, getAtPath, resolveConfig, fmtNum,
    renumberSensorRefs, renumberDofRefs,
    magnetOrientationQuat, magLocalDir, magnetLocalToFixture, dofValueAt, dofOffsetMatrix, dofFrameMatrix, fixtureWorldMatrix,
    magnetWorldPose, buildSweep, computeSweep, sweepProblem,
    usableSensorNames, usableOutputNames, outputPlan, outputProblems, unwrapDeg, evalOutputs, buildCSV
  };
}
