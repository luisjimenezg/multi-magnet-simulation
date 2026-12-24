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
  await test('CSV: columns and values', () => {
    const lines = core.buildCSV(design({ outputs: [{ name: 'q', expr: '1/hx' }] }), fake).split('\n');
    same(lines[0], 'step_index,phys_value,sensor_0_hx_mT,sensor_1_hy_mT,sensor_2_hz_mT,out_q');
    same(lines[2], '1,45.0000,0.000000,2.000000,0.000000,');
  });
  return results;
}
