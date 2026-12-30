"""
Batch CSV export for multi-magnet-simulation (local version).

Starts its own server.py on a free port, opens the app once in a headless browser (Playwright) and
runs its simulation code (sim_core.js) for every job. Saves one CSV per  config x sweep x held DOF
steps x parameter values  into exports/, plus exports/manifest.csv describing every file (config,
sweep, held steps, parameter values).

With --study it runs the study saved in each config (the app's Study tab) and saves its results
table, one line per variant.

Setup (one-time):
    pip install -r requirements-automation.txt
    playwright install chromium

Usage:
    python automate_export.py              # the settings below (CONFIGS, SWEEP_*, PARAM_VARIANTS)
    python automate_export.py CONFIG [CONFIG ...] [--sweep A] [--hold B=0:12] [--param gap=6,8,10]
    python automate_export.py CONFIG [CONFIG ...] --study
    python automate_export.py --help

Value lists (for --hold and --param):  6,8,10   or a range  0:12  (inclusive)  or  0:12:3  (step).
Parameter values may also be expressions (e.g. "pitch/2") - quote them in the shell.

Examples:
    # sweep A with B held at steps 0..8, once per gap value (3 gaps x 9 steps = 27 CSVs)
    python automate_export.py demos/demo1_differential_button.json --sweep A --hold B=0:8 --param gap=6,8,10
    # two parameters -> every combination; sweep both A and B
    python automate_export.py my_design.json --sweep AB --param pitch=12:16:2 --param gap=5,7
    # the studies saved in two designs, side by side
    python automate_export.py design_a.json design_b.json --study
    # list the jobs without running anything
    python automate_export.py my_design.json --sweep A --param gap=6,8 --dry-run
"""

import argparse
import asyncio
import csv
import itertools
import json
import re
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent

# ---------------------------------------------------------------------------------------------
# Settings used when no CONFIG is given on the command line
# ---------------------------------------------------------------------------------------------

# Config files to process (paths relative to this folder). default_config.json ships with the
# repo; point this at your own configs for batch runs. Step indices below must fit each config's
# DOF A / DOF B steps (out-of-range steps are clamped by the app - a warning is printed).
CONFIGS = [
    "default_config.json",
]

# Sweep A while holding B fixed at each of these step indices (0 .. DOF B steps). [] = no A sweeps.
SWEEP_A_B_FIXED = list(range(13))        # 0 .. 12

# Sweep B while holding A fixed at each of these step indices (0 .. DOF A steps). [] = no B sweeps.
SWEEP_B_A_FIXED = [0, 5, 10, 15, 20]

# Parameter variants: every job above runs once per combination of these values (cartesian
# product). Names must exist in the config's Parameters section; values may be numbers or
# expressions. {} = use the config's own values (and the original file names).
# Example: PARAM_VARIANTS = {"gap": [6, 8, 10], "pitch": [12, 14]}
PARAM_VARIANTS = {}

OUTPUT_DIR = ROOT / "exports"
DOWNLOAD_TIMEOUT_S = 60        # per calculation request
PARALLEL_PAGES = 4             # jobs run at the same time

# ---------------------------------------------------------------------------------------------

LETTERS = "ABCD"


def parse_values(text):
    """'6,8,10' -> [6, 8, 10];  '0:12' -> 0..12;  '0:1:0.25' -> 0, 0.25, ..;  other items stay text."""
    out = []
    for item in (s.strip() for s in text.split(",")):
        if not item:
            continue
        parts = item.split(":")
        if len(parts) in (2, 3) and all(_is_number(p) for p in parts):
            start, stop = float(parts[0]), float(parts[1])
            step = float(parts[2]) if len(parts) == 3 else 1.0
            if step <= 0:
                raise ValueError(f"range step must be positive: {item}")
            n = int(round((stop - start) / step + 1e-9)) + 1
            out.extend(_num(start + k * step) for k in range(max(n, 0)))
        else:
            out.append(_num(float(item)) if _is_number(item) else item)
    return out


def _is_number(s):
    try:
        float(s)
        return True
    except ValueError:
        return False


def _num(x):
    """Whole floats as int (8.0 -> 8), others rounded to kill float noise (0.30000000000000004)."""
    x = round(x, 10)
    return int(x) if x == int(x) else x


def fmt(v):
    return str(v)


def safe(text):
    """A value as a file-name fragment."""
    return re.sub(r"[^A-Za-z0-9.+-]+", "_", str(text)).strip("_")


class Config:
    """What the automation needs to know about a config file, read from its JSON."""

    def __init__(self, rel):
        self.rel = rel
        self.path = ROOT / rel
        cfg = json.loads(self.path.read_text(encoding="utf-8"))
        dofs = cfg.get("dofs")
        if not isinstance(dofs, list):          # legacy configs: dofA / dofB
            dofs = [d for d in (cfg.get("dofA"), cfg.get("dofB")) if d]
        self.dofs = dofs
        study = cfg.get("study")
        self.study = study if isinstance(study, dict) else None
        self.params = [p.get("name") for p in cfg.get("params", []) if p.get("name")]
        # parameter -> letter of the DOF whose slider sets it (a URL override would be ignored)
        self.driven = {d.get("param"): LETTERS[i] for i, d in enumerate(dofs)
                       if d.get("type") == "parameter" and d.get("param")}

    def steps(self, letter):
        s = self.dofs[LETTERS.index(letter)].get("steps")
        return s if isinstance(s, int) else None     # may be an expression: unknown here


def resolve_config_path(arg):
    """A config path as the server sees it (relative to this folder)."""
    p = Path(arg)
    p = (Path.cwd() / p).resolve() if not p.is_absolute() else p.resolve()
    if not p.is_file():
        raise SystemExit(f"config not found: {arg}")
    try:
        return p.relative_to(ROOT).as_posix()
    except ValueError:
        raise SystemExit(f"{arg}: config files must be inside {ROOT} (the server only serves that folder)")


def make_job(cfg, sweep, holds, params, study=False):
    """One CSV: a sweep of DOF `sweep`, or (study=True) the config's saved study."""
    name = f"{Path(cfg.rel).stem}_study" if study else f"{Path(cfg.rel).stem}_dof{sweep}"
    name += "".join(f"_{L}step{s}" for L, s in holds.items())
    name += "".join(f"_{k}{safe(v)}" for k, v in params.items())
    return dict(config=cfg, sweep=sweep, study=study, holds=holds, params=params, dest=OUTPUT_DIR / f"{name}.csv")


def param_combos(variants):
    names = list(variants)
    for values in itertools.product(*(variants[n] for n in names)):
        yield dict(zip(names, values))


def jobs_from_settings():
    jobs = []
    for rel in CONFIGS:
        cfg = Config(resolve_config_path(str(ROOT / rel)))
        for params in param_combos(PARAM_VARIANTS):
            jobs += [make_job(cfg, "A", {"B": b}, params) for b in SWEEP_A_B_FIXED]
            jobs += [make_job(cfg, "B", {"A": a}, params) for a in SWEEP_B_A_FIXED]
    return jobs


def jobs_from_args(args):
    holds = {}
    for h in args.hold:
        letter, _, values = h.partition("=")
        letter = letter.strip().upper()
        if letter not in LETTERS or not values:
            raise SystemExit(f"--hold {h!r}: expected e.g. B=0:12 or B=0,5,10")
        holds[letter] = [int(v) for v in parse_values(values)]
    variants = {}
    for prm in args.param:
        name, _, values = prm.partition("=")
        if not name.strip() or not values:
            raise SystemExit(f"--param {prm!r}: expected e.g. gap=6,8,10 or gap=6:10:0.5")
        variants[name.strip()] = parse_values(values)
    sweeps = [c for c in args.sweep.upper() if c in LETTERS]
    if not sweeps:
        raise SystemExit(f"--sweep {args.sweep!r}: expected DOF letters, e.g. A or AB")

    jobs = []
    for arg in args.configs:
        cfg = Config(resolve_config_path(arg))
        for params in param_combos(variants):
            if args.study:
                for steps in itertools.product(*(holds[L] for L in sorted(holds))):
                    jobs.append(make_job(cfg, "", dict(zip(sorted(holds), steps)), params, study=True))
                continue
            for sweep in sweeps:
                held = {L: v for L, v in sorted(holds.items()) if L != sweep}
                for steps in itertools.product(*held.values()):
                    jobs.append(make_job(cfg, sweep, dict(zip(held, steps)), params))
    return jobs


def check_jobs(jobs):
    """Problems that would otherwise give a missing or mislabelled CSV. Returns (errors, warnings)."""
    errors, warnings = set(), set()
    for j in jobs:
        cfg, n = j["config"], len(j["config"].dofs)
        if j["study"]:
            if cfg.study is None:
                errors.add(f"{cfg.rel}: has no saved study - set one up in the app's Study tab and save the design")
                continue
            across = cfg.study.get("across") or {}
            for L in j["holds"]:
                if LETTERS.index(L) in (cfg.study.get("dof", 0), across.get("dof")):
                    errors.add(f"{cfg.rel}: the study moves DOF {L} itself, so it can't be held")
            for v in cfg.study.get("vary") or []:
                if v.get("param") in j["params"]:
                    errors.add(f"{cfg.rel}: the study already varies {v['param']!r}")
        for L in [*j["sweep"], *j["holds"]]:
            if LETTERS.index(L) >= n:
                errors.add(f"{cfg.rel}: has {n} DOF(s), there is no DOF {L}")
        for L, s in j["holds"].items():
            if LETTERS.index(L) < n:
                top = cfg.steps(L)
                if s < 0 or (top is not None and s > top):
                    warnings.add(f"{cfg.rel}: DOF {L} has steps 0..{top}; step {s} will be clamped")
        for name in j["params"]:
            if name not in cfg.params:
                errors.add(f"{cfg.rel}: no parameter named {name!r} (has: {', '.join(cfg.params) or 'none'})")
            elif name in cfg.driven:
                errors.add(f"{cfg.rel}: parameter {name!r} is set by DOF {cfg.driven[name]}'s slider - "
                           f"vary it with --hold {cfg.driven[name]}=... instead")
    return sorted(errors), sorted(warnings)


def describe(j):
    holds = ", ".join(f"{L}={s}" for L, s in j["holds"].items())
    params = ", ".join(f"{k}={fmt(v)}" for k, v in j["params"].items())
    return " | ".join(x for x in ("study" if j["study"] else f"sweep {j['sweep']}", j["config"].rel, holds, params) if x)


# --------------------------------------------------------------------------------------- server

def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def start_server(port):
    """Our own server.py (never an already-running, possibly outdated copy), ready when it answers."""
    log = tempfile.NamedTemporaryFile(prefix="magnet_sim_server_", suffix=".log", delete=False)
    proc = subprocess.Popen([sys.executable, str(ROOT / "server.py"), "--port", str(port)],
                            cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
    deadline = time.time() + 60
    while time.time() < deadline:
        if proc.poll() is not None:
            log.close()
            tail = Path(log.name).read_text(encoding="utf-8", errors="replace")[-2000:]
            raise SystemExit(f"server.py stopped during start-up:\n{tail}")
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1) as r:
                if json.load(r).get("ok"):
                    return proc, log
        except OSError:
            pass
        time.sleep(0.3)
    proc.terminate()
    raise SystemExit("server.py did not answer within 60 s")


# ------------------------------------------------------------------------------------- browser

# Runs in the page, once: window.__batch = { load, sweep, study }. The calculations are sim_core.js,
# the same code the app itself uses, so a CSV is identical to one exported by hand; only the user
# interface is left out. Each job works on its own copy of the design.
BATCH_JS = r"""async ({ timeoutMs }) => {
  const core = createSimCore(await import('three'));
  const designs = {};
  const request = async body => {
    const r = await fetch('api/field', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                                         body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || `the server answered ${r.status}`), { fromBackend: true });
    return j.results;
  };
  const between = (v, top) => Math.min(Math.max(0, Math.round(+v || 0)), top);

  // The design with the job's parameter values, and the step of every DOF: the held ones, and the
  // others at the slider positions saved in the config (as when the app opens it).
  const prepare = job => {
    const cfg = core.migrateConfig(structuredClone(designs[job.config]));
    if (!cfg.fixtures || !cfg.sensors || !cfg.dofs.length) throw new Error('the config is missing fixtures, sensors or dofs');
    const saved = Array.isArray(cfg.sliderSteps) ? cfg.sliderSteps : [];
    delete cfg.sliderSteps;
    const tops = () => core.resolveConfig(cfg, cfg.dofs.map(() => 0), null).state.dofs.map(d => d.steps);
    const before = tops();
    for (const [name, text] of Object.entries(job.params)) cfg.params.find(p => p.name === name).value = core.parseRawInput(text);
    const after = tops();                       // a step count may itself depend on a parameter
    const steps = after.map((top, i) => {
      const held = job.holds[core.dofLabel(i)];
      if (held !== undefined) return between(held, top);
      const s = between(saved[i], before[i]);
      return top === before[i] ? s : between(s / before[i] * top, top);
    });
    return { cfg, steps };
  };

  window.__batch = {
    load: (name, text) => { designs[name] = JSON.parse(text); },
    sweep: async job => {
      const { cfg, steps } = prepare(job), i = job.sweep.charCodeAt(0) - 65;
      const { state, errors } = core.resolveConfig(cfg, steps, null);
      if (errors.size) throw new Error([...errors].map(([path, msg]) => `${path}: ${msg}`).join('\n'));
      const why = core.sweepProblem(state, i);
      if (why) throw new Error(why);
      return { csv: core.buildCSV(cfg, await core.computeSweep(cfg, i, steps, request, state)) };
    },
    study: async job => {
      const { cfg, steps } = prepare(job);
      const { errors } = core.checkStudy(cfg, steps);
      if (errors.size) throw new Error([...errors].map(([path, msg]) => `study ${path}: ${msg}`).join('\n'));
      let told = Date.now();
      const res = await core.runStudy(cfg, steps, request, { onProgress: (done, total) => {
        if (Date.now() - told < 5000) return;
        told = Date.now();
        console.info(`[batch] ${job.label}: ${done} of ${total} sweeps`);
      } });
      // Summary: how many variants pass, and the best one by the first measurement with a better direction.
      const rows = res.rows.length > 1 ? res.rows.slice(1) : res.rows, k = Math.max(0, res.measures.findIndex(q => q.goal !== 'none')), m = res.measures[k];
      const good = rows.filter(r => r.values[k] !== null && r.pass !== false);
      const pool = good.length ? good : rows.filter(r => r.values[k] !== null);
      const best = pool.length && m.goal !== 'none' ? pool.reduce((a, b) => ((m.goal === 'max' ? b.values[k] > a.values[k] : b.values[k] < a.values[k]) ? b : a)) : null;
      const num = v => String(+v.toPrecision(5));
      return {
        csv: core.studyCSV(res),
        summary: [`${rows.length} variant${rows.length === 1 ? '' : 's'}`,
                  res.measures.some(q => q.limitValue !== null) ? `${rows.filter(r => r.pass).length} pass` : '',
                  rows.some(r => r.errors.some(Boolean)) ? `${rows.filter(r => r.errors.some(Boolean)).length} with errors (see the CSV)` : '',
                  best ? `best ${m.name} ${num(best.values[k])}${res.params.length ? ` at ${res.params.map(n => `${n}=${num(best.params[n])}`).join(', ')}` : ''}` : ''
                 ].filter(Boolean).join('; ')
      };
    }
  };
}"""


async def run_job(page, j, sem, counter, total):
    async with sem:
        payload = {"config": j["config"].rel, "sweep": j["sweep"], "holds": j["holds"], "label": describe(j),
                   "params": {k: fmt(v) for k, v in j["params"].items()}}
        try:
            # Errors come back as text: an exception would carry Playwright's own wrapping.
            out = await page.evaluate("""([kind, job]) => window.__batch[kind](job).catch(e => ({
                error: e.name === 'TimeoutError' ? 'no answer in time (see --timeout)' : String(e.message || e) }))""",
                                      ["study" if j["study"] else "sweep", payload])
        except Exception as exc:
            out = {"error": str(exc).splitlines()[0]}
        counter[0] += 1
        head = f"[{counter[0]}/{total}] {describe(j)} ... "
        if out.get("csv"):
            j["dest"].write_text(out["csv"], encoding="utf-8")
            j["status"] = "ok"
            print(f"{head}saved -> {j['dest'].name}" + (f"\n      {out['summary']}" if out.get("summary") else ""), flush=True)
        else:
            j["status"] = "failed"
            print("\n".join([f"{head}FAILED"] + [f"      {line}" for line in out["error"].splitlines()[:6]]), flush=True)


async def run_all(jobs, base, parallel, timeout_s):
    try:
        from playwright.async_api import async_playwright
    except ImportError:
        raise SystemExit("playwright is not installed. Run:\n"
                         "  pip install -r requirements-automation.txt\n  playwright install chromium")
    sem, counter = asyncio.Semaphore(parallel), [0]
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        try:
            # bypass_csp: the app's Content-Security-Policy (no 'unsafe-eval') would block some of
            # Playwright's own helpers. Only this automation browser is affected.
            page = await (await browser.new_context(bypass_csp=True)).new_page()
            page.on("console", lambda m: print(f"      {m.text[8:]}", flush=True) if m.text.startswith("[batch] ") else None)
            try:
                await page.goto(base, wait_until="domcontentloaded")
                await page.evaluate(BATCH_JS, {"timeoutMs": timeout_s * 1000})
            except Exception as exc:
                raise SystemExit("the app page could not be prepared (it needs internet access for Three.js): "
                                 + str(exc).splitlines()[0])
            for cfg in {j["config"].rel: j["config"] for j in jobs}.values():
                await page.evaluate("([name, text]) => window.__batch.load(name, text)",
                                    [cfg.rel, cfg.path.read_text(encoding="utf-8")])
            await asyncio.gather(*(run_job(page, j, sem, counter, len(jobs)) for j in jobs))
        finally:
            await browser.close()


def write_manifest(jobs):
    """exports/manifest.csv: one row per CSV (rows of earlier runs for other files are kept)."""
    path = OUTPUT_DIR / "manifest.csv"
    rows = {}
    if path.exists():
        with path.open(newline="", encoding="utf-8") as f:
            rows = {r["file"]: r for r in csv.DictReader(f)}
    for j in jobs:
        if j.get("status") == "ok":
            rows[j["dest"].name] = {
                "file": j["dest"].name, "config": j["config"].rel, "sweep": "study" if j["study"] else j["sweep"],
                "held_steps": "; ".join(f"{L}={s}" for L, s in j["holds"].items()),
                "params": "; ".join(f"{k}={fmt(v)}" for k, v in j["params"].items()),
                "created": time.strftime("%Y-%m-%d %H:%M:%S"),
            }
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["file", "config", "sweep", "held_steps", "params", "created"])
        w.writeheader()
        w.writerows(sorted(rows.values(), key=lambda r: r["file"]))
    return path


def main():
    global OUTPUT_DIR
    ap = argparse.ArgumentParser(
        description="Batch CSV export: config x sweep x held DOF steps x parameter values.",
        epilog="Without CONFIG, the settings at the top of automate_export.py are used.")
    ap.add_argument("configs", nargs="*", metavar="CONFIG", help="config JSON file(s) inside this folder")
    ap.add_argument("--sweep", help="DOF letter(s) to sweep, e.g. A or AB (default A)")
    ap.add_argument("--study", action="store_true",
                    help="run the study saved in each config (Study tab) instead of plain sweeps")
    ap.add_argument("--hold", action="append", default=[], metavar="L=STEPS",
                    help="hold DOF L at each of these steps, e.g. B=0:12 (repeatable; "
                         "unheld DOFs stay at the config's saved slider positions)")
    ap.add_argument("--param", action="append", default=[], metavar="NAME=VALUES",
                    help="run once per value of this parameter, e.g. gap=6,8,10 (repeatable: "
                         "every combination)")
    ap.add_argument("--out", help=f"output folder (default {OUTPUT_DIR.relative_to(ROOT)})")
    ap.add_argument("--parallel", type=int, default=PARALLEL_PAGES, help=f"jobs at a time (default {PARALLEL_PAGES})")
    ap.add_argument("--timeout", type=int, default=DOWNLOAD_TIMEOUT_S, help=f"seconds per calculation request (default {DOWNLOAD_TIMEOUT_S})")
    ap.add_argument("--port", type=int, help="server port (default: a free one)")
    ap.add_argument("--dry-run", action="store_true", help="list the jobs and checks, run nothing")
    args = ap.parse_args()

    if args.out:
        OUTPUT_DIR = (Path.cwd() / args.out).resolve()

    if not args.configs and (args.hold or args.param or args.sweep or args.study):
        raise SystemExit("--sweep/--study/--hold/--param need at least one CONFIG on the command line")
    if args.study and args.sweep:
        raise SystemExit("--study sweeps the DOF chosen in the study: leave --sweep out")
    args.sweep = args.sweep or "A"
    jobs = jobs_from_args(args) if args.configs else jobs_from_settings()
    if not jobs:
        raise SystemExit("nothing to do (no jobs)")

    names = [j["dest"].name for j in jobs]
    dupes = sorted({n for n in names if names.count(n) > 1})
    errors, warnings = check_jobs(jobs)
    if dupes:
        errors.append(f"jobs would overwrite each other's file: {', '.join(dupes[:5])}")
    for w in warnings:
        print(f"warning: {w}")
    if errors:
        raise SystemExit("cannot run:\n  " + "\n  ".join(errors))

    if args.dry_run:
        for j in jobs:
            print(f"{describe(j)}  ->  {j['dest'].name}")
        print(f"\n{len(jobs)} job(s); nothing run (--dry-run)")
        return

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    port = args.port or free_port()
    print(f"Starting server.py on port {port} ...", flush=True)
    server, log = start_server(port)
    t0 = time.time()
    try:
        asyncio.run(run_all(jobs, f"http://127.0.0.1:{port}/index.html", max(1, args.parallel), args.timeout))
    finally:
        server.terminate()
        server.wait()
        log.close()
        Path(log.name).unlink(missing_ok=True)

    ok = sum(j.get("status") == "ok" for j in jobs)
    manifest = write_manifest(jobs)
    print(f"\nDone in {time.time() - t0:.1f} s: {ok}/{len(jobs)} CSV file(s) in {OUTPUT_DIR}"
          f"  (index: {manifest.name})")
    if ok < len(jobs):
        sys.exit(1)


if __name__ == "__main__":
    main()
