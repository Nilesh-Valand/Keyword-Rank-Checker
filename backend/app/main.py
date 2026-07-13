import logging
import os
import threading
import time
from copy import deepcopy
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse

import requests
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

load_dotenv()

app = FastAPI(title="Keyword API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:3001",
        "http://127.0.0.1:3001",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

SERPER_SEARCH_URL = "https://google.serper.dev/search"
MAX_RESULTS = 100
RESULTS_PER_PAGE = 10
MIN_SERPER_REQUEST_INTERVAL_SECONDS = 0.25
CACHE_TTL_SECONDS = 60 * 60
LOG_FILE = Path(__file__).resolve().parents[1] / "rank_checks.log"

_rate_limit_lock = threading.Lock()
_last_serper_request_at = 0.0
_cache_lock = threading.Lock()
_rank_cache: dict[tuple[str, str, str, str, str, str], tuple[float, dict[str, Any]]] = {}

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
    country: str | None = None
    language: str | None = None
    device: Literal["desktop", "mobile"] | None = None
    location: str | None = None


def serper_gl() -> str:
    return os.getenv("SERPER_GL", "in").strip() or "in"


def serper_hl() -> str:
    return os.getenv("SERPER_HL", "en").strip() or "en"


def serper_device() -> Literal["desktop", "mobile"]:
    value = (os.getenv("SERPER_DEVICE", "desktop").strip() or "desktop").lower()
    return "mobile" if value == "mobile" else "desktop"


def resolve_search_context(payload: RankCheckRequest) -> dict[str, str | None]:
    country = (payload.country or serper_gl()).strip().lower() or "in"
    language = (payload.language or serper_hl()).strip().lower() or "en"
    device = (payload.device or serper_device()).strip().lower()
    location = payload.location.strip() if payload.location else None

    return {
        "country": country,
        "language": language,
        "device": "mobile" if device == "mobile" else "desktop",
        "location": location or None,
    }


def normalize_domain(value: str) -> str:
    normalized = value.strip().lower()
    if not normalized:
        raise ValueError("Domain is required.")

    if "://" not in normalized:
        normalized = f"https://{normalized}"

    parsed = urlparse(normalized)
    host = parsed.netloc or parsed.path.split("/", 1)[0]
    host = host.split("@")[-1].split(":", 1)[0].strip(".")

    if host.startswith("www."):
        host = host[4:]

    if not host or "." not in host or any(char.isspace() for char in host):
        raise ValueError("Invalid domain. Use a value like example.com.")

    return host


def wait_for_serper_rate_limit() -> None:
    global _last_serper_request_at

    with _rate_limit_lock:
        elapsed = time.monotonic() - _last_serper_request_at
        delay = MIN_SERPER_REQUEST_INTERVAL_SECONDS - elapsed
        if delay > 0:
            time.sleep(delay)
        _last_serper_request_at = time.monotonic()


def get_cached_result(cache_key: tuple[str, str, str, str, str, str]) -> dict[str, Any] | None:
    now = time.time()
    with _cache_lock:
        cached = _rank_cache.get(cache_key)
        if not cached:
            return None

        created_at, result = cached
        if now - created_at > CACHE_TTL_SECONDS:
            del _rank_cache[cache_key]
            return None

        return deepcopy(result)


def set_cached_result(cache_key: tuple[str, str, str, str, str, str], result: dict[str, Any]) -> None:
    with _cache_lock:
        _rank_cache[cache_key] = (time.time(), deepcopy(result))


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


def serper_error_message(response: requests.Response) -> str:
    try:
        payload: dict[str, Any] = response.json()
    except ValueError:
        return "Serper API returned an unexpected error."

    message = payload.get("message") or payload.get("error")
    if response.status_code in {401, 403}:
        return message or "Serper API key is invalid or unauthorized."
    if response.status_code == status.HTTP_429_TOO_MANY_REQUESTS:
        return message or "Serper API quota or rate limit exceeded. Try again later."

    return message or "Serper API request failed."


def serper_headers(api_key: str) -> dict[str, str]:
    return {
        "X-API-KEY": api_key,
        "Content-Type": "application/json",
    }


def result_rank(item: dict[str, Any], fallback_rank: int) -> int:
    position = item.get("position")
    if isinstance(position, int) and position > 0:
        return position
    if isinstance(position, str) and position.isdigit():
        return int(position)
    return fallback_rank


def rank_page(rank: int) -> int:
    return ((rank - 1) // RESULTS_PER_PAGE) + 1


def debug_organic_results(organic_results: list[Any]) -> list[dict[str, Any]]:
    debug_results = []
    for item in organic_results:
        if isinstance(item, dict):
            debug_results.append(
                {
                    "position": item.get("position"),
                    "title": item.get("title"),
                    "link": item.get("link"),
                }
            )
    return debug_results


def with_debug(result: dict[str, Any], debug: bool, debug_payload: dict[str, Any]) -> dict[str, Any]:
    if not debug:
        return result

    response = deepcopy(result)
    response["debug"] = debug_payload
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
        "serper_api_key_configured": os.getenv("SERPER_API_KEY") not in {None, "", "your_key_here"},
        "serper_gl": serper_gl(),
        "serper_hl": serper_hl(),
        "serper_device": serper_device(),
        "requests_available": bool(requests),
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

    search_context = resolve_search_context(payload)
    country = search_context["country"] or "in"
    language = search_context["language"] or "en"
    device = search_context["device"] or "desktop"
    location = search_context["location"]
    normalized_keyword = " ".join(keyword.lower().split())
    cache_key = (target_domain, normalized_keyword, country, language, device, location or "")
    bypass_cache = payload.force_refresh or debug

    if not bypass_cache:
        cached_result = get_cached_result(cache_key)
        if cached_result is not None:
            log_rank_request(target_domain, keyword, {"cache": "hit", "response": cached_result})
            return cached_result

    api_key = os.getenv("SERPER_API_KEY")

    if not api_key or api_key == "your_key_here":
        error_result = {
            "error": "Missing Serper API configuration.",
            "message": "Set SERPER_API_KEY in backend/.env.",
        }
        log_rank_request(target_domain, keyword, error_result)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=error_result,
        )

    checked_count = 0
    serper_page = 1
    debug_payload: dict[str, Any] = {
        "serper_requests": [],
        "serper_responses": [],
        "organic_results": [],
    }

    while checked_count < MAX_RESULTS:
        wait_for_serper_rate_limit()
        serper_request = {
            "q": keyword,
            "num": MAX_RESULTS,
            "page": serper_page,
            "gl": country,
            "hl": language,
            "device": device,
        }
        if location:
            serper_request["location"] = location
        log_rank_request(target_domain, keyword, {"serper_request": serper_request})

        try:
            response = requests.post(
                SERPER_SEARCH_URL,
                headers=serper_headers(api_key),
                json=serper_request,
                timeout=10,
            )
        except requests.Timeout as exc:
            error_result = {
                "error": "Serper API timeout.",
                "message": "The request to Serper timed out.",
            }
            log_rank_request(target_domain, keyword, error_result)
            raise HTTPException(
                status_code=status.HTTP_504_GATEWAY_TIMEOUT,
                detail=error_result,
            ) from exc
        except requests.RequestException as exc:
            error_result = {
                "error": "Serper API network error.",
                "message": "Unable to reach Serper API.",
            }
            log_rank_request(target_domain, keyword, error_result)
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=error_result,
            ) from exc

        if response.status_code != status.HTTP_200_OK:
            response_status = (
                status.HTTP_429_TOO_MANY_REQUESTS
                if response.status_code == status.HTTP_429_TOO_MANY_REQUESTS
                else status.HTTP_502_BAD_GATEWAY
            )
            error_result = {
                "error": "Serper API error.",
                "message": serper_error_message(response),
            }
            log_rank_request(target_domain, keyword, error_result)
            raise HTTPException(
                status_code=response_status,
                detail=error_result,
            )

        data = response.json()
        organic_results = data.get("organic", [])
        if debug:
            debug_payload["serper_requests"].append(serper_request)
            debug_payload["serper_responses"].append(data)
            debug_payload["organic_results"].extend(debug_organic_results(organic_results))

        if not organic_results:
            break

        for item in organic_results:
            if checked_count >= MAX_RESULTS:
                break
            if not isinstance(item, dict):
                continue

            checked_count += 1
            matched_url = item.get("link")
            if not matched_url:
                continue

            try:
                result_domain = normalize_domain(matched_url)
            except ValueError:
                continue

            rank = result_rank(item, checked_count)
            if rank > MAX_RESULTS:
                continue

            if result_domain == target_domain:
                result = {
                    "found": True,
                    "rank": rank,
                    "page": rank_page(rank),
                    "url": matched_url,
                    "search_context": search_context,
                }
                if not bypass_cache:
                    set_cached_result(cache_key, result)
                debug_result = with_debug(result, debug, debug_payload)
                log_rank_request(target_domain, keyword, debug_result)
                return debug_result

        if len(organic_results) >= MAX_RESULTS:
            break

        serper_page += 1

    result = {
        "found": False,
        "message": "No website found for this domain in the top 100 results.",
        "search_context": search_context,
    }
    if not bypass_cache:
        set_cached_result(cache_key, result)
    debug_result = with_debug(result, debug, debug_payload)
    log_rank_request(target_domain, keyword, debug_result)
    return debug_result
