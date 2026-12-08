// In-browser calculation engine (used when no local server.py is reachable, i.e. the web version).
//
// Runs field_core.py - the very same Python file server.py uses - in Pyodide (CPython compiled to
// WebAssembly), inside this Web Worker so the page stays responsive during long sweeps.
// Everything happens on the user's computer: the design is never sent anywhere.
//
// Messages in:  { id, body }                 body = an /api/field request (plain or {frames})
// Messages out: { type: 'status', state: 'loading'|'ready'|'failed', detail }
//               { id, results } | { id, error, fromEngine: true }
//
// Pinned versions (verified against native CPython with experiments/pyodide_bench.html: results
// identical to ~1e-9 mT or better). Update both together and re-run that benchmark.
const PYODIDE_VERSION = '0.29.3';
const MAGPYLIB_WHEEL  = 'vendor/magpylib-5.2.3-py3-none-any.whl';

importScripts(`https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/pyodide.js`);

const status = (state, detail = '') => postMessage({ type: 'status', state, detail });

const ready = (async () => {
  status('loading', 'Python runtime');
  const py = await loadPyodide();

  status('loading', 'numpy, scipy');
  // matplotlib: magpylib imports its colour tables and figure classes at import time (only its
  // plotting functions use them, but the import must succeed). It ships with Pyodide.
  await py.loadPackage(['numpy', 'scipy', 'matplotlib']);

  status('loading', 'magpylib');
  // Unpacked directly instead of via micropip: magpylib >= 5.2.2 declares scipy >= 1.17, while
  // every Pyodide release so far ships scipy 1.14 - which gives identical results here.
  const [whl, core] = await Promise.all([
    fetch(MAGPYLIB_WHEEL).then(r => { if (!r.ok) throw new Error(`${MAGPYLIB_WHEEL}: HTTP ${r.status}`); return r.arrayBuffer(); }),
    fetch('field_core.py').then(r => { if (!r.ok) throw new Error(`field_core.py: HTTP ${r.status}`); return r.text(); }),
  ]);
  py.unpackArchive(whl, 'wheel');
  py.FS.writeFile('field_core.py', core);   // cwd (/home/pyodide) is on sys.path

  py.runPython(`
import sys, types, importlib.abc, importlib.machinery

# plotly is only used by magpylib's plotting code (one import in its display helpers). Instead of
# downloading it, satisfy that import with a placeholder module; calling anything in it fails.
class _NoPlotly(types.ModuleType):
    __path__ = []
    def __getattr__(self, name):
        if name.startswith('__'):
            raise AttributeError(name)
        def unavailable(*a, **k):
            raise RuntimeError('plotly is not available in the in-browser engine')
        return unavailable

class _PlotlyFinder(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    def find_spec(self, name, path, target=None):
        if name == 'plotly' or name.startswith('plotly.'):
            return importlib.machinery.ModuleSpec(name, self, is_package=True)
    def create_module(self, spec):
        return _NoPlotly(spec.name)
    def exec_module(self, module):
        pass

sys.meta_path.append(_PlotlyFinder())   # appended: a real plotly, if ever present, still wins

import json
import magpylib
import field_core

def run_request(body_json):
    return json.dumps(field_core.compute_request(json.loads(body_json)))
`);
  const run = py.globals.get('run_request');
  status('ready', `Pyodide ${PYODIDE_VERSION}, magpylib ${py.runPython('magpylib.__version__')}`);
  return { py, run };
})();

ready.catch(e => status('failed', String(e && e.message || e).split('\n').filter(Boolean).pop()));

onmessage = async ({ data }) => {
  const { id, body } = data;
  let engine;
  try { engine = await ready; }
  catch (e) { postMessage({ id, error: `calculation engine failed to load: ${String(e && e.message || e).split('\n').filter(Boolean).pop()}` }); return; }
  try {
    postMessage({ id, results: JSON.parse(engine.run(JSON.stringify(body))) });
  } catch (e) {
    // A Python exception: show its last line (e.g. "ValueError: magnet 0 (cylinder): ...").
    const msg = String(e && e.message || e).split('\n').filter(Boolean).pop() || 'error';
    postMessage({ id, error: msg.replace(/^(ValueError|RuntimeError):\s*/, ''), fromEngine: true });
  }
};
