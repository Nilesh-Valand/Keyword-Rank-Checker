"""Rate limiting and concurrency guard for Google scrape requests."""

from __future__ import annotations

import os
import threading
import time
from contextlib import contextmanager


class ScrapeBusyError(Exception):
    def __init__(self, message: str | None = None) -> None:
        super().__init__(
            message or "Another rank check is already running. Please wait and try again."
        )


class ScrapeCooldownError(Exception):
    def __init__(self, retry_after_seconds: float) -> None:
        self.retry_after_seconds = max(0.0, retry_after_seconds)
        seconds = int(self.retry_after_seconds + 0.999)
        super().__init__(f"Please wait {seconds} seconds before checking again.")


_guard_lock = threading.Lock()
_scrape_active = False
_last_scrape_finished_at = 0.0


def check_cooldown_seconds() -> float:
    raw = os.getenv("SCRAPE_CHECK_COOLDOWN_SECONDS", "12").strip()
    try:
        return max(0.0, float(raw))
    except ValueError:
        return 12.0


def apply_rate_limit_penalty(wait_seconds: float) -> None:
    """Force the next scrape to wait at least wait_seconds from now."""
    global _last_scrape_finished_at

    penalty = max(0.0, float(wait_seconds))
    cooldown = check_cooldown_seconds()
    with _guard_lock:
        # Make remaining cooldown equal to max(current remaining, penalty).
        desired_elapsed = max(0.0, cooldown - penalty)
        _last_scrape_finished_at = time.monotonic() - desired_elapsed


def is_scrape_active() -> bool:
    with _guard_lock:
        return _scrape_active


def seconds_until_next_scrape() -> float:
    cooldown = check_cooldown_seconds()
    with _guard_lock:
        if _scrape_active or _last_scrape_finished_at <= 0:
            return 0.0
        elapsed = time.monotonic() - _last_scrape_finished_at
        return max(0.0, cooldown - elapsed)


def acquire_scrape_slot() -> None:
    global _scrape_active

    cooldown = check_cooldown_seconds()

    with _guard_lock:
        if _scrape_active:
            raise ScrapeBusyError()

        if _last_scrape_finished_at > 0 and cooldown > 0:
            elapsed = time.monotonic() - _last_scrape_finished_at
            remaining = cooldown - elapsed
            if remaining > 0:
                raise ScrapeCooldownError(remaining)

        _scrape_active = True


def release_scrape_slot() -> None:
    global _scrape_active, _last_scrape_finished_at

    with _guard_lock:
        _scrape_active = False
        _last_scrape_finished_at = time.monotonic()


def reset_scrape_guard_state() -> None:
    """Reset guard state. Used by verification scripts only."""
    global _scrape_active, _last_scrape_finished_at

    with _guard_lock:
        _scrape_active = False
        _last_scrape_finished_at = 0.0


@contextmanager
def scrape_slot():
    acquire_scrape_slot()
    try:
        yield
    finally:
        release_scrape_slot()
