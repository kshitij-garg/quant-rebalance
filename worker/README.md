# QuantRebalance Cloudflare Worker Proxy

Optional free-tier edge proxy (`100,000` requests/day) that gives the static GitHub Pages app clean CORS headers, Yahoo Finance crumb/cookie auth, AMFI mutual fund NAV access (`api.mfapi.in`), and edge caching—without relying on public third-party proxies like `api.allorigins.win`.

**Privacy:** Only ticker symbols (e.g. `TCS.NS`) or AMFI scheme codes are sent to this Worker. Uploaded CSV files, quantities, costs, and P&L never leave the user's browser.

## Deploy (5 minutes)

```bash
cd worker
npx wrangler login
npx wrangler deploy
```

Copy the deployed `https://quant-rebalance-proxy.<subdomain>.workers.dev` URL, open **QuantRebalance → Upload Daily CSV → Live Data Proxy**, paste it in, and save.

## Optional Free API Keys (kept secret in Cloudflare)

You don't need any key to start (Yahoo Finance + `api.mfapi.in` work automatically). If you create a free key, store it as a Worker secret—never in `docs/app.js`:

```bash
npx wrangler secret put TWELVEDATA_API_KEY
# or
npx wrangler secret put EODHD_API_KEY
```

Priority order for `/api/chart`: `EODHD_API_KEY` → `TWELVEDATA_API_KEY` → Yahoo Finance chart API.

## Endpoints

- `GET /health` — active provider availability flags (never returns keys)
- `GET /api/chart?ticker=TCS.NS` — 1-year daily OHLC (cached 5 min)
- `GET /api/fundamentals?ticker=TCS.NS` — P/E, margins, ROE, analyst targets via Yahoo crumb (cached 15 min)
- `GET /api/mf/search?q=PPFAS+Flexi` — AMFI scheme search proxy (cached 1 hr)
- `GET /api/mf/122639` — latest AMFI NAV proxy (cached 1 hr)
