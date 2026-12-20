/**
 * QuantRebalance Edge Proxy (Cloudflare Worker)
 *
 * Replaces flaky public CORS proxies (e.g. api.allorigins.win) with an edge
 * endpoint you control. Only ticker symbols / AMFI scheme codes are sent here;
 * user CSV files, quantities, costs, and P&L never leave the browser.
 *
 * Optional Worker secrets (set via `wrangler secret put <NAME>`):
 *   TWELVEDATA_API_KEY  - Optional Twelve Data key for daily OHLC fallback
 *   EODHD_API_KEY       - Optional EODHD key for NSE EOD fallback
 *   ALLOWED_ORIGINS     - Comma-separated CORS allowlist (defaults to GH Pages + localhost)
 */

const DEFAULT_ORIGINS = [
  'https://kshitij-garg.github.io',
  'http://localhost:5000',
  'http://127.0.0.1:5000',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const TICKER_RE = /^[A-Z0-9._&-]{1,24}\.(NS|BO)$/;
const SCHEME_RE = /^\d{3,8}$/;

let cachedCrumb = null;
let cachedCookie = '';
let crumbExpiresAt = 0;

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowList = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const allowed = allowList.length ? allowList : DEFAULT_ORIGINS;
  const matched = allowed.includes(origin) ? origin : allowed[0];
  return {
    'Access-Control-Allow-Origin': matched,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'Vary': 'Origin',
  };
}

function jsonResponse(data, status, headers, cacheSeconds = 0) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheSeconds > 0 ? `public, max-age=${cacheSeconds}` : 'no-store',
      ...headers,
    },
  });
}

async function getYahooCrumb() {
  const now = Date.now();
  if (cachedCrumb && cachedCookie && now < crumbExpiresAt) {
    return { crumb: cachedCrumb, cookie: cachedCookie };
  }
  const initRes = await fetch('https://fc.yahoo.com/', {
    headers: { 'User-Agent': UA },
    redirect: 'manual',
  });
  const rawCookies = typeof initRes.headers.getSetCookie === 'function'
    ? initRes.headers.getSetCookie()
    : (initRes.headers.get('set-cookie') ? [initRes.headers.get('set-cookie')] : []);
  const cookiePair = rawCookies.map(c => c.split(';')[0]).filter(Boolean).join('; ');
  if (!cookiePair) return null;

  const crumbRes = await fetch('https://query2.finance.yahoo.com/v1/test/getcrumb', {
    headers: { 'User-Agent': UA, 'Cookie': cookiePair },
  });
  if (!crumbRes.ok) return null;
  const crumb = (await crumbRes.text()).trim();
  if (!crumb) return null;

  cachedCrumb = crumb;
  cachedCookie = cookiePair;
  crumbExpiresAt = now + 25 * 60 * 1000;
  return { crumb, cookie: cookiePair };
}

async function fetchYahooChart(ticker) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=1y&interval=1d`;
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } });
  if (!res.ok) return null;
  return res.json();
}

async function fetchTwelveDataChart(ticker, apiKey) {
  const symbol = ticker.replace(/\.(NS|BO)$/, '');
  const exchange = ticker.endsWith('.BO') ? 'BSE' : 'NSE';
  const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}&exchange=${exchange}&interval=1day&outputsize=252&apikey=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, { headers: { 'Accept': 'application/json' } });
  if (!res.ok) return null;
  const json = await res.json();
  if (!Array.isArray(json.values) || json.values.length === 0) return null;
  const bars = [...json.values].reverse();
  return {
    chart: {
      result: [{
        meta: {
          regularMarketPrice: parseFloat(bars[bars.length - 1].close),
          fiftyTwoWeekHigh: Math.max(...bars.map(b => parseFloat(b.high))),
          fiftyTwoWeekLow: Math.min(...bars.map(b => parseFloat(b.low))),
        },
        indicators: {
          quote: [{
            close: bars.map(b => parseFloat(b.close)),
            high: bars.map(b => parseFloat(b.high)),
            low: bars.map(b => parseFloat(b.low)),
          }],
        },
      }],
    },
    _source: 'twelvedata',
  };
}

async function fetchEodhdChart(ticker, apiKey) {
  const symbol = ticker.replace(/\.NS$/, '.NSE').replace(/\.BO$/, '.BSE');
  const from = new Date(Date.now() - 370 * 86400000).toISOString().slice(0, 10);
  const url = `https://eodhd.com/api/eod/${encodeURIComponent(symbol)}?from=${from}&fmt=json&api_token=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, { headers: { 'Accept': 'application/json' } });
  if (!res.ok) return null;
  const bars = await res.json();
  if (!Array.isArray(bars) || bars.length === 0) return null;
  return {
    chart: {
      result: [{
        meta: {
          regularMarketPrice: Number(bars[bars.length - 1].close),
          fiftyTwoWeekHigh: Math.max(...bars.map(b => Number(b.high))),
          fiftyTwoWeekLow: Math.min(...bars.map(b => Number(b.low))),
        },
        indicators: {
          quote: [{
            close: bars.map(b => Number(b.close)),
            high: bars.map(b => Number(b.high)),
            low: bars.map(b => Number(b.low)),
          }],
        },
      }],
    },
    _source: 'eodhd',
  };
}

async function fetchYahooFundamentals(ticker) {
  const auth = await getYahooCrumb();
  const modules = 'financialData,summaryDetail';
  const crumbPart = auth ? `&crumb=${encodeURIComponent(auth.crumb)}` : '';
  const url = `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(ticker)}?modules=${modules}${crumbPart}`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      'Accept': 'application/json',
      ...(auth ? { 'Cookie': auth.cookie } : {}),
    },
  });
  if (!res.ok) return null;
  return res.json();
}

export default {
  async fetch(request, env, ctx) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'GET') {
      return jsonResponse({ error: 'Method not allowed' }, 405, cors);
    }

    const url = new URL(request.url);
    const cache = caches.default;
    const cacheKey = new Request(url.toString(), { method: 'GET' });

    if (url.pathname === '/health') {
      return jsonResponse({
        ok: true,
        providers: {
          yahoo: true,
          mfapi: true,
          twelvedata: Boolean(env.TWELVEDATA_API_KEY),
          eodhd: Boolean(env.EODHD_API_KEY),
        },
      }, 200, cors);
    }

    let cached = null;
    try {
      cached = await cache.match(cacheKey);
    } catch {
      cached = null;
    }
    if (cached) {
      const cloned = new Response(cached.body, cached);
      Object.entries(cors).forEach(([k, v]) => cloned.headers.set(k, v));
      return cloned;
    }

    const putCache = resp => {
      try {
        ctx.waitUntil(cache.put(cacheKey, resp.clone()).catch(() => {}));
      } catch {
        // Cache API unavailable on this runtime
      }
    };

    // 1. Technical OHLC chart endpoint
    if (url.pathname === '/api/chart') {
      const ticker = (url.searchParams.get('ticker') || '').trim().toUpperCase();
      if (!TICKER_RE.test(ticker)) {
        return jsonResponse({ error: 'Invalid ticker format (expected e.g. TCS.NS)' }, 400, cors);
      }

      let data = null;
      if (env.EODHD_API_KEY) data = await fetchEodhdChart(ticker, env.EODHD_API_KEY);
      if (!data && env.TWELVEDATA_API_KEY) data = await fetchTwelveDataChart(ticker, env.TWELVEDATA_API_KEY);
      if (!data) data = await fetchYahooChart(ticker);
      if (!data) return jsonResponse({ error: 'Chart unavailable' }, 502, cors);

      const resp = jsonResponse(data, 200, cors, 300);
      putCache(resp);
      return resp;
    }

    // 2. Fundamentals endpoint (Yahoo crumb auth)
    if (url.pathname === '/api/fundamentals') {
      const ticker = (url.searchParams.get('ticker') || '').trim().toUpperCase();
      if (!TICKER_RE.test(ticker)) {
        return jsonResponse({ error: 'Invalid ticker format' }, 400, cors);
      }
      const data = await fetchYahooFundamentals(ticker);
      if (!data) return jsonResponse({ error: 'Fundamentals unavailable' }, 502, cors);

      const resp = jsonResponse(data, 200, cors, 900);
      putCache(resp);
      return resp;
    }

    // 3. AMFI Mutual Fund search & latest NAV proxy (api.mfapi.in lacks CORS headers)
    if (url.pathname === '/api/mf/search') {
      const q = (url.searchParams.get('q') || '').trim().slice(0, 80);
      if (q.length < 2) return jsonResponse([], 200, cors, 60);
      const mfRes = await fetch(`https://api.mfapi.in/mf/search?q=${encodeURIComponent(q)}`);
      if (!mfRes.ok) return jsonResponse({ error: 'MF search unavailable' }, 502, cors);
      const resp = jsonResponse(await mfRes.json(), 200, cors, 3600);
      putCache(resp);
      return resp;
    }

    const mfMatch = url.pathname.match(/^\/api\/mf\/(\d{3,8})$/);
    if (mfMatch && SCHEME_RE.test(mfMatch[1])) {
      const mfRes = await fetch(`https://api.mfapi.in/mf/${mfMatch[1]}/latest`);
      if (!mfRes.ok) return jsonResponse({ error: 'MF NAV unavailable' }, 502, cors);
      const resp = jsonResponse(await mfRes.json(), 200, cors, 3600);
      putCache(resp);
      return resp;
    }

    return jsonResponse({ error: 'Not found' }, 404, cors);
  },
};
