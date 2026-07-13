"""Phase 2 CLI test for the Google scraper module."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from dotenv import load_dotenv

load_dotenv(BACKEND_ROOT / ".env")

from app.google_scraper import (  # noqa: E402
    GoogleBlockedError,
    build_google_url,
    close_browser_session,
    find_domain_rank,
    search_country,
    search_language,
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Test Google rank scraping for a domain and keyword.",
    )
    parser.add_argument("domain", help="Domain to find, e.g. wikipedia.org")
    parser.add_argument("keyword", help='Keyword to search, e.g. "wikipedia"')
    parser.add_argument(
        "--show-url",
        action="store_true",
        help="Print the first Google search URL and exit without scraping.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()

    print(f"Search context: gl={search_country()}, hl={search_language()}, device=desktop")
    print(f"First page URL: {build_google_url(args.keyword, start=0)}")

    if args.show_url:
        return 0

    print(f"Checking rank for domain={args.domain!r} keyword={args.keyword!r} ...")
    print("This can take up to a few minutes when scanning deep results.")

    try:
        result = find_domain_rank(args.domain, args.keyword)
    except GoogleBlockedError as exc:
        print(f"Blocked: {exc}")
        return 2
    except ValueError as exc:
        print(f"Invalid input: {exc}")
        return 1
    except Exception as exc:
        print(f"Scraper failed: {exc}")
        return 1
    finally:
        close_browser_session()

    payload = {
        "found": result.found,
        "rank": result.rank,
        "page": result.page,
        "url": result.url,
        "message": result.message,
    }
    print(json.dumps(payload, indent=2))

    if result.found:
        print(f"Found at rank #{result.rank} on page {result.page}")
        return 0

    print(result.message or "Domain not found in top results.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
