# Keyword Rank Checker

Google Keyword Rank Checker — check where a domain ranks in Google search results for a given keyword.

This project has two folders:

- `backend`: Python FastAPI API
- `frontend`: Next.js app router frontend with Tailwind CSS

## Backend

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env
```

Edit `backend/.env` and add your Serper.dev API key:

```env
SERPER_API_KEY=your_key_here
```

Start the API:

```bash
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

The API will run at `http://localhost:8000`.

## Frontend

```bash
cd frontend
npm install
npm run dev
```

The frontend will run at `http://localhost:3000`.

## Serper.dev Setup

This project uses Serper.dev to fetch Google search results from `https://google.serper.dev/search`.

1. Sign up at `https://serper.dev`.
2. Copy your API key from the Serper dashboard.
3. Paste it into `backend/.env` as `SERPER_API_KEY=...`.

Serper currently advertises 2,500 free queries with no credit card required. Paid usage uses a credit top-up model rather than a monthly subscription; their public pricing lists credit bundles such as Starter at $50 for 50k credits, Standard at $375 for 500k credits, Scale at $1250 for 2.5M credits, and Ultimate at $3750 for 12.5M credits. Check Serper.dev for the latest pricing before production use.

## API

`POST /check-rank`

Request body:

```json
{
  "domain": "example.com",
  "keyword": "best shoes online"
}
```

Found response:

```json
{
  "found": true,
  "rank": 4,
  "page": 1,
  "url": "https://example.com/page"
}
```

Not-found response:

```json
{
  "found": false,
  "message": "No website found for this domain in the top 100 results."
}
```
