"""Background job queue for multi-check rank runs.

Jobs continue on the server even if the browser tab is closed.
State is persisted to disk so clients can reconnect and resume viewing.
"""

from __future__ import annotations

import json
import threading
import time
import uuid
from copy import deepcopy
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from app.google_scraper import (
    GoogleBlockedError,
    close_browser_session,
)
from app.playwright_setup import headless_mode
from app.scrape_guard import (
    ScrapeBusyError,
    ScrapeCooldownError,
    apply_rate_limit_penalty,
    seconds_until_next_scrape,
)

JOBS_DIR = Path(__file__).resolve().parents[1] / "jobs"
ACTIVE_JOB_FILE = JOBS_DIR / "active_job_id.txt"

ItemStatus = str
JobStatus = str


class ItemStoppedError(Exception):
    """Raised when a queue item is stopped while waiting/retrying."""


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class JobItem:
    id: str
    domain: str
    keyword: str
    status: ItemStatus = "pending"
    rank: int | None = None
    page: int | None = None
    url: str | None = None
    message: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> JobItem:
        return cls(
            id=str(data["id"]),
            domain=str(data["domain"]),
            keyword=str(data["keyword"]),
            status=str(data.get("status", "pending")),
            rank=data.get("rank"),
            page=data.get("page"),
            url=data.get("url"),
            message=data.get("message"),
        )


@dataclass
class Job:
    id: str
    status: JobStatus = "queued"
    created_at: str = field(default_factory=_utc_now)
    updated_at: str = field(default_factory=_utc_now)
    current_index: int = 0
    total: int = 0
    items: list[JobItem] = field(default_factory=list)
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "status": self.status,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "current_index": self.current_index,
            "total": self.total,
            "completed_count": sum(
                1
                for item in self.items
                if item.status in {"found", "not-found", "error"}
            ),
            "stopped_count": sum(
                1 for item in self.items if item.status == "stopped"
            ),
            "error": self.error,
            "items": [item.to_dict() for item in self.items],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Job:
        items = [JobItem.from_dict(item) for item in data.get("items", [])]
        return cls(
            id=str(data["id"]),
            status=str(data.get("status", "queued")),
            created_at=str(data.get("created_at", _utc_now())),
            updated_at=str(data.get("updated_at", _utc_now())),
            current_index=int(data.get("current_index", 0)),
            total=int(data.get("total", len(items))),
            items=items,
            error=data.get("error"),
        )


RankRunner = Callable[[str, str], dict[str, Any]]


class JobManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._jobs: dict[str, Job] = {}
        self._worker: threading.Thread | None = None
        self._active_job_id: str | None = None
        self._cancel_requested = False
        self._stop_requested_jobs: set[str] = set()
        self._rank_runner: RankRunner | None = None
        JOBS_DIR.mkdir(parents=True, exist_ok=True)

    def configure(self, rank_runner: RankRunner) -> None:
        self._rank_runner = rank_runner
        self._load_jobs_from_disk()
        self._resume_incomplete_job()

    def create_job(self, checks: list[dict[str, str]]) -> Job:
        if not checks:
            raise ValueError("At least one domain + keyword check is required.")
        if self._rank_runner is None:
            raise RuntimeError("Job manager is not configured.")

        with self._lock:
            # Starting a new queue cancels any previous unfinished job.
            if self._active_job_id:
                previous = self._jobs.get(self._active_job_id)
                if previous and previous.status in {"queued", "running"}:
                    self._cancel_requested = True
                    self._stop_requested_jobs.add(previous.id)
                    previous.status = "cancelled"
                    previous.error = "Replaced by a newer queue."
                    self._mark_unfinished_items_stopped(
                        previous,
                        "Replaced by a newer queue.",
                    )
                    previous.updated_at = _utc_now()
                    self._persist_job(previous)

            job_id = str(uuid.uuid4())
            items = [
                JobItem(
                    id=f"item-{index + 1}",
                    domain=check["domain"].strip(),
                    keyword=check["keyword"].strip(),
                )
                for index, check in enumerate(checks)
            ]
            job = Job(
                id=job_id,
                status="queued",
                current_index=0,
                total=len(items),
                items=items,
            )
            self._jobs[job_id] = job
            self._active_job_id = job_id
            self._cancel_requested = False
            self._stop_requested_jobs.discard(job_id)
            self._persist_job(job)
            self._write_active_job_id(job_id)
            self._ensure_worker()
            return deepcopy(job)

    def stop_job(self, job_id: str) -> Job | None:
        """Stop the queue after the current check finishes. Remaining items are stopped."""
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                loaded = self._load_job_file(job_id)
                if loaded is None:
                    return None
                self._jobs[job_id] = loaded
                job = loaded

            if job.status in {"completed", "failed", "cancelled", "stopped"}:
                return deepcopy(job)

            self._stop_requested_jobs.add(job_id)
            self._mark_unfinished_items_stopped(
                job,
                "Stopped by user",
                keep_running=True,
            )
            job.error = "Stopped by user."
            job.updated_at = _utc_now()
            # If nothing is actively scraping, finalize immediately.
            has_running = any(item.status == "running" for item in job.items)
            if not has_running:
                job.status = "stopped"
                if self._active_job_id == job_id:
                    self._active_job_id = None
                    self._clear_active_job_id()
            self._persist_job(job)
            return deepcopy(job)

    def stop_job_item(self, job_id: str, item_id: str) -> Job | None:
        """Skip a single pending/waiting item (or cancel after current wait)."""
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                loaded = self._load_job_file(job_id)
                if loaded is None:
                    return None
                self._jobs[job_id] = loaded
                job = loaded

            item = next((entry for entry in job.items if entry.id == item_id), None)
            if item is None:
                raise KeyError(item_id)

            if item.status in {"found", "not-found", "error", "stopped"}:
                return deepcopy(job)

            item.status = "stopped"
            item.message = "Stopped by user"
            item.rank = None
            item.page = None
            item.url = None
            job.updated_at = _utc_now()

            # If every remaining item is terminal, finish the job.
            unfinished = [
                entry
                for entry in job.items
                if entry.status in {"pending", "waiting", "running"}
            ]
            if not unfinished and job.status in {"queued", "running"}:
                job.status = "stopped"
                job.error = "Stopped by user."
                if self._active_job_id == job_id:
                    self._active_job_id = None
                    self._clear_active_job_id()

            self._persist_job(job)
            return deepcopy(job)

    def _mark_unfinished_items_stopped(
        self,
        job: Job,
        message: str,
        *,
        keep_running: bool = False,
    ) -> None:
        for item in job.items:
            if item.status in {"pending", "waiting"}:
                item.status = "stopped"
                item.message = message
                item.rank = None
                item.page = None
                item.url = None
            elif item.status == "running" and not keep_running:
                item.status = "stopped"
                item.message = message
                item.rank = None
                item.page = None
                item.url = None

    def get_job(self, job_id: str) -> Job | None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                loaded = self._load_job_file(job_id)
                if loaded is None:
                    return None
                self._jobs[job_id] = loaded
                job = loaded
            return deepcopy(job)

    def get_active_job(self) -> Job | None:
        with self._lock:
            if self._active_job_id:
                return self.get_job(self._active_job_id)
            return None

    def _ensure_worker(self) -> None:
        if self._worker and self._worker.is_alive():
            return
        self._worker = threading.Thread(
            target=self._worker_loop,
            name="rank-job-worker",
            daemon=True,
        )
        self._worker.start()

    def _worker_loop(self) -> None:
        while True:
            with self._lock:
                job_id = self._active_job_id

            if not job_id:
                return

            job = self.get_job(job_id)
            if job is None:
                with self._lock:
                    if self._active_job_id == job_id:
                        self._active_job_id = None
                        self._clear_active_job_id()
                return

            if job.status in {"completed", "failed", "cancelled", "stopped"}:
                with self._lock:
                    # A newer job may already be active; keep working on that.
                    if self._active_job_id and self._active_job_id != job_id:
                        continue
                    if self._active_job_id == job_id:
                        self._active_job_id = None
                        self._clear_active_job_id()
                    self._stop_requested_jobs.discard(job_id)
                return

            self._process_job(job_id)

            with self._lock:
                current = self._jobs.get(job_id)
                if current and current.status in {
                    "completed",
                    "failed",
                    "cancelled",
                    "stopped",
                }:
                    if self._active_job_id and self._active_job_id != job_id:
                        continue
                    return

                if self._active_job_id and self._active_job_id != job_id:
                    continue
                return

    def _process_job(self, job_id: str) -> None:
        assert self._rank_runner is not None

        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                return
            if job.status == "cancelled":
                return
            job.status = "running"
            job.updated_at = _utc_now()
            self._persist_job(job)

        start_index = 0
        with self._lock:
            job = self._jobs[job_id]
            # Resume from first unfinished item.
            start_index = next(
                (
                    index
                    for index, item in enumerate(job.items)
                    if item.status in {"pending", "waiting", "running"}
                ),
                len(job.items),
            )

        for index in range(start_index, len(job.items)):
            with self._lock:
                if self._cancel_requested and self._active_job_id != job_id:
                    return
                job = self._jobs[job_id]
                if job.status in {"cancelled", "stopped"}:
                    self._finalize_stopped_job(job_id)
                    return
                if job_id in self._stop_requested_jobs:
                    self._mark_unfinished_items_stopped(
                        job,
                        "Stopped by user",
                        keep_running=False,
                    )
                    self._finalize_stopped_job(job_id)
                    return

                item = job.items[index]
                if item.status == "stopped":
                    continue
                if item.status in {"found", "not-found", "error"}:
                    continue

                job.current_index = index + 1
                item.status = "waiting"
                item.message = "Waiting for cooldown..."
                job.updated_at = _utc_now()
                self._persist_job(job)

            self._wait_for_scrape_ready(job_id, index)

            with self._lock:
                if self._active_job_id != job_id:
                    return
                job = self._jobs[job_id]
                if job.status in {"cancelled", "stopped"}:
                    self._finalize_stopped_job(job_id)
                    return
                if job_id in self._stop_requested_jobs:
                    self._mark_unfinished_items_stopped(
                        job,
                        "Stopped by user",
                        keep_running=False,
                    )
                    self._finalize_stopped_job(job_id)
                    return

                item = job.items[index]
                if item.status == "stopped":
                    continue

                item.status = "running"
                item.message = None
                job.updated_at = _utc_now()
                self._persist_job(job)

            try:
                result = self._run_check_with_backoff(
                    job.items[index].domain,
                    job.items[index].keyword,
                    job_id,
                    index,
                )
            except ItemStoppedError:
                with self._lock:
                    job = self._jobs[job_id]
                    item = job.items[index]
                    item.status = "stopped"
                    item.message = "Stopped by user"
                    job.updated_at = _utc_now()
                    should_finalize = (
                        job_id in self._stop_requested_jobs
                        or job.status in {"cancelled", "stopped"}
                    )
                    self._persist_job(job)
                    if should_finalize:
                        self._finalize_stopped_job(job_id)
                        return
                continue
            except Exception as exc:  # noqa: BLE001 - persist item error and continue
                with self._lock:
                    job = self._jobs[job_id]
                    item = job.items[index]
                    if item.status == "stopped":
                        continue
                    item.status = "error"
                    item.message = str(exc) or "Unable to check ranking."
                    job.updated_at = _utc_now()
                    self._persist_job(job)
                continue

            with self._lock:
                job = self._jobs[job_id]
                item = job.items[index]
                if item.status == "stopped":
                    if job_id in self._stop_requested_jobs:
                        self._finalize_stopped_job(job_id)
                        return
                    continue

                if result.get("found"):
                    item.status = "found"
                    item.rank = result.get("rank")
                    item.page = result.get("page")
                    item.url = result.get("url")
                    item.message = None
                else:
                    item.status = "not-found"
                    item.rank = None
                    item.page = None
                    item.url = None
                    item.message = result.get("message")
                job.updated_at = _utc_now()
                self._persist_job(job)

                if job_id in self._stop_requested_jobs or job.status == "stopped":
                    self._mark_unfinished_items_stopped(
                        job,
                        "Stopped by user",
                        keep_running=False,
                    )
                    self._finalize_stopped_job(job_id)
                    return

        with self._lock:
            job = self._jobs[job_id]
            if job.status not in {"cancelled", "stopped"}:
                has_stopped = any(item.status == "stopped" for item in job.items)
                job.status = "stopped" if has_stopped else "completed"
                job.current_index = job.total
                job.updated_at = _utc_now()
                self._persist_job(job)
            if self._active_job_id == job_id:
                self._active_job_id = None
                self._clear_active_job_id()
            self._stop_requested_jobs.discard(job_id)

    def _finalize_stopped_job(self, job_id: str) -> None:
        job = self._jobs.get(job_id)
        if job is None:
            return
        if job.status not in {"cancelled"}:
            job.status = "stopped"
        job.updated_at = _utc_now()
        self._persist_job(job)
        if self._active_job_id == job_id:
            self._active_job_id = None
            self._clear_active_job_id()
        self._stop_requested_jobs.discard(job_id)

    def _wait_for_scrape_ready(self, job_id: str, item_index: int) -> None:
        while True:
            with self._lock:
                if self._active_job_id != job_id:
                    return
                job = self._jobs.get(job_id)
                if job is None or job.status in {"cancelled", "stopped"}:
                    return
                if job_id in self._stop_requested_jobs:
                    return
                item = job.items[item_index]
                if item.status == "stopped":
                    return

            wait_seconds = seconds_until_next_scrape()
            if wait_seconds <= 0:
                return

            remaining = int(wait_seconds + 0.999)
            with self._lock:
                job = self._jobs[job_id]
                item = job.items[item_index]
                if item.status == "stopped":
                    return
                item.status = "waiting"
                item.message = f"Starting in {remaining}s..."
                job.updated_at = _utc_now()
                self._persist_job(job)

            time.sleep(min(1.0, wait_seconds))

    def _run_check_with_backoff(
        self,
        domain: str,
        keyword: str,
        job_id: str,
        item_index: int,
        max_retries: int = 12,
    ) -> dict[str, Any]:
        assert self._rank_runner is not None

        for attempt in range(max_retries):
            with self._lock:
                if self._active_job_id != job_id:
                    raise RuntimeError("Job was cancelled.")
                job = self._jobs.get(job_id)
                if job is None or job.status in {"cancelled", "stopped"}:
                    raise ItemStoppedError()
                if job_id in self._stop_requested_jobs:
                    raise ItemStoppedError()
                item = job.items[item_index]
                if item.status == "stopped":
                    raise ItemStoppedError()

            try:
                return self._rank_runner(domain, keyword)
            except ScrapeBusyError:
                wait_for = 5
                message = "Another check is finishing. Retrying..."
            except ScrapeCooldownError as exc:
                wait_for = max(1, int(exc.retry_after_seconds + 0.999))
                message = f"Waiting {wait_for}s before retry..."
            except GoogleBlockedError as exc:
                # Google 429 / CAPTCHA — cool down, then retry.
                # Keep the visible browser session so a solved CAPTCHA is not lost.
                wait_for = min(180, 45 + attempt * 30)
                apply_rate_limit_penalty(wait_for)
                if headless_mode():
                    close_browser_session()
                message = (
                    f"Google rate limit. Waiting {wait_for}s then retrying..."
                    if "429" in str(exc)
                    else f"Google blocked the request. Waiting {wait_for}s then retrying..."
                )
            except Exception:
                raise

            if attempt >= max_retries - 1:
                raise RuntimeError(
                    "Google is still rate-limiting this queue after several waits. "
                    "Try again in 10–15 minutes with fewer checks."
                )

            for remaining in range(wait_for, 0, -1):
                with self._lock:
                    if self._active_job_id != job_id:
                        raise RuntimeError("Job was cancelled.")
                    job = self._jobs[job_id]
                    if job.status in {"cancelled", "stopped"}:
                        raise ItemStoppedError()
                    if job_id in self._stop_requested_jobs:
                        raise ItemStoppedError()
                    item = job.items[item_index]
                    if item.status == "stopped":
                        raise ItemStoppedError()
                    item.status = "waiting"
                    item.message = (
                        message
                        if remaining == wait_for
                        else f"Waiting {remaining}s before retry..."
                    )
                    job.updated_at = _utc_now()
                    self._persist_job(job)
                time.sleep(1)

        raise RuntimeError("Rank check failed after multiple retries.")

    def _persist_job(self, job: Job) -> None:
        JOBS_DIR.mkdir(parents=True, exist_ok=True)
        path = JOBS_DIR / f"{job.id}.json"
        path.write_text(json.dumps(job.to_dict(), indent=2), encoding="utf-8")

    def _write_active_job_id(self, job_id: str) -> None:
        JOBS_DIR.mkdir(parents=True, exist_ok=True)
        ACTIVE_JOB_FILE.write_text(job_id, encoding="utf-8")

    def _clear_active_job_id(self) -> None:
        if ACTIVE_JOB_FILE.exists():
            ACTIVE_JOB_FILE.unlink()

    def _load_job_file(self, job_id: str) -> Job | None:
        path = JOBS_DIR / f"{job_id}.json"
        if not path.exists():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            return Job.from_dict(data)
        except (OSError, json.JSONDecodeError, KeyError, TypeError, ValueError):
            return None

    def _load_jobs_from_disk(self) -> None:
        if not JOBS_DIR.exists():
            return
        for path in JOBS_DIR.glob("*.json"):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                job = Job.from_dict(data)
                self._jobs[job.id] = job
            except (OSError, json.JSONDecodeError, KeyError, TypeError, ValueError):
                continue

        if ACTIVE_JOB_FILE.exists():
            try:
                active_id = ACTIVE_JOB_FILE.read_text(encoding="utf-8").strip()
                if active_id and active_id in self._jobs:
                    job = self._jobs[active_id]
                    if job.status in {"queued", "running"}:
                        self._active_job_id = active_id
                    else:
                        self._clear_active_job_id()
                else:
                    self._clear_active_job_id()
            except OSError:
                pass

    def _resume_incomplete_job(self) -> None:
        with self._lock:
            job_id = self._active_job_id
            if not job_id:
                # Find newest unfinished job if active marker missing.
                unfinished = [
                    job
                    for job in self._jobs.values()
                    if job.status in {"queued", "running"}
                ]
                if not unfinished:
                    return
                unfinished.sort(key=lambda job: job.updated_at, reverse=True)
                job_id = unfinished[0].id
                self._active_job_id = job_id
                self._write_active_job_id(job_id)

            job = self._jobs.get(job_id)
            if job is None:
                return
            if job.status in {"completed", "failed", "cancelled", "stopped"}:
                return

            # Reset stuck "running" item back so worker can retry safely.
            for item in job.items:
                if item.status == "running":
                    item.status = "pending"
                    item.message = None
            job.status = "queued"
            job.updated_at = _utc_now()
            self._persist_job(job)
            self._ensure_worker()


job_manager = JobManager()
