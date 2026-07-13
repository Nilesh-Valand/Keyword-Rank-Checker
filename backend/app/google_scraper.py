"""Google SERP scraper using Playwright."""

from __future__ import annotations

import os
import threading
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import parse_qs, urlencode, urlparse, unquote

from playwright.sync_api import Page, sync_playwright

from app.playwright_setup import create_browser_context, ensure_browsers_path, launch_browser

GOOGLE_SEARCH_URL = "https://www.google.com/search"
DEFAULT_MAX_RESULTS = 100
RESULTS_PER_PAGE = 10
DEFAULT_COUNTRY = "in"
DEFAULT_LANGUAGE = "en"
DEFAULT_PAGE_DELAY_SECONDS = 4.0
PAGE_LOAD_TIMEOUT_MS = 30000
ORGANIC_WAIT_TIMEOUT_MS = 15000
PARSE_RETRY_COUNT = 3
PARSE_RETRY_DELAY_MS = 1500

_session_lock = threading.Lock()
_browser = None
_context = None
_playwright = None
_session_warmed = False


class GoogleBlockedError(Exception):
    """Raised when Google shows CAPTCHA or an anti-bot block page."""


@dataclass(frozen=True)
class OrganicResult:
    position: int
    link: str
    title: str


@dataclass(frozen=True)
class RankMatch:
    found: bool
    rank: int | None = None
    page: int | None = None
    url: str | None = None
    message: str | None = None
    results_scanned: int = 0


def search_country() -> str:
    return os.getenv("SEARCH_GL", os.getenv("SERPER_GL", DEFAULT_COUNTRY)).strip().lower() or DEFAULT_COUNTRY


def search_language() -> str:
    return os.getenv("SEARCH_HL", os.getenv("SERPER_HL", DEFAULT_LANGUAGE)).strip().lower() or DEFAULT_LANGUAGE


def page_delay_seconds() -> float:
    raw = os.getenv("SCRAPE_PAGE_DELAY_SECONDS", str(DEFAULT_PAGE_DELAY_SECONDS)).strip()
    try:
        return max(1.0, float(raw))
    except ValueError:
        return DEFAULT_PAGE_DELAY_SECONDS


def max_results_limit() -> int:
    raw = os.getenv("SCRAPE_MAX_RESULTS", str(DEFAULT_MAX_RESULTS)).strip()
    try:
        value = int(raw)
    except ValueError:
        return DEFAULT_MAX_RESULTS

    if value < RESULTS_PER_PAGE:
        return RESULTS_PER_PAGE
    if value > DEFAULT_MAX_RESULTS:
        return DEFAULT_MAX_RESULTS
    return value


def build_google_url(keyword: str, start: int = 0) -> str:
    params = {
        "q": keyword.strip(),
        "gl": search_country(),
        "hl": search_language(),
        "num": RESULTS_PER_PAGE,
        "start": max(0, start),
    }
    return f"{GOOGLE_SEARCH_URL}?{urlencode(params)}"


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


def unwrap_google_link(href: str) -> str:
    if not href:
        return href

    if href.startswith("/url?"):
        href = f"https://www.google.com{href}"

    if "/url?" in href:
        try:
            parsed = urlparse(href)
            query = parse_qs(parsed.query)
            target = query.get("q", [None])[0] or query.get("url", [None])[0]
            if target:
                return unquote(target)
        except Exception:
            pass

    return href


def domains_match(target_domain: str, result_domain: str) -> bool:
    if target_domain == result_domain:
        return True

    return result_domain.endswith(f".{target_domain}")


def rank_page(rank: int) -> int:
    return ((rank - 1) // RESULTS_PER_PAGE) + 1


def is_google_host(host: str) -> bool:
    host = host.lower()
    return host == "google.com" or host.endswith(".google.com")


def is_blocked(page: Page) -> bool:
    current_url = (page.url or "").lower()
    if "/sorry/" in current_url or "google.com/sorry" in current_url:
        return True

    title = (page.title() or "").lower()
    if "unusual traffic" in title or "before you continue" in title:
        return True

    block_selectors = [
        "form#captcha-form",
        "#captcha-form",
        "div.g-recaptcha",
        "text=Our systems have detected unusual traffic",
        "text=I'm not a robot",
    ]
    for selector in block_selectors:
        try:
            if page.locator(selector).count() > 0:
                return True
        except Exception:
            continue

    return False


def dismiss_consent_if_present(page: Page) -> None:
    consent_selectors = [
        "button:has-text('Accept all')",
        "button:has-text('Accept All')",
        "button:has-text('I agree')",
        "button:has-text('Reject all')",
        "#L2AGLb",
    ]
    for selector in consent_selectors:
        try:
            locator = page.locator(selector)
            if locator.count() > 0 and locator.first.is_visible():
                locator.first.click(timeout=2000)
                page.wait_for_timeout(800)
                return
        except Exception:
            continue


def wait_for_organic_results(page: Page) -> None:
    selectors = [
        'div#rso a[jsname="UWckNb"]',
        'div#search a[jsname="UWckNb"]',
        'div#rso a[href^="http"] h3',
        'div#search div.g a[href^="http"]',
    ]
    for selector in selectors:
        try:
            page.wait_for_selector(selector, timeout=ORGANIC_WAIT_TIMEOUT_MS)
            page.wait_for_timeout(500)
            return
        except Exception:
            continue

    page.wait_for_timeout(2000)


def warm_up_google_session(page: Page) -> None:
    global _session_warmed

    if _session_warmed:
        return

    page.goto("https://www.google.com/ncr", wait_until="domcontentloaded", timeout=PAGE_LOAD_TIMEOUT_MS)
    dismiss_consent_if_present(page)
    page.wait_for_timeout(1000)
    _session_warmed = True


def parse_organic_results(page: Page) -> list[OrganicResult]:
    raw_results: list[dict[str, str]] = page.evaluate(
        """() => {
            const items = [];
            const seen = new Set();

            const pushAnchor = (anchor) => {
                if (!anchor) return;
                let href = anchor.href || anchor.getAttribute('href') || '';
                if (!href) return;
                if (href.startsWith('/url?')) {
                    href = 'https://www.google.com' + href;
                }
                if (seen.has(href)) return;

                try {
                    const host = new URL(href).hostname.replace(/^www\\./, '').toLowerCase();
                    if (host === 'google.com' || host.endsWith('.google.com')) return;
                    if (host.endsWith('googleusercontent.com')) return;
                } catch (error) {
                    return;
                }

                seen.add(href);
                const titleNode = anchor.querySelector('h3');
                const title = (titleNode?.innerText || anchor.innerText || '').trim();
                items.push({ link: href, title });
            };

            const primaryAnchors = document.querySelectorAll(
                '#rso a[jsname="UWckNb"], #search a[jsname="UWckNb"]'
            );
            for (const anchor of primaryAnchors) {
                pushAnchor(anchor);
            }
            if (items.length > 0) return items;

            const blocks = document.querySelectorAll('#rso div.MjjYud, #rso div.g, #search div.g');
            for (const block of blocks) {
                const anchor =
                    block.querySelector('a[href^="http"]:has(h3)') ||
                    block.querySelector('a[href^="http"]');
                pushAnchor(anchor);
            }
            if (items.length > 0) return items;

            const fallbackAnchors = document.querySelectorAll('#rso a[href^="http"], #search a[href^="http"]');
            for (const anchor of fallbackAnchors) {
                if (!anchor.querySelector('h3')) continue;
                pushAnchor(anchor);
            }

            return items;
        }"""
    )

    organic_results: list[OrganicResult] = []
    for index, item in enumerate(raw_results, start=1):
        link = unwrap_google_link((item.get("link") or "").strip())
        if not link or not link.startswith("http"):
            continue
        organic_results.append(
            OrganicResult(
                position=index,
                link=link,
                title=(item.get("title") or "").strip(),
            )
        )

    return organic_results


def load_organic_results(page: Page, keyword: str, start: int) -> list[OrganicResult]:
    url = build_google_url(keyword, start=start)
    response = page.goto(url, wait_until="domcontentloaded", timeout=PAGE_LOAD_TIMEOUT_MS)
    if response is not None and response.status >= 400:
        raise GoogleBlockedError(f"Google returned HTTP {response.status}.")

    dismiss_consent_if_present(page)
    wait_for_organic_results(page)

    if is_blocked(page):
        raise GoogleBlockedError(
            "Google blocked the request (CAPTCHA or unusual traffic). Try again later."
        )

    for attempt in range(PARSE_RETRY_COUNT):
        page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
        page.wait_for_timeout(800)
        organic_results = parse_organic_results(page)
        if organic_results:
            return organic_results
        if attempt < PARSE_RETRY_COUNT - 1:
            page.wait_for_timeout(PARSE_RETRY_DELAY_MS)
            wait_for_organic_results(page)

    return []


def _ensure_browser_session():
    global _playwright, _browser, _context

    ensure_browsers_path()

    if _playwright is None:
        _playwright = sync_playwright().start()

    if _browser is None:
        _browser = launch_browser(_playwright)

    if _context is None:
        _context = create_browser_context(_browser)

    return _context


def close_browser_session() -> None:
    global _playwright, _browser, _context, _session_warmed

    with _session_lock:
        if _context is not None:
            _context.close()
            _context = None
        if _browser is not None:
            _browser.close()
            _browser = None
        if _playwright is not None:
            _playwright.stop()
            _playwright = None
        _session_warmed = False


def find_domain_rank(domain: str, keyword: str) -> RankMatch:
    target_domain = normalize_domain(domain)
    normalized_keyword = " ".join(keyword.strip().split())
    if not normalized_keyword:
        raise ValueError("Keyword is required.")

    checked_count = 0
    start = 0
    delay_seconds = page_delay_seconds()
    max_results = max_results_limit()

    with _session_lock:
        context = _ensure_browser_session()
        page = context.new_page()

        try:
            warm_up_google_session(page)

            while checked_count < max_results:
                if start > 0:
                    time.sleep(delay_seconds)

                organic_results = load_organic_results(page, normalized_keyword, start=start)
                if not organic_results:
                    if start == 0:
                        raise GoogleBlockedError(
                            "Could not load Google search results. Try again in a few minutes."
                        )
                    break

                for item in organic_results:
                    if checked_count >= max_results:
                        break

                    checked_count += 1
                    current_rank = checked_count

                    try:
                        result_domain = normalize_domain(item.link)
                    except ValueError:
                        continue

                    if domains_match(target_domain, result_domain):
                        return RankMatch(
                            found=True,
                            rank=current_rank,
                            page=rank_page(current_rank),
                            url=item.link,
                            results_scanned=checked_count,
                        )

                if checked_count >= max_results:
                    break

                start += RESULTS_PER_PAGE
        finally:
            page.close()

    return RankMatch(
        found=False,
        message=f"No website found for {target_domain} in the top {max_results_limit()} Google results.",
        results_scanned=checked_count,
    )


def find_domain_rank_safe(domain: str, keyword: str) -> dict[str, Any]:
    try:
        result = find_domain_rank(domain, keyword)
    except GoogleBlockedError as exc:
        return {
            "found": False,
            "blocked": True,
            "message": str(exc),
        }
    except ValueError as exc:
        return {
            "found": False,
            "blocked": False,
            "message": str(exc),
        }

    if result.found:
        return {
            "found": True,
            "rank": result.rank,
            "page": result.page,
            "url": result.url,
        }

    return {
        "found": False,
        "blocked": False,
        "message": result.message,
    }
