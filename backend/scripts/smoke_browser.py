"""Phase 1 smoke test: verify Playwright can launch Chromium and load Google."""

from __future__ import annotations

import sys
from pathlib import Path

GOOGLE_HOME_URL = "https://www.google.com/"
BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.playwright_setup import (  # noqa: E402
    create_browser_context,
    ensure_browsers_path,
    launch_browser,
)


def main() -> int:
    ensure_browsers_path()

    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("Playwright is not installed. Run: pip install playwright")
        return 1

    print("Launching browser...")
    try:
        with sync_playwright() as playwright:
            browser = launch_browser(playwright)
            context = create_browser_context(browser)
            page = context.new_page()
            print(f"Loading {GOOGLE_HOME_URL} ...")
            response = page.goto(GOOGLE_HOME_URL, wait_until="domcontentloaded", timeout=30000)
            title = page.title()
            status = response.status if response else "unknown"
            browser.close()
    except Exception as exc:
        print(f"Browser test failed: {exc}")
        print("Install browsers on D: drive with:")
        print(
            '  $env:PLAYWRIGHT_BROWSERS_PATH="D:\\GITHUB\\key-word\\backend\\.playwright-browsers"'
        )
        print("  playwright install chromium")
        return 1

    if not title:
        print("Browser test failed: page loaded but title was empty.")
        return 1

    print(f"Page title: {title}")
    print(f"HTTP status: {status}")
    print("Browser OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
