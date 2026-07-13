# Keyword Rank Checker

Google Keyword Rank Checker — check where a domain ranks in Google search results for a given keyword.

**Free · No API key · Playwright Google scraping**

This project has two folders:

- `backend` — Python FastAPI API with Playwright
- `frontend` — Next.js UI with Tailwind CSS

---

## Quick start (Windows)

### 1. Backend

```powershell
cd backend
python -m venv venv
venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env
```

Install Playwright browsers (use **D: drive** if C: is full):

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH="D:\GITHUB\key-word\backend\.playwright-browsers"
playwright install chromium
```

Verify setup:

```powershell
python scripts\verify_setup.py
python scripts\verify_setup.py --live
```

Start the API:

```powershell
uvicorn app.main:app --reload --host 0.0.0.0 --port 8001
```

API docs: `http://localhost:8001/docs`

### 2. Frontend

```powershell
cd frontend
npm install
```

Create `frontend/.env.local`:

```env
NEXT_PUBLIC_API_URL=http://localhost:8001
```

Start the UI:

```powershell
npm run dev
```

Open `http://localhost:3000`

---

## How ranking works

The backend uses **Playwright** to load real Google search pages and scans organic results for your domain.

| Setting | Default |
|---------|---------|
| Country | India (`gl=in`) |
| Language | English (`hl=en`) |
| Device | Desktop |
| Max depth | Top 100 results |
| Cache | 1 hour |
| Cooldown between checks | 8 seconds |
| Delay between Google pages | 4 seconds |

No Serper or paid API is required.

---

## Configuration (`backend/.env`)

```env
SEARCH_GL=in
SEARCH_HL=en
PLAYWRIGHT_BROWSERS_PATH=.playwright-browsers
SCRAPE_PAGE_DELAY_SECONDS=4
SCRAPE_CHECK_COOLDOWN_SECONDS=8
SCRAPE_MAX_RESULTS=100
```

### Safer settings (less Google traffic)

```env
SCRAPE_MAX_RESULTS=50
SCRAPE_CHECK_COOLDOWN_SECONDS=12
SCRAPE_PAGE_DELAY_SECONDS=5
```

---

## Safety limits (protect your IP)

- **One scrape at a time** — a second concurrent request gets HTTP 503
- **Cooldown** — wait 8 seconds between live scrapes (cached checks are instant)
- **Page delays** — 4 seconds between Google result pages
- **1-hour cache** — same domain + keyword does not hit Google again
- **Personal use** — intended for low volume on your own PC, not public high-traffic hosting

### Recommended usage

- Wait for each check to finish before clicking again
- If you see a block/CAPTCHA error, stop for **30–60 minutes**
- ~20–30 unique keyword checks per day is a reasonable limit on a home IP
- Run the backend on your PC, not a cheap cloud VPS (datacenter IPs block faster)

---

## Scripts

| Command | Purpose |
|---------|---------|
| `python scripts\smoke_browser.py` | Open Google homepage once (browser test) |
| `python scripts\test_scraper.py DOMAIN "keyword"` | CLI rank check |
| `python scripts\verify_setup.py` | Offline safety/cache checks |
| `python scripts\verify_setup.py --live` | Above + one live Google scrape |

---

## API

### `GET /config`

Returns search provider, safety limits, cache TTL, and whether a scrape is active.

### `POST /check-rank`

Request:

```json
{
  "domain": "example.com",
  "keyword": "best shoes online",
  "force_refresh": false
}
```

Found:

```json
{
  "found": true,
  "rank": 4,
  "page": 1,
  "url": "https://example.com/page"
}
```

Not found:

```json
{
  "found": false,
  "message": "No website found for this domain in the top 100 Google results."
}
```

---

## Troubleshooting

### `ENOSPC` / no space when installing Chromium

Your C: drive is full. Install browsers on D::

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH="D:\GITHUB\key-word\backend\.playwright-browsers"
playwright install chromium
```

Ensure `PLAYWRIGHT_BROWSERS_PATH=.playwright-browsers` is in `backend/.env`.

### `Google blocked the request` (HTTP 429)

Google showed CAPTCHA or unusual-traffic protection. Wait 30–60 minutes, avoid rapid repeated checks, and consider `SCRAPE_MAX_RESULTS=50`.

### `Please wait before checking again` (HTTP 429)

Normal cooldown. Wait for `retry_after_seconds` or use the same domain + keyword within 1 hour (cache).

### `Another rank check is already running` (HTTP 503)

Only one scrape runs at a time. Wait for the current check to finish.

### Frontend cannot reach backend

- Backend running? `uvicorn app.main:app --reload --host 0.0.0.0 --port 8001`
- `frontend/.env.local` must point to the API: `NEXT_PUBLIC_API_URL=http://localhost:8001`

### Sharing with someone else on your network

CORS is open by default (`CORS_ALLOW_ALL=true`), so any frontend origin can call the API.

The other person still needs your **backend running and reachable**:

1. On your PC, start backend with `--host 0.0.0.0 --port 8001`
2. Find your LAN IP (e.g. `192.168.1.10`) with `ipconfig`
3. Allow port **8001** in Windows Firewall if needed
4. They set in `frontend/.env.local`:
   ```env
   NEXT_PUBLIC_API_URL=http://YOUR_LAN_IP:8001
   ```
5. They run `npm run dev` and open the frontend URL

CORS does **not** start the backend for them — it only stops the browser from blocking cross-origin requests.

### OPTIONS /check-rank returns 400

Usually an old CORS allowlist issue. With `CORS_ALLOW_ALL=true` in `backend/.env`, restart the API. Preflight should return **200**.

### Rank differs from what you see in Chrome

Rankings vary by location, device, personalization, and time. This tool uses a neutral desktop search with `gl=in` / `hl=en`.

---

## Limitations

- Not 100% reliable — Google may block automated requests
- Slow for deep scans — top 100 can take 1–2 minutes (many pages × delays)
- HTML parsing may need updates if Google changes layout
- Best for **personal / low-volume** use

---

## Error reference

| HTTP | Meaning |
|------|---------|
| 429 | Cooldown active or Google blocked the scrape |
| 503 | Another rank check is already running |
| 502 | Scrape failed unexpectedly |
| 422 | Invalid domain or keyword |
