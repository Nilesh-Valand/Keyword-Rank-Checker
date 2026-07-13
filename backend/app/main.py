import logging
import os
import threading
import time
from contextlib import asynccontextmanager
from copy import deepcopy
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from app.google_scraper import (
    GoogleBlockedError,
    build_google_url,
    close_browser_session,
    find_domain_rank,
    max_results_limit,
    normalize_domain,
    page_delay_seconds,
    search_country,
    search_language,
)
from app.playwright_setup import ensure_browsers_path
from app.scrape_guard import (
    ScrapeBusyError,
    ScrapeCooldownError,
    check_cooldown_seconds,
    is_scrape_active,
    scrape_slot,
    seconds_until_next_scrape,
)

load_dotenv()
ensure_browsers_path()

CACHE_TTL_SECONDS = 60 * 60
LOG_FILE = Path(__file__).resolve().parents[1] / "rank_checks.log"
DEFAULT_CORS_ORIGINS = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:3001",
    "http://127.0.0.1:3001",
]
DEFAULT_CORS_ORIGIN_REGEX = r"http://(localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3})(:\d+)?"


def cors_allow_all() -> bool:
    return os.getenv("CORS_ALLOW_ALL", "true").strip().lower() in {"1", "true", "yes", "on"}


def cors_origins() -> list[str]:
    raw = os.getenv("CORS_ORIGINS", "").strip()
    if not raw:
        return DEFAULT_CORS_ORIGINS
    return [origin.strip() for origin in raw.split(",") if origin.strip()]

_cache_lock = threading.Lock()
_rank_cache: dict[tuple[str, str, str, str], tuple[float, dict[str, Any]]] = {}

logger = logging.getLogger("rank_checker")
logger.setLevel(logging.INFO)
logger.propagate = False
if not logger.handlers:
    file_handler = logging.FileHandler(LOG_FILE, encoding="utf-8", delay=True)
    file_handler.setFormatter(
        logging.Formatter("%(asctime)s %(levelname)s domain=%(domain)s keyword=%(keyword)s result=%(result)s")
    )
    logger.addHandler(file_handler)


class RankCheckRequest(BaseModel):
    domain: str = Field(..., min_length=1)
    keyword: str = Field(..., min_length=1)
    force_refresh: bool = False


@asynccontextmanager
async def lifespan(_: FastAPI):
    yield
    close_browser_session()


app = FastAPI(title="Keyword API", lifespan=lifespan)

if cors_allow_all():
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )
else:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins(),
        allow_origin_regex=os.getenv("CORS_ORIGIN_REGEX", DEFAULT_CORS_ORIGIN_REGEX),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )


def cache_key(domain: str, keyword: str) -> tuple[str, str, str, str]:
    return (domain, keyword, search_country(), search_language())


def get_cached_result(key: tuple[str, str, str, str]) -> dict[str, Any] | None:
    now = time.time()
    with _cache_lock:
        cached = _rank_cache.get(key)
        if not cached:
            return None

        created_at, result = cached
        if now - created_at > CACHE_TTL_SECONDS:
            del _rank_cache[key]
            return None

        return deepcopy(result)


def set_cached_result(key: tuple[str, str, str, str], result: dict[str, Any]) -> None:
    with _cache_lock:
        _rank_cache[key] = (time.time(), deepcopy(result))


def log_rank_request(domain: str, keyword: str, result: dict[str, Any] | str) -> None:
    try:
        logger.info(
            "rank_check",
            extra={
                "domain": domain,
                "keyword": keyword,
                "result": result,
            },
        )
    except OSError:
        logger.debug("Unable to write rank check log", exc_info=True)


def with_debug(result: dict[str, Any], debug: bool) -> dict[str, Any]:
    if not debug:
        return result

    response = deepcopy(result)
    response["debug"] = {
        "source": "playwright",
        "search_gl": search_country(),
        "search_hl": search_language(),
    }
    return response


@app.get("/")
def read_root():
    return {"message": "Keyword API is running"}


@app.get("/health")
def health_check():
    return {"status": "ok"}


@app.get("/config")
def config_status():
    return {
        "search_provider": "playwright",
        "search_gl": search_country(),
        "search_hl": search_language(),
        "playwright_browsers_path_configured": bool(ensure_browsers_path()),
        "cache_ttl_seconds": CACHE_TTL_SECONDS,
        "scrape_page_delay_seconds": page_delay_seconds(),
        "scrape_check_cooldown_seconds": check_cooldown_seconds(),
        "scrape_max_results": max_results_limit(),
        "scrape_active": is_scrape_active(),
        "seconds_until_next_scrape": round(seconds_until_next_scrape(), 1),
    }


@app.post("/check-rank")
def check_rank(payload: RankCheckRequest, debug: bool = False):
    try:
        target_domain = normalize_domain(payload.domain)
    except ValueError as exc:
        log_rank_request(payload.domain, payload.keyword, {"error": str(exc)})
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={"error": "Invalid domain.", "message": str(exc)},
        ) from exc

    keyword = payload.keyword.strip()
    if not keyword:
        log_rank_request(target_domain, payload.keyword, {"error": "Keyword is required."})
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={"error": "Invalid keyword.", "message": "Keyword is required."},
        )

    normalized_keyword = " ".join(keyword.lower().split())
    key = cache_key(target_domain, normalized_keyword)
    bypass_cache = payload.force_refresh or debug

    if not bypass_cache:
        cached_result = get_cached_result(key)
        if cached_result is not None:
            log_rank_request(target_domain, keyword, {"cache": "hit", "response": cached_result})
            return cached_result

    log_rank_request(
        target_domain,
        keyword,
        {"scrape_request": {"search_url": build_google_url(keyword, start=0)}},
    )

    try:
        with scrape_slot():
            rank_result = find_domain_rank(target_domain, keyword)
    except ScrapeBusyError as exc:
        error_result = {
            "error": "Rank check in progress.",
            "message": str(exc),
        }
        log_rank_request(target_domain, keyword, error_result)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=error_result,
        ) from exc
    except ScrapeCooldownError as exc:
        retry_after = int(exc.retry_after_seconds + 0.999)
        error_result = {
            "error": "Please wait before checking again.",
            "message": str(exc),
            "retry_after_seconds": retry_after,
        }
        log_rank_request(target_domain, keyword, error_result)
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=error_result,
        ) from exc
    except GoogleBlockedError as exc:
        close_browser_session()
        error_result = {
            "error": "Google blocked the request.",
            "message": str(exc),
        }
        log_rank_request(target_domain, keyword, error_result)
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=error_result,
        ) from exc
    except Exception as exc:
        close_browser_session()
        error_result = {
            "error": "Google scrape failed.",
            "message": "Unable to fetch Google search results. Try again later.",
        }
        log_rank_request(target_domain, keyword, {**error_result, "detail": str(exc)})
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=error_result,
        ) from exc

    if rank_result.found:
        result = {
            "found": True,
            "rank": rank_result.rank,
            "page": rank_result.page,
            "url": rank_result.url,
        }
    else:
        result = {
            "found": False,
            "message": rank_result.message
            or f"No website found for this domain in the top {max_results_limit()} results.",
            "results_scanned": rank_result.results_scanned,
        }

    should_cache = not bypass_cache and (rank_result.found or rank_result.results_scanned > 0)
    if should_cache:
        set_cached_result(key, result)

    debug_result = with_debug(result, debug)
    if debug:
        debug_result["debug"]["search_url"] = build_google_url(keyword, start=0)

    log_rank_request(target_domain, keyword, debug_result)
    return debug_result
