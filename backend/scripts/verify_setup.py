"""Phase 5 verification: run offline checks and optional live Google scrape test."""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from dotenv import load_dotenv

load_dotenv(BACKEND_ROOT / ".env")


class CheckResult:
    def __init__(self) -> None:
        self.passed: list[str] = []
        self.failed: list[str] = []
        self.skipped: list[str] = []

    def ok(self, name: str) -> None:
        self.passed.append(name)

    def fail(self, name: str, detail: str) -> None:
        self.failed.append(f"{name}: {detail}")

    def skip(self, name: str, detail: str) -> None:
        self.skipped.append(f"{name}: {detail}")

    @property
    def success(self) -> bool:
        return not self.failed


def check_imports(results: CheckResult) -> None:
    try:
        from app.google_scraper import normalize_domain  # noqa: F401
        from app.main import app  # noqa: F401
        from app.playwright_setup import ensure_browsers_path  # noqa: F401
        from app.scrape_guard import scrape_slot  # noqa: F401

        results.ok("imports")
    except Exception as exc:
        results.fail("imports", str(exc))


def check_domain_normalization(results: CheckResult) -> None:
    from app.google_scraper import normalize_domain

    cases = {
        "example.com": "example.com",
        "https://www.example.com/page": "example.com",
    }
    try:
        for raw, expected in cases.items():
            if normalize_domain(raw) != expected:
                raise AssertionError(f"{raw!r} -> {normalize_domain(raw)!r}, expected {expected!r}")
        normalize_domain("not-a-domain")
        results.fail("domain_normalization", "expected ValueError for invalid domain")
        return
    except ValueError:
        pass
    except Exception as exc:
        results.fail("domain_normalization", str(exc))
        return

    results.ok("domain_normalization")


def check_scrape_guard(results: CheckResult) -> None:
    from app.scrape_guard import (
        ScrapeBusyError,
        ScrapeCooldownError,
        acquire_scrape_slot,
        release_scrape_slot,
        reset_scrape_guard_state,
    )

    reset_scrape_guard_state()

    try:
        acquire_scrape_slot()
        try:
            acquire_scrape_slot()
            results.fail("scrape_guard_busy", "expected ScrapeBusyError")
            return
        except ScrapeBusyError:
            pass
        release_scrape_slot()

        try:
            acquire_scrape_slot()
            results.fail("scrape_guard_cooldown", "expected ScrapeCooldownError")
            return
        except ScrapeCooldownError:
            pass

        reset_scrape_guard_state()
        results.ok("scrape_guard_busy")
        results.ok("scrape_guard_cooldown")
    except Exception as exc:
        results.fail("scrape_guard", str(exc))
    finally:
        reset_scrape_guard_state()


def check_cache_fast_path(results: CheckResult) -> None:
    from app.main import RankCheckRequest, check_rank, set_cached_result, cache_key

    try:
        key = cache_key("cache-test.example", "cache test keyword")
        set_cached_result(
            key,
            {
                "found": True,
                "rank": 2,
                "page": 1,
                "url": "https://cache-test.example/",
            },
        )
        started = time.monotonic()
        response = check_rank(
            RankCheckRequest(domain="cache-test.example", keyword="cache test keyword")
        )
        elapsed = time.monotonic() - started
        if not response.get("found") or response.get("rank") != 2:
            results.fail("cache_fast_path", f"unexpected response: {response}")
            return
        if elapsed > 1.0:
            results.fail("cache_fast_path", f"cache response too slow ({elapsed:.2f}s)")
            return
        results.ok("cache_fast_path")
    except Exception as exc:
        results.fail("cache_fast_path", str(exc))


def check_playwright_browsers(results: CheckResult) -> None:
    from app.playwright_setup import ensure_browsers_path

    try:
        path = ensure_browsers_path()
        if not path.exists():
            results.fail("playwright_browsers", f"path missing: {path}")
            return
        results.ok("playwright_browsers")
    except Exception as exc:
        results.fail("playwright_browsers", str(exc))


def check_live_scrape(results: CheckResult) -> None:
    from fastapi import HTTPException

    from app.main import RankCheckRequest, check_rank
    from app.scrape_guard import reset_scrape_guard_state

    reset_scrape_guard_state()

    try:
        response = check_rank(
            RankCheckRequest(
                domain="wikipedia.org",
                keyword="wikipedia",
                force_refresh=True,
            )
        )
        if not response.get("found") or not response.get("rank"):
            results.fail("live_scrape", f"unexpected response: {response}")
            return
        results.ok("live_scrape")
    except HTTPException as exc:
        if exc.status_code == 429 and "blocked" in str(exc.detail).lower():
            results.skip(
                "live_scrape",
                "Google blocked the request. Wait and retry later.",
            )
            return
        results.fail("live_scrape", f"HTTP {exc.status_code}: {exc.detail}")
    except Exception as exc:
        results.fail("live_scrape", str(exc))


def check_busy_while_active(results: CheckResult) -> None:
    from fastapi import HTTPException

    from app.main import RankCheckRequest, check_rank
    from app.scrape_guard import acquire_scrape_slot, release_scrape_slot, reset_scrape_guard_state

    reset_scrape_guard_state()
    acquire_scrape_slot()
    try:
        try:
            check_rank(
                RankCheckRequest(
                    domain="example.com",
                    keyword="busy check",
                    force_refresh=True,
                )
            )
            results.fail("busy_while_active", "expected HTTP 503")
        except HTTPException as exc:
            if exc.status_code != 503:
                results.fail("busy_while_active", f"expected 503, got {exc.status_code}")
                return
            results.ok("busy_while_active")
    finally:
        release_scrape_slot()
        reset_scrape_guard_state()


def print_summary(results: CheckResult) -> None:
    print("Verification summary")
    print("--------------------")
    for name in results.passed:
        print(f"PASS  {name}")
    for name in results.skipped:
        print(f"SKIP  {name}")
    for name in results.failed:
        print(f"FAIL  {name}")

    print("--------------------")
    print(
        f"{len(results.passed)} passed, {len(results.skipped)} skipped, {len(results.failed)} failed"
    )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Verify keyword rank checker setup.")
    parser.add_argument(
        "--live",
        action="store_true",
        help="Run one live Google scrape test (wikipedia.org). Uses a real Google request.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    results = CheckResult()

    print("Running offline checks...")
    check_imports(results)
    check_domain_normalization(results)
    check_scrape_guard(results)
    check_cache_fast_path(results)
    check_playwright_browsers(results)
    check_busy_while_active(results)

    if args.live:
        print("Running live scrape check (one Google request)...")
        check_live_scrape(results)
    else:
        results.skip("live_scrape", "pass --live to run one Google scrape test")

    print_summary(results)

    if results.success:
        print("Setup OK")
        return 0

    print("Setup needs attention")
    return 1


if __name__ == "__main__":
    sys.exit(main())
