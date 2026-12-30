// Tests of sim_core.js. Run by test_app.py inside the app's own page (for its Three.js):
//   python test_app.py
// Expected values are worked out by hand or by separate formulas, not taken from earlier output.

export async function runCoreTests(core, THREE, request) {
  const results = [];
  const test = async (name, fn) => {
    try { await fn(); results.push({ name, ok: true }); }
    catch (e) { results.push({ name, ok: false, detail: String(e && e.message || e) }); }
  };
  const near = (a, b, tol = 1e-9, what = '') => {
    const A = [a].flat(), B = [b].flat();
    if (A.length !== B.length || A.some((v, i) => !(Math.abs(v - B[i]) <= tol))) throw new Error(`${what} got ${A}, expected ${B}`);
  };
  const same = (a, b, what = '') => {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);
  };
  const scope = o => Object.assign(Object.create(null), o);
  const val = (src, sc = {}) => {
    const r = core.evalExpr(src, scope(sc));
    if (r.error) throw new Error(`${src}: ${r.error}`);
    return r.value;
  };
  const fails = (src, text) => {
    const r = core.evalExpr(src, scope({}));
    if (!r.error || !r.error.includes(text)) throw new Error(`${src}: expected an error with "${text}", got ${JSON.stringify(r)}`);
  };
  // One 5 x 3 mm magnet at x = 10, a 3-axis sensor at the origin, one rotation about Z.
  const design = (extra = {}) => core.migrateConfig({
    params: [{ name: 'r', value: 10 }, { name: 'half', value: 'r/2' }],
    fixtures: [{ name: 'F', magnets: [{ diameter: 5, height: 3, position: { x: 'r', y: 0, z: 0 } }] }],
    sensors: ['x', 'y', 'z'].map(k => ({ name: `h${k}`, position: { x: 0, y: 0, z: 4 }, axis: { x: +(k === 'x'), y: +(k === 'y'), z: +(k === 'z') } })),
    dofs: [{ type: 'rotation', x: 0, y: 0, z: 1, from: 0, to: 90, steps: 2 }],
    ...extra
  });

  // ---- formulas ----
  await test('formulas: precedence, powers, degrees', () => {
    near(val('1 + 2*3 - 8/4'), 5); near(val('-2^2'), -4); near(val('2^-1'), 0.5); near(val('2**3'), 8);
    near(val('2^3^2'), 512); near(val('sin(30) + atan2(1, 1)'), 45.5); near(val('hypot(3, 4) + max(1, 7, 2)'), 12);
    near(val('gap*2', { gap: 3 }), 6);
  });
  await test('formulas: typographic signs', () => near(val('2\u00d73 \u2212 1\u00b2 \u00f7 (4\u200b)'), 5.75));
  await test('formulas: errors, and no access to JavaScript', () => {
    fails('nope + 1', "unknown name 'nope'"); fails('constructor', "unknown name 'constructor'");
    fails('alert(1)', "unknown function 'alert'"); fails('1/0', 'not a finite number'); fails('1 +', 'unexpected end');
    fails('1 \u2295 2', 'U+2295'); fails('sin(1, 2)', 'takes 1 argument');
  });
  await test('typed input: numbers stay numbers', () => {
    same([' 4.5 ', '\u22125', '1e3', 'r/2'].map(core.parseRawInput), [4.5, -5, 1000, 'r/2']);
  });
  await test('sensor and DOF references are renumbered after a removal', () => {
    same(core.renumberSensorRefs('S0 + S1*S2 - S10', 1), 'S0 + S1_removed*S1 - S9');
    same(core.renumberDofRefs('dofA + dofC', 1), 'dofA + dofB');
  });

  // ---- parameters ----
  await test('parameters: any order, cycles reported', () => {
    const r = core.resolveParams([{ name: 'a', value: 'b + 1' }, { name: 'b', value: 2 }], null);
    near(r.scope.a, 3); same(r.errors.size, 0);
    const c = core.resolveParams([{ name: 'a', value: 'b' }, { name: 'b', value: 'a' }], null);
    if (![...c.errors.values()].some(m => m.includes('circular'))) throw new Error('no circular reference error');
  });
  await test('resolving leaves the design itself unchanged', () => {
    const cfg = design(), before = JSON.stringify(cfg);
    const { state, errors } = core.resolveConfig(cfg, [0], null);
    same(errors.size, 0); near(state.fixtures[0].magnets[0].position.x, 10); near(state.params.half, 5);
    same(JSON.stringify(cfg), before);
  });
  await test('older designs are migrated', () => {
    const c = core.migrateConfig({
      fixture: { origin: { x: 1, y: 0, z: 0 } }, magnets: [{ northPole: { x: 1, y: 0, z: 0 } }],
      sensors: [], dofA: { type: 'translation', steps: 4, description: 'Press' }, dofB: { type: 'rotation' }
    });
    same([c.fixtures.length, c.dofs.length, c.dofs[0].name, c.dofs[1].fixtures], [1, 2, 'Press', [0]]);
    const d = new THREE.Vector3(0, 0, 1).applyQuaternion(core.magnetOrientationQuat(c.fixtures[0].magnets[0]));
    near(d.toArray(), [1, 0, 0]);
  });

  // ---- poses ----
  const poseOf = (dofs, steps) => {
    const { state } = core.resolveConfig(design({ dofs }), steps, null);
    return core.magnetWorldPose(0, state.fixtures[0].magnets[0], steps, state).position;
  };
  const rot = { type: 'rotation', x: 0, y: 0, z: 1, from: 0, to: 90, steps: 2 };
  await test('pose: rotation about an axis, and about an offset axis', () => {
    near(poseOf([rot], [2]), [0, 10, 0]);
    near(poseOf([rot], [1]), [10 * Math.SQRT1_2, 10 * Math.SQRT1_2, 0]);
    near(poseOf([{ ...rot, px: 6 }], [2]), [6, 4, 0]);
  });
  await test('pose: a local move turns with the fixture, a world move does not', () => {
    const move = { x: 1, y: 0, z: 0, from: 0, to: 3, steps: 1 };
    near(poseOf([rot, { ...move, type: 'translation' }], [2, 1]), [0, 13, 0]);
    near(poseOf([rot, { ...move, type: 'world-translation' }], [2, 1]), [3, 10, 0]);
  });
  await test('pose: a DOF moves only its own fixtures', () => near(poseOf([{ ...rot, fixtures: [] }], [2]), [10, 0, 0]));

  // ---- sweeps ----
  await test('motion sweep: one request with a pose path', () => {
    const s = core.buildSweep(design(), 0, [0]);
    same([s.n, [...s.xs], s.body.nSteps, s.body.magnets.length, s.dofHeld], [3, [0, 45, 90], 3, 1, [null]]);
    near(s.body.magnets[0].position[2], [0, 10, 0]);
  });
  await test('parameter sweep: one frame per step, dependent parameters follow', () => {
    const cfg = design({ dofs: [{ type: 'parameter', param: 'r', from: 6, to: 10, steps: 2 }] });
    const s = core.buildSweep(cfg, 0, [0]);
    near(s.body.frames.map(f => f.magnets[0].position[0][0]), [6, 8, 10]);
    near(s.paramScopes.map(p => p.half), [3, 4, 5]);
  });
  await test('sweep problems are explained', () => {
    const why = extra => core.sweepProblem(core.resolveConfig(design(extra), [0], null).state, 0);
    same([why({}), why({ sensors: [] }), why({ dofs: [{ ...rot, to: 0 }] }), why({ dofs: [{ ...rot, z: 0 }] })],
         [null, 'Add a sensor to simulate', 'Empty range (from = to)', 'Direction / axis is zero']);
  });
  await test('a variant is computed without touching the original design', async () => {
    const cfg = design(), before = JSON.stringify(cfg);
    const variant = structuredClone(cfg); variant.params[0].value = 7;
    const [a, b] = await Promise.all([cfg, variant].map(c => core.computeSweep(c, 0, [0], request)));
    const size = r => Math.hypot(...r.results.map(v => v[0]));     // |B|: a single axis may pass through zero
    if (!(size(b) > size(a) * 1.5)) throw new Error('the closer magnet should give a clearly larger field');
    same(JSON.stringify(cfg), before);
  });
  await test('field turns with the magnet (90 degrees: Bx -> By)', async () => {
    const { results: [x, y, z] } = await core.computeSweep(design(), 0, [0], request);
    near(y[2], x[0], 1e-9); near(z[2], z[0], 1e-9); near(y[0], 0, 1e-9);
    if (Math.abs(x[0]) < 0.1) throw new Error('field unexpectedly small');
  });

  // ---- outputs ----
  const fake = { n: 3, xs: [0, 45, 90], dofIndex: 0, dofHeld: [null], results: [[3, 0, 1], [4, 2, 0], [0, 0, 0]], paramScopes: Array(3).fill(scope({ r: 10 })) };
  const outs = list => core.evalOutputs(design({ outputs: list }), fake);
  await test('outputs: names, chains in any order, DOF values', () => {
    const o = outs([{ name: 'b', expr: 'a + dofA' }, { name: 'a', expr: 'hypot(hx, S1) * r' }]);
    near([...o[0].values], [50, 65, 100]); near([...o[1].values], [50, 20, 10]);
  });
  await test('outputs: undefined steps are gaps, circular use is an error', () => {
    const o = outs([{ name: 'q', expr: '1/hx' }, { name: 'u', expr: 'v' }, { name: 'v', expr: 'u' }]);
    same([Number.isNaN(o[0].values[1]), o[1].values], [true, null]);
    if (!o[1].error.includes('circular')) throw new Error(o[1].error);
  });
  await test('outputs: unwrap removes 360 degree jumps', () => near([...core.unwrapDeg([170, -175, -160, 175])], [170, 185, 200, 175]));
  // S0 = -2..2 while dofA = -3..5, so dofA = 2*S0 + 1; S1 goes down and up again; S2 is constant.
  const five = (outputs, over = {}) => core.outputFits(design({ outputs }),
    { n: 5, xs: [-3, -1, 1, 3, 5], dofIndex: 0, dofHeld: [null], paramScopes: Array(5).fill(scope({ r: 10, half: 5 })),
      results: [[-2, -1, 0, 1, 2], [4, 1, 0, 1, 4], [0, 0, 0, 0, 0]], ...over });
  const cal = extra => ({ dof: 0, degree: 1, odd: false, ...extra });
  await test('calibration: the fitted curve gives the DOF position', () => {
    const [r] = five([{ name: 'p', expr: 'S0', calibrate: cal() }]);
    near(r.fit.terms.flat(), [0, 1, 1, 2], 1e-12); near(r.fit.maxError, 0, 1e-12); same(r.fit.reversed, false);
    const [odd] = five([{ name: 'p', expr: 'S0', calibrate: cal({ odd: true }) }]);
    near(odd.fit.terms.flat(), [1, 2], 1e-12); near(odd.fit.maxError, 1, 1e-12);        // no constant term
    same(five([{ name: 'p', expr: 'S1', calibrate: cal() }])[0].fit.reversed, true);
  });
  await test('calibration: used by other outputs; frozen coefficients stay', () => {
    const outputs = [{ name: 'err', expr: 'p - dofA' }, { name: 'p', expr: 'S0', calibrate: cal({ frozen: [[0, 0], [1, 2]] }) }];
    const cfg = design({ outputs }), sweep = { ...fake, results: [[0, 1, 2], [0, 0, 0], [0, 0, 0]], xs: [0, 2, 4] };
    near([...core.evalOutputs(cfg, sweep)[0].values], [0, 0, 0]);
    near([...core.evalOutputs(cfg, { ...sweep, xs: [1, 3, 5] })[0].values], [-1, -1, -1]);
  });
  await test('calibration: other sweeps need frozen coefficients; a constant signal is explained', () => {
    const outputs = [{ name: 'p', expr: 'S0', calibrate: cal() }];
    if (!five(outputs, { dofIndex: 1, dofHeld: [7, null] })[0].error.includes('frozen')) throw new Error('should ask to freeze');
    if (!five([{ name: 'p', expr: 'S2', calibrate: cal() }])[0].error.includes('not enough different values')) throw new Error('constant signal');
  });
  await test('calibration: repaired on load, follows a removed DOF', () => {
    const load = c => design({ outputs: [{ name: 'p', expr: 'S0', calibrate: c }] }).outputs[0].calibrate;
    same(load({ dof: 4 }) === undefined && load('x') === undefined, true);
    same(load({ dof: 0, degree: 50, frozen: [['a', 1]] }), { dof: 0, degree: 3, odd: false, frozen: null });
    const o = dof => { const x = { expr: 'dofC', dofs: [0, 1, 2], calibrate: cal({ dof }) }; core.outputWithoutDof(x, 1); return [x.expr, x.dofs, x.calibrate?.dof ?? 'none']; };
    same([o(2), o(1), o(0)], [['dofB', [0, 1], 1], ['dofB', [0, 1], 'none'], ['dofB', [0, 1], 0]]);
  });
  await test('CSV: columns and values', () => {
    const lines = core.buildCSV(design({ outputs: [{ name: 'q', expr: '1/hx' }] }), fake).split('\n');
    same(lines[0], 'step_index,phys_value,sensor_0_hx_mT,sensor_1_hy_mT,sensor_2_hz_mT,out_q');
    same(lines[2], '1,45.0000,0.000000,2.000000,0.000000,');
  });

  // ---- measurements ----
  // Signals over xs = -2..2: S0 = x, S1 = x^3 + 0.5x, S2 = x^2.
  const xs5 = [-2, -1, 0, 1, 2];
  const line = { n: 5, xs: xs5, dofIndex: 0, dofHeld: [null], paramScopes: Array(5).fill(scope({ r: 10, half: 5 })),
                 results: [xs5, xs5.map(x => x ** 3 + 0.5 * x), xs5.map(x => x * x)] };
  const measure = (src, extra = {}) => {
    const r = core.evalMeasure(design(extra), line, src);
    if (r.error) throw new Error(`${src}: ${r.error}`);
    return r.value;
  };
  const measureFails = (src, text, extra = {}) => {
    const r = core.evalMeasure(design(extra), line, src);
    if (!r.error || !r.error.includes(text)) throw new Error(`${src}: expected "${text}", got ${JSON.stringify(r)}`);
  };
  await test('measurements: whole-sweep functions', () => {
    near(['min(S0)', 'max(S0)', 'maxabs(S0 - 1)', 'mean(S2)', 'rms(S0)', 'span(S2)', 'monotonic(S1)', 'monotonic(S2)', 'minslope(S2)', 'at(S2, 1.5)']
      .map(s => measure(s)), [-2, 2, 3, 2, Math.SQRT2, 4, 1, 0, 1, 2.5]);
  });
  await test('measurements: variation, slopes and positions', () => {
    near(['std(S0)', 'maxslope(S2)', 'crossing(S2, 2.5)', 'crossing(S0, 0.5)', 'crossing(S2, 4)', 'crossing(S0, 2)', 'posmin(S2)', 'posmax(S0)'].map(s => measure(s)),
         [Math.SQRT2, 3, -1.5, 0.5, -2, 2, 0, 2]);
    measureFails('crossing(S0, 9)', 'never reaches 9');
  });
  await test('measurements: other names, and hints for unknown functions', () => {
    near(['average(S2)', 'avg(S2)', 'range(S2)'].map(s => measure(s)), [2, 2, 4]);
    measureFails('averge(S0)', 'did you mean average()'); measureFails('MEAN(S0)', 'did you mean mean()'); measureFails('foobarbaz(S0)', "unknown function 'foobarbaz'");
    const { error } = core.compileExpr('average(S0)');
    if (!error.includes('Study tab')) throw new Error(error);
  });
  await test('measurements: explained for the design', () => {
    const cfg = design({ outputs: [{ name: 'q', expr: '2*S0', unit: 'deg' }] }), why = src => core.explainMeasure(cfg, 0, src);
    const q = why('average(q)');
    same([q.calls.length, q.calls[0].says, q.unit, q.uses[0].expr, q.calls[0].still], [1, 'Average of `q` over the sweep', '°', '2*S0', null]);
    same([why('mean(r)').calls[0].still, why('span(S0 - S1)').unit, why('span(S0*2)').unit, why('monotonic(S0)').unit], [['r'], 'mT', '', '']);
    same([why('max(mean(S0), noise(max(S1, 2), 0.1))').calls.map(c => c.name), why('max(S0'), why('r').calls], [['mean', 'noise'], null, []]);
    Object.entries(core.MEASURE_FUNCS).forEach(([fn, d]) => {
      if (!d.group || !d.title || !d.says || !d.sig.startsWith(`${fn}(`) || (d.numbers || []).length !== d.args.split('c').length - 1) throw new Error(fn);
    });
  });
  await test('measurements: mixed with ordinary formulas, parameters and outputs', () => {
    near(measure('span(hx)/r + max(1, 3)'), 3.4);            // max of two numbers stays the ordinary function
    near(measure('max(max(S0, 0.5))'), 2); near(measure('min(max(S0, 0.5))'), 0.5);
    near(measure('maxabs(q)', { outputs: [{ name: 'q', expr: '2*S0' }] }), 4);
  });
  const disturbed = (src, extra = {}, sweep = {}) => {
    const axes = Array(5).fill([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
    const r = core.evalMeasure(design(extra), { ...line, axes, ...sweep }, src);
    if (r.error) throw new Error(`${src}: ${r.error}`);
    return r.value;
  };
  await test('noise: independent errors add as squares, the worst step counts', () => {
    near(disturbed('noise(2*S0 - S1, 0.1)'), 0.1 * Math.sqrt(5), 1e-12); near(disturbed('noise(r + 1, 0.1)'), 0);
    near(disturbed('noise(S0*S0, 0.001)'), 0.004, 1e-6);         // slope 2x, x up to 2
    near(disturbed('noise(abs(S0), 0.1)'), 0.1, 1e-12); near(disturbed('10*noise(S0, 0)'), 0);
  });
  await test('stray: worst direction of an outside field; differences cancel it', () => {
    near(disturbed('stray(2*S0 - S1, 0.1)'), 0.1 * Math.sqrt(5), 1e-12);
    const alike = { axes: Array(5).fill([[1, 0, 0], [1, 0, 0], [0, 0, 1]]) };
    near(disturbed('stray(S0 - S1, 0.1)', {}, alike), 0, 1e-12); near(disturbed('noise(S0 - S1, 0.1)', {}, alike), 0.1 * Math.SQRT2, 1e-12);
  });
  await test('noise: through outputs; the calibration is not fitted again', () => {
    const outputs = [{ name: 'p', expr: 'S0/2', calibrate: { dof: 0, degree: 1 } }, { name: 'e', expr: 'p - dofA' }];
    near(disturbed('noise(e, 0.1)', { outputs }), 0.1, 1e-9);     // p = 2 * (S0/2) = dofA
    near(disturbed('stray(e, 0.1)', { outputs }), 0.1, 1e-9);
  });
  await test('noise: an unwrapped angle does not jump by 360 degrees', () => {
    const turn = { results: [170, 175, 180, 185, 190].map(a => a * Math.PI / 180).reduce((r, a) => { r[0].push(Math.cos(a)); r[1].push(Math.sin(a)); return r; }, [[], [], [0, 0, 0, 0, 0]]) };
    const outputs = [{ name: 'a', expr: 'atan2(S1, S0)', unwrap: true }];
    near(disturbed('noise(a, 0.001)', { outputs }, turn), 0.001 * 180 / Math.PI, 1e-6);
  });
  await test('noise: mistakes are explained; a real sweep knows its sensor axes', async () => {
    measureFails('noise(S0)', 'takes 2 arguments'); measureFails('noise(S0, 0-1)', '0 or more');
    measureFails('noise(sqrt(S2), 0.1)', 'with the disturbance'); measureFails('noise(span(S0), 0.1)', "can't be used inside");
    const cfg = design(), sweep = await core.computeSweep(cfg, 0, [0], request);
    near(core.evalMeasure(cfg, sweep, 'stray(hx + hy, 0.2)').value, 0.2 * Math.SQRT2, 1e-12);
  });
  await test('measurements: polynomial fits', () => {
    near(measure('fiterror(S0, S1, 3)'), 0, 1e-12); near(measure('oddfiterror(S0, S1, 3)'), 0, 1e-12);
    near([1, 3].map(k => measure(`oddfitcoef(S0, S1, 3, ${k})`)), [0.5, 1], 1e-12);
    near(measure('fitcoef(S0, S1, 1, 1)'), 3.9, 1e-12);      // slope = sum(xy) / sum(x^2) = 39 / 10
    near(measure('fiterror(S0, S2, 1)'), 2, 1e-12);          // best line through x^2 is its mean, 2
    near(measure('oddfiterror(S0, S2, 1)'), 4, 1e-12);       // no constant term: nothing fits x^2
  });
  await test('measurements: mistakes are explained', () => {
    measureFails('S0 + max(S1)', "'S0' has one value per step"); measureFails('max(foo)', "unknown name 'foo'");
    measureFails('max(1/S0)', 'undefined at 1 of 5'); measureFails('max(span(S0))', "can't be used inside");
    measureFails('at(S0, 9)', 'outside the sweep'); measureFails('fiterror(S0, S1)', 'takes 3 arguments');
    measureFails('fiterror(S0, S1, 7)', 'not enough different values'); measureFails('fitcoef(S0, S1, 3, 5)', 'no x^5 term');
    measureFails('max(q)', "output 'q'", { outputs: [{ name: 'q', expr: 'nope' }] });
  });

  // ---- studies ----
  await test('value lists: numbers, ranges, formulas', () => {
    const list = t => core.expandValues(t, scope({ r: 10 }));
    same(list('6, 8:10, 1:2:0.5').values, [6, 8, 9, 10, 1, 1.5, 2]);
    same(list('0:0.3:0.1').values, [0, 0.1, 0.2, 0.3]); same(list('max(1, 2), r/2').values, ['max(1, 2)', 'r/2']);
    for (const t of ['', '5:1', '1:5:0', '1:2:3:4', 'zz']) if (!list(t).error) throw new Error(`'${t}' should be an error`);
  });
  const study = extra => design({ study: { vary: [{ param: 'r', values: '6:10:2' }], measures: [{ name: 'B', expr: 'max(hypot(hx, hy, hz))' }], ...extra } });
  await test('study: each variant equals its own sweep, and the design is untouched', async () => {
    const cfg = study(), before = JSON.stringify(cfg), res = await core.runStudy(cfg, [0], request);
    same([res.rows.map(r => r.params.r), res.rows[0].current, res.complete], [[10, 6, 8, 10], true, true]);
    for (const row of res.rows) {
      const one = core.withParams(cfg, row.set), sweep = await core.computeSweep(one, 0, [0], request);
      near(row.values[0], Math.max(...sweep.xs.map((_, i) => Math.hypot(...sweep.results.map(a => a[i])))), 1e-12);
    }
    same(JSON.stringify(cfg), before);
  });
  await test('study: combinations, limits and CSV', async () => {
    const res = await core.runStudy(design({ params: [{ name: 'r', value: 10 }, { name: 'd', value: 5 }],
      study: { vary: [{ param: 'r', values: '7, 9' }, { param: 'd', values: '1:3' }], measures: [{ name: 'a, b', expr: 'r + max(dofA)', goal: 'max', limit: 98 }] } }), [0], request);
    same(res.rows.slice(1).map(r => [r.params.r, r.params.d]), [[7, 1], [7, 2], [7, 3], [9, 1], [9, 2], [9, 3]]);
    same(res.rows.map(r => r.pass), [true, false, false, false, true, true, true]);
    same(core.studyCSV(res).split('\n').slice(0, 3), ['variant,r,d,"a, b",pass,error', 'current,10,5,100,yes,', '1,7,1,97,no,']);
  });
  await test('study: worst case across another DOF', async () => {
    const dofs = [rot, { type: 'world-translation', x: 0, y: 0, z: 1, from: -4, to: 6, steps: 10 }];
    const cfg = study({ vary: [], measures: [{ name: 'lo', expr: 'max(dofB)', goal: 'max' }, { name: 'hi', expr: 'max(dofB)', goal: 'min' }] });
    cfg.dofs = design({ dofs }).dofs; cfg.study.across = { dof: 1, positions: 3 };
    same((await core.runStudy(cfg, [0, 5], request)).rows[0].values, [-4, 6]);
    cfg.study.measures.push({ name: 'mid', expr: 'max(dofB)', goal: 'none', limit: 'ignored(' });
    const { rows, measures } = await core.runStudy(cfg, [0, 5], request);
    near(rows[0].values[2], 1); same([measures[2].limitValue, rows[0].pass], [null, null]);      // neither: the average, no limit
  });
  await test('study: an invalid variant is an error in its row only', async () => {
    const cfg = design({ params: [{ name: 'r', value: 10 }, { name: 'd', value: 5 }],
      fixtures: [{ magnets: [{ diameter: 'd', height: 3, position: { x: 10, y: 0, z: 0 } }] }],
      study: { vary: [{ param: 'd', values: '4, 0, 6, 7' }], measures: [{ name: 'B', expr: 'max(abs(hz))' }] } });
    const { rows } = await core.runStudy(cfg, [0], request);
    same(rows.map(r => r.values[0] === null), [false, false, true, false, false]);
    if (!/dimension/.test(rows[2].errors[0]) || /step/.test(rows[2].errors[0])) throw new Error(rows[2].errors[0]);
  });
  await test('study: can sweep a parameter DOF', async () => {
    const cfg = design({ params: [{ name: 'r', value: 10 }, { name: 'k', value: 2 }], dofs: [{ type: 'parameter', param: 'r', from: 6, to: 10, steps: 4 }],
      study: { vary: [{ param: 'k', values: '1, 3' }], measures: [{ name: 'm', expr: 'span(k*r)' }] } });
    same((await core.runStudy(cfg, [0], request)).rows.map(r => r.values[0]), [8, 4, 12]);
    if (!core.measureProblem(cfg, 0, 'r + max(r)').includes('one value per step')) throw new Error('r changes along this sweep');
    cfg.study.vary[0].param = 'r';
    if (!core.checkStudy(cfg, [0]).errors.get('vary.0.param').includes('DOF A')) throw new Error('r is set by DOF A');
  });
  await test('the field at one position equals the sweep there', async () => {
    const par = { type: 'parameter', param: 'r', from: 6, to: 10, steps: 4 };
    const cfg = design({ dofs: [{ ...rot, steps: 6 }, par] });
    for (const [dof, at] of [[0, [5, 3]], [1, [2, 1]]]) {
      const sweep = await core.computeSweep(cfg, dof, at, request), point = await core.computePoint(cfg, at, request);
      same(point.length, sweep.results.length);
      sweep.results.forEach((r, si) => near(point[si], r[at[dof]], 1e-9));
    }
  });
  await test('study: cancelling keeps the finished rows; a lost engine stops it', async () => {
    let n = 0;
    const res = await core.runStudy(study({ vary: [{ param: 'r', values: '6:10:0.01' }] }), [0], request, { cancelled: () => n++ >= 3 });
    if (res.complete || res.rows.length < 3 || res.rows.length > 20 || res.rows.some(r => r.values[0] === null)) throw new Error(`rows ${res.rows.length}`);
    let msg = '';
    try { await core.runStudy(study(), [0], async () => { throw new Error('gone'); }); } catch (e) { msg = e.message; }
    same(msg, 'gone');
  });
  await test('study: repaired on load, and follows a removed DOF', () => {
    same(design({ study: { dof: 9, across: { dof: 5 }, vary: 'x', measures: [{ expr: 'max(S0)' }] } }).study,
         { dof: 0, across: null, vary: [], measures: [{ name: 'm0', expr: 'max(S0)', goal: 'min', limit: '' }] });
    same('study' in design(), false);
    const s = core.studyWithoutDof({ dof: 2, across: { dof: 1, positions: 5 }, vary: [], measures: [{ name: 'm', expr: 'max(dofC - dofB)' }] }, 1);
    same([s.dof, s.across, s.measures[0].expr], [1, null, 'max(dofB - dofB_removed)']);
  });
  return results;
}
