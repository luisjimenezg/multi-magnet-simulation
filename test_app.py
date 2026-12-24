"""
Tests of the app in a real (headless) browser:

  1. test_core.js: formulas, migration, poses, sweeps and outputs of sim_core.js.
  2. The page itself: every demo loads and sweeps, and the main editing actions work, with no
     JavaScript error anywhere.

Starts its own server.py on a free port. Needs internet access (Three.js, Plotly and Pico CSS come
from a CDN) and the automation packages:
    pip install -r requirements-automation.txt
    playwright install chromium
Usage:
    python test_app.py
"""

import sys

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
    p.select_option("#study-preset", label="Range of a signal")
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


def main():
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
            test_page(browser, f"http://127.0.0.1:{port}")
            browser.close()
    finally:
        server.terminate()
        server.wait()
        log.close()
    print(f"\n{sum(results)} passed, {len(results) - sum(results)} failed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
