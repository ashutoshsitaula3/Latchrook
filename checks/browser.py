"""Run after installing Playwright and its Chromium browser."""
import json
import os
import subprocess
import tempfile
from playwright.sync_api import sync_playwright

with tempfile.TemporaryDirectory() as directory, sync_playwright() as driver:
    server = subprocess.Popen(
        ["node", "server.js"], stdout=subprocess.PIPE, text=True,
        env={**os.environ, "DATA_DIR": directory, "PORT": "0", "RETRY_MS": "200"}
    )
    try:
        origin = server.stdout.readline().strip().split()[-1]
        browser = driver.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        errors = []
        for width in [1360, 390]:
            page = browser.new_page(viewport={"width": width, "height": 844})
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.set_default_timeout(25000)
            page.goto(origin)
            page.wait_for_selector(".online")
            assert page.get_by_role("heading",name="Webhook race testing").is_visible()
            page.keyboard.press("Tab")
            assert page.evaluate("document.activeElement.id") == "skip"
            page.keyboard.press("Enter")
            assert page.evaluate("document.activeElement.tagName") == "MAIN"
            page.click('nav [href="#deliveries"]')
            page.click("[data-action=demo]")
            page.locator("#history .entry").filter(has_text="Duplicate ignored").last.wait_for()
            page.click("[data-action=resend]")
            page.get_by_text("Queued job", exact=False).wait_for()
            page.click(".x")
            page.click("[data-action=new]")
            page.fill("input[name=order]", f"ORD-TEST-{width}")
            page.click("form button")
            page.get_by_text("Shop receipts").wait_for()
            page.locator("#history .entry").filter(has_text="Duplicate ignored").last.wait_for()
            page.click(".x")
            page.click('[href="#orders"]')
            page.get_by_role("button", name=f"ORD-TEST-{width}").click()
            page.get_by_text("Shop receipts").wait_for()
            page.click(".x")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            page.click('[href="#deliveries"]')
            page.click('[data-action=burst]')
            page.get_by_text("Passed · one order saved").wait_for()

            with page.expect_download() as download:
                page.click("#export")
            with open(download.value.path()) as report:
                assert json.load(report)["summary"]["passed"]
            page.click(".x")
            page.select_option("#filter","dead")
            page.locator("tr[data-id]").first.wait_for()
            page.fill("#search","missing-order-XYZ")
            page.get_by_text("No matches").wait_for()
            page.fill("#search","")
            page.select_option("#filter","")
            page.click("[data-action=new]")
            page.select_option("#mode","offline")
            page.click("form button")
            page.click("[data-action=recover]")
            page.get_by_text("Order saved",exact=True).wait_for()
            page.click(".x")
            page.click('[href="#guide"]')
            page.get_by_text("Send a checkout event").wait_for()
            page.click('nav [href="#verify"]')
            page.click("#compare")
            page.get_by_text("6 orders observed").wait_for()
            assert page.locator(".outcome").count() == 2
            assert "empty result" in page.locator(".diagnosis").inner_text()
            page.locator('[data-open="0"]').focus()
            page.keyboard.press("Enter")
            page.get_by_text("1 order observed", exact=True).wait_for()
            assert page.locator(".runCard").evaluate("(e) => e === document.activeElement")
            page.locator('[data-open="1"]').click()
            page.get_by_text("6 orders observed").wait_for()
            assert page.locator(".badge.fail").count() == 2
            page.locator(".timingNote details summary").click()
            assert page.locator(".windowLine rect").count() == 6
            assert page.locator(".windowLine rect").first.bounding_box()["width"] > 0
            page.locator('[data-case="2"][data-kind="2"]').click()
            assert "relay overlap only" in page.locator(".readout").inner_text()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            page.locator('[data-case="2"][data-kind="0"]').click()
            page.get_by_text("1 order observed",exact=True).wait_for()
            page.select_option("#trial","1")
            page.get_by_text("1 order observed",exact=True).wait_for()
            page.click("#diff")
            page.get_by_text("Comparing A and B. Select a scenario to inspect its trials.", exact=True).wait_for()
            assert page.locator(".pick").count() == 8
            page.emulate_media(color_scheme="dark")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            page.close()
        browser.close()
        assert not errors, errors
    finally:
        server.terminate()
        server.wait()
