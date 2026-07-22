"""Shared Playwright setup. Browsers default to backend/.playwright-browsers on D:."""

from __future__ import annotations

import os
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_BROWSERS_PATH = BACKEND_ROOT / ".playwright-browsers"

DESKTOP_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

BROWSER_LAUNCH_ARGS = ["--disable-blink-features=AutomationControlled"]


def headless_mode() -> bool:
    raw = os.getenv("PLAYWRIGHT_HEADLESS", "true").strip().lower()
    return raw not in {"0", "false", "no", "off"}


def ensure_browsers_path() -> Path:
    configured = os.getenv("PLAYWRIGHT_BROWSERS_PATH", "").strip()
    if configured:
        browsers_path = Path(configured)
        if not browsers_path.is_absolute():
            browsers_path = BACKEND_ROOT / browsers_path
    else:
        browsers_path = DEFAULT_BROWSERS_PATH

    browsers_path.mkdir(parents=True, exist_ok=True)
    os.environ["PLAYWRIGHT_BROWSERS_PATH"] = str(browsers_path)
    return browsers_path


def launch_browser(playwright):
    launch_kwargs = {
        "headless": headless_mode(),
        "args": BROWSER_LAUNCH_ARGS,
        "ignore_default_args": ["--enable-automation"],
    }

    try:
        return playwright.chromium.launch(channel="chrome", **launch_kwargs)
    except Exception:
        return playwright.chromium.launch(**launch_kwargs)


def create_browser_context(browser):
    return browser.new_context(
        user_agent=DESKTOP_USER_AGENT,
        viewport={"width": 1280, "height": 720},
        locale="en-IN",
    )
