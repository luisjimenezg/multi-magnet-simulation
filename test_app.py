"""
Tests of the app in a real (headless) browser:

  1. test_core.js: formulas, migration, poses, sweeps and outputs of sim_core.js.
  2. The page itself: every demo loads and sweeps, and the main editing actions work, with no
     JavaScript error anywhere.
  3. The slider position in the plots and the field arrows on the sensors.
  4. automate_export.py: gives the app's own CSV, and runs saved studies.

Starts its own server.py on a free port. Needs internet access (Three.js, Plotly and Pico CSS come
from a CDN) and the automation packages:
    pip install -r requirements-automation.txt
    playwright install chromium
Usage:
    python test_app.py [page | position | automation]      one part only, e.g. to run them at the same time
"""

import json
import subprocess
import sys
import tempfile
from pathlib import Path

from automate_export import ROOT, free_port, start_server

CORE = """async () => {
  const THREE = await import('three');
  const { runCoreTests } = await import('/test_core.js');
  const request = async body => {
    const r = await fetch('/api/field', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error), { fromBackend: true });
    return j.results;
  };
  return runCoreTests(createSimCore(THREE), THREE, request);
}"""
READY = "window.__sim_export_ready === true"

results = []


def check(name, ok, detail=""):
    results.append(ok)
    print(f"  [{'PASS' if ok else 'FAIL'}] {name}" + (f"  ({detail})" if detail and not ok else ""), flush=True)


def test_page(browser, base):
    errors = []

    def open_page(query):
        page = browser.new_context(bypass_csp=True).new_page()     # see automate_export.run_all
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(f"{base}/index.html?{query}", wait_until="load")
        page.wait_for_function(READY, timeout=60_000)
        return page

    print("\nsim_core.js")
    page = open_page("config=demos/demo1_differential_button.json&engine=server")
    for r in page.evaluate(CORE):
        check(r["name"], r["ok"], r.get("detail", ""))

    print("\nDemos")
    for demo in sorted((ROOT / "demos").glob("*.json")):
        p = open_page(f"config=demos/{demo.name}&engine=server&simulate=AB&export=AB")
        rows = p.evaluate("['A','B'].map(k => (window.__sim_export[k] || '').split('\\n').length)")
        check(f"{demo.stem}: sweeps A and B", min(rows) > 5, f"rows {rows}")

    print("\nEditing")
    field = page.locator('[data-path="fixtures.0.origin.x"]')
    field.fill("5")
    field.press("ArrowUp")
    check("arrow key steps a plain number", float(field.input_value()) > 5, field.input_value())
    field.fill("pitch/2")
    check("a formula is marked, with its value", "is-expr" in field.get_attribute("class") and "=" in field.get_attribute("title"))
    field.fill("nope")
    check("a wrong formula is marked and blocks the sweep",
          "is-error" in field.get_attribute("class") and page.locator("#simulate-0").is_disabled())
    field.fill("0")
    page.click("#simulate-0")
    page.wait_for_function("!document.getElementById('export-0').disabled", timeout=30_000)
    check("Simulate draws a plot", page.locator("#plot-0 .main-svg").count() > 0)
    page.select_option('[data-cal-dof="0"]', "0")
    curve = page.locator("#cal-result-0")
    check("calibrating an output shows its curve without simulating again", "largest error" in curve.inner_text(), curve.inner_text())
    page.click('[data-cal-freeze="0"]')
    frozen = curve.inner_text()
    page.select_option('[data-output-axis="0"]', "right")
    check("Freeze keeps the coefficients", frozen.startswith("Frozen") and curve.inner_text() == frozen, frozen)
    page.click('[data-cal-freeze="0"]')
    page.select_option('[data-cal-dof="0"]', "")
    check("calibration can be switched off", curve.count() == 0)
    n = page.locator("#dof-sliders input[type=range]").count()
    page.locator("#add-dof").evaluate("b => b.click()")
    check("Add DOF adds a slider", page.locator("#dof-sliders input[type=range]").count() == n + 1)
    page.locator("#slider-0").hover()
    page.locator("#slider-0").press("ArrowRight")
    page.wait_for_timeout(300)                                      # the 3D guides are drawn here

    print("\nStudy tab")
    p = open_page("config=demos/demo1_differential_button.json&engine=server")
    check("opening the tab doesn't change the design", p.evaluate(
        "(document.getElementById('tab-study').click(), !document.body.classList.contains('unsaved'))"))
    p.click("[data-study-add=vary]")
    values = p.locator('[data-study="vary.0.values"]')
    values.fill("8:6")
    check("a wrong range is explained and blocks the run",
          "ends below" in p.locator('[data-problem="vary.0"]').inner_text() and p.locator("[data-study-run]").is_disabled())
    name = p.locator('[data-study="vary.0.param"]').input_value()
    before = float(p.evaluate("n => document.querySelector(`[data-path='params.${n}.value']`).value", 0))
    values.fill(f"{before * 0.9}, {before}, {before * 1.1}")
    p.select_option("[data-build=fn]", "mean")
    p.click("[data-study-build]")
    check("Add writes the formula and explains it", p.locator('[data-study="measures.0.expr"]').input_value().startswith("mean(")
          and "Average of" in p.locator("[data-explain='0']").inner_text(), p.locator("[data-explain='0']").inner_text())
    formula = p.locator('[data-study="measures.0.expr"]')
    formula.fill("S0")
    formula.select_text()
    p.click("#study-funcs summary")
    p.locator("[data-study-insert='span(|)']").click()
    check("the function list inserts around the selected text", formula.input_value() == "span(S0)", formula.input_value())
    p.select_option('[data-study="measures.0.goal"]', "max")
    documented = p.evaluate("""async () => { const text = await (await fetch('help.html')).text();
        return Object.keys(createSimCore(await import('three')).MEASURE_FUNCS).filter(f => !text.includes(`<code>${f}(`)); }""")
    check("the help explains every measurement function", documented == [], documented)
    p.locator('[data-study="measures.0.limit"]').fill("0")
    p.click("[data-study-run]")
    p.wait_for_selector(".study-table tbody tr:nth-child(4)", timeout=30_000)
    check("Run lists the current design and every variant", p.locator(".study-table tbody tr").count() == 4, name)
    check("the results are plotted", p.locator("#study-plot .main-svg").count() > 0)
    p.click("[data-study-use='1']")
    now = float(p.locator('[data-path="params.0.value"]').input_value())
    check("Use puts the variant into the design", abs(now - before * 0.9) < 1e-6 and "Outdated" not in p.locator("#study-results").inner_text(), now)
    p.click("[data-study-use='0']")
    check("and 'start' restores it", float(p.locator('[data-path="params.0.value"]').input_value()) == before)

    check("no JavaScript errors", not errors, "; ".join(errors[:3]))


def test_position(browser, base):
    print("\nSlider position")
    errors = []
    page = browser.new_context(bypass_csp=True, viewport={"width": 1500, "height": 900}).new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(f"{base}/index.html?config=demos/demo1_differential_button.json&engine=server&simulate=A&stepA=4", wait_until="load")
    page.wait_for_function(READY, timeout=60_000)
    plot = page.locator("#plot-0")
    slider = lambda i=0: int(page.locator(f"#slider-{i}").input_value())
    curves = page.evaluate("document.getElementById('plot-0').data.length")

    def shown():       # the numbers at the legend entries, and the curves' values at the slider
        return page.evaluate('''() => { const el = document.getElementById('plot-0'), s = +document.getElementById('slider-0').value;
            return [[...el.querySelectorAll('.cursor-value')].map(v => +v.textContent.replace('\u2212', '-')), el.data.map(t => t.y[s])]; }''')

    def matches():
        texts, values = shown()
        return len(texts) == len(values) == curves and all(abs(a - b) <= 0.051 for a, b in zip(texts, values))

    dots = plot.locator(".plot-cursor circle, .cursor-value")
    check("nothing is marked until a slider is pointed at", dots.count() == 0 and not plot.locator(".plot-cursor").is_visible())
    page.locator("#slider-0").hover()
    check("every curve has a dot and its value", plot.locator(".plot-cursor circle").count() == curves and matches(), shown())
    page.mouse.move(5, 5)
    page.wait_for_timeout(1000)
    check("it goes away with the mouse", dots.count() == 0 and not plot.locator(".plot-cursor").is_visible())
    plot.hover()
    grip = plot.locator(".plot-cursor rect").bounding_box()
    x, y = grip["x"] + grip["width"] / 2, grip["y"] + grip["height"] * 0.9
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 60, y, steps=4)
    page.mouse.up()
    dragged = slider()
    check("dragging the line moves the slider, and the values follow", dragged > 4 and matches(), dragged)
    area = plot.locator(".nsewdrag").first.bounding_box()
    at = (area["x"] + area["width"] - 3, area["y"] + area["height"] * 0.9)
    page.wait_for_timeout(600)
    page.mouse.click(*at)
    last = int(page.locator("#slider-0").get_attribute("max"))
    check("a click in the plot moves it there", slider() >= last - 1, slider())
    page.wait_for_timeout(600)
    page.mouse.dblclick(area["x"] + 5, at[1])
    page.wait_for_timeout(400)
    check("a double click (reset zoom) leaves it where it was", slider() >= last - 1, slider())
    page.locator("#slider-1").press("ArrowRight")
    check("moving another DOF hides the values and says why", plot.locator(".plot-cursor.moved").count() == 1
          and plot.locator(".plot-cursor circle, .cursor-value").count() == 0 and page.locator("#status-0").inner_text().startswith("B moved"),
          page.locator("#status-0").inner_text())
    page.locator("#slider-1").press("ArrowLeft")
    check("moving it back restores them", matches() and "steps" in page.locator("#status-0").inner_text(),
          f"{page.locator('#status-0').inner_text()} {shown()}")

    sent = []
    page.on("request", lambda r: r.url.endswith("/api/field") and sent.append(r.url))
    page.locator("#slider-0").press("ArrowLeft")
    page.wait_for_timeout(300)
    swept = len(sent)
    page.locator("#slider-1").press("ArrowRight")
    page.wait_for_timeout(300)
    check("the field is calculated only where no sweep has it", swept == 0 and len(sent) >= 1, f"{swept}, {len(sent)}")
    page.click("#field-toggle")
    sent.clear()
    page.locator("#slider-1").press("ArrowRight")
    page.wait_for_timeout(300)
    check("and not at all when the arrows are off", not sent, len(sent))
    check("no JavaScript errors", not errors, "; ".join(errors[:3]))


def test_automation(browser, base):
    print("\nautomate_export.py")
    demo = "demos/demo1_differential_button.json"
    page = browser.new_context(bypass_csp=True).new_page()
    page.goto(f"{base}/index.html?config={demo}&engine=server&stepB=3&param.pitch=12&simulate=A&export=A", wait_until="load")
    page.wait_for_function(READY, timeout=60_000)
    by_app = page.evaluate("window.__sim_export.A")
    page.close()

    # A copy of the demo with a study; configs have to be inside the project folder.
    with tempfile.TemporaryDirectory(prefix="test_tmp_", dir=ROOT) as tmp:
        design = json.loads((ROOT / demo).read_text(encoding="utf-8"))
        design["study"] = {"dof": 0, "vary": [{"param": "pitch", "values": "12:14"}],
                           "measures": [{"name": "range", "expr": "span(S0)", "goal": "max", "limit": 0}]}
        config = Path(tmp) / "with_study.json"
        config.write_text(json.dumps(design), encoding="utf-8")

        def run(*args):
            r = subprocess.run([sys.executable, str(ROOT / "automate_export.py"), *map(str, args), "--out", tmp],
                               cwd=ROOT, capture_output=True, text=True, timeout=120)
            return r.returncode, r.stdout + r.stderr

        code, out = run(demo, "--sweep", "A", "--hold", "B=3", "--param", "pitch=12")
        made = Path(tmp) / "demo1_differential_button_dofA_Bstep3_pitch12.csv"
        check("a sweep's CSV equals the app's own", code == 0 and made.read_text(encoding="utf-8") == by_app, out)
        code, out = run(config, "--study")
        table = Path(tmp) / "with_study_study.csv"
        lines = table.read_text(encoding="utf-8").splitlines() if table.exists() else []
        check("--study saves one line per variant", code == 0 and lines[:1] == ["variant,pitch,range,pass,error"] and len(lines) == 5, out)
        code, out = run(demo, "--sweep", "A", "--param", "pitch=12,nope")
        check("a job that can't run says why; the others are saved",
              code == 1 and "unknown name 'nope'" in out and "1/2 CSV" in out, out)
        code, out = run(demo, "--study")
        check("--study without a saved study is explained", code == 1 and "no saved study" in out, out)


def main():
    parts = sys.argv[1:] or ['page', 'position', 'automation']
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        raise SystemExit("playwright is not installed:  pip install -r requirements-automation.txt\n"
                         "                              playwright install chromium")
    port = free_port()
    server, log = start_server(port)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            if 'page' in parts: test_page(browser, f"http://127.0.0.1:{port}")
            if 'position' in parts: test_position(browser, f"http://127.0.0.1:{port}")
            if 'automation' in parts: test_automation(browser, f"http://127.0.0.1:{port}")
            browser.close()
    finally:
        server.terminate()
        server.wait()
        log.close()
    print(f"\n{sum(results)} passed, {len(results) - sum(results)} failed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
