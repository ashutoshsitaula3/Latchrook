"""Validate the self-contained report without a running server."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

with sync_playwright() as driver:
    browser = driver.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
    errors = []
    for width in (390, 1360):
        page = browser.new_page(viewport={"width": width, "height": 844})
        page.set_default_timeout(5000)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("request", lambda r: errors.append(r.url) if r.url.startswith("http") else None)
        page.goto(Path("Latchrook-Preview.html").resolve().as_uri())
        page.get_by_text("Offline preview").wait_for()
        assert page.get_by_role("heading",name="Webhook race testing").is_visible()
        page.keyboard.press("Tab")
        assert page.evaluate("document.activeElement.id") == "skip"
        page.keyboard.press("Enter")
        assert page.evaluate("document.activeElement.tagName") == "MAIN"
        page.click('nav [href="#deliveries"]')
        assert not page.locator("[data-action=new]").is_visible()
        for copies in (10, 25, 50, 100):
            page.select_option("#copies", str(copies))
            page.click("[data-action=burst]")
            page.get_by_text("Passed · one order saved").wait_for()
            assert page.locator(".trace").count() == copies + 1
            assert not page.locator("[data-action=resend]").is_visible()
            page.click(".x")
        page.click("[data-action=demo]")
        assert page.locator(".trace").count() == 2
        page.click(".x")
        page.click('nav [href="#verify"]')
        page.get_by_text("6 orders observed").wait_for()
        assert page.locator(".outcome").count() == 2
        assert "empty result" in page.locator(".diagnosis").inner_text()
        page.locator('[data-open="0"]').focus()
        page.keyboard.press("Enter")
        page.get_by_text("1 order observed", exact=True).wait_for()
        assert page.locator(".runCard").evaluate("(e) => e === document.activeElement")
        page.locator('[data-open="1"]').click()
        page.get_by_text("6 orders observed").wait_for()
        page.click("#gateLab summary")
        assert "Exit 2" in page.locator("#gateResult").inner_text()
        assert "Stopped at the first race trial" in page.locator("#gateResult").inner_text()
        page.get_by_role("button",name="Allow relay only").click()
        assert "Exit 0" in page.locator("#gateResult").inner_text()
        page.get_by_role("button",name="Two processes",exact=True).click()
        assert "2 instances" in page.locator("#gateResult").inner_text()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.click("#gateLab summary")
        assert page.locator(".badge.fail").count() == 2
        page.locator(".timingNote details summary").click()
        assert page.locator(".windowLine rect").count() == 6
        assert page.locator(".windowLine rect").first.bounding_box()["width"] > 0
        page.locator('[data-case="2"][data-kind="2"]').click()
        assert "relay overlap only" in page.locator(".readout").inner_text()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.locator('[data-case="2"][data-kind="0"]').click()
        page.get_by_text("1 order observed",exact=True).wait_for()
        page.locator('[data-round="1"]').click()
        assert page.locator("#trial").input_value() == "1"
        assert "database statement" in page.locator(".diagnosis").inner_text()
        assert page.evaluate("document.activeElement.dataset.round") == "1"
        page.select_option("#trial","0")
        assert page.locator('[data-round="0"]').get_attribute('aria-pressed') == "true"
        page.select_option("#trial","1")
        page.get_by_text("1 order observed",exact=True).wait_for()
        page.click("#diff")
        page.locator(".pick").first.wait_for()
        assert page.locator(".pick").count() == 8
        page.emulate_media(color_scheme="dark")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.close()
    browser.close()
    assert not errors, errors
