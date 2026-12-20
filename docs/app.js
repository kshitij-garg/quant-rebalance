/**
 * QuantRebalance | Standalone Browser Engine
 * CSV-first, privacy-first client-side portfolio rebalancer for GitHub Pages.
 *
 * - Uploaded CSV files are parsed strictly in browser memory (never uploaded).
 * - Public third-party CORS proxies are NOT used.
 * - Live quotes/fundamentals/AMFI NAVs run only when you configure your own
 *   Cloudflare Worker proxy URL (see /worker in this repo). Only ticker
 *   symbols or scheme search terms are sent to that proxy.
 */
'use strict';

const PROXY_STORAGE_KEY = 'quant_api_proxy';
const FETCH_TIMEOUT_MS = 6000;
const FETCH_CONCURRENCY = 4;

// ── STATE ──────────────────────────────────────────────────────────────────────
const state = {
  holdings: [], rawHoldings: [], metrics: {}, rebalancePlan: null,
  activeView: 'view-holdings', activeCategory: 'all', activeRecCategory: 'all',
  quickFilter: 'all', searchQuery: '', sortColumn: 'val', sortDirection: 'desc',
  viewMode: 'flat', theme: 'ft-paper', dataSource: 'demo',
  rebalanceParams: { strategy_key: 'core_satellite', rebalance_mode: 'smart_inflow', fresh_capital: 0, tolerance_band: 3.0 },
  charts: { allocation: null, drift: null },
  yfinanceCache: {}, cacheTTL: 5 * 60 * 1000,
  proxyUrl: '',
};

// ── STRATEGIES ─────────────────────────────────────────────────────────────────
const STRATEGIES = {
  core_satellite: { name: 'Strategic Core-Satellite (Recommended)', description: '40% Core Equity & Index ETFs, 25% Mid/Small Alpha, 10% Gold Hedge, 25% Arbitrage Buffer.', targets: { 'Direct Equities': 18, 'Index & Sectoral ETFs': 22, 'Mutual Funds': 25, 'Commodities': 10, 'Arbitrage / Cash': 25 } },
  balanced_growth: { name: 'Aggressive Growth', description: 'High equity: 25% Direct, 30% Index ETFs, 25% MF, 10% Commodities, 10% Arbitrage.', targets: { 'Direct Equities': 25, 'Index & Sectoral ETFs': 30, 'Mutual Funds': 25, 'Commodities': 10, 'Arbitrage / Cash': 10 } },
  wealth_preservation: { name: 'Conservative Wealth Preservation', description: 'Defensive: 40% Arbitrage, 15% Commodities, 15% Direct, 15% ETFs, 15% MF.', targets: { 'Direct Equities': 15, 'Index & Sectoral ETFs': 15, 'Mutual Funds': 15, 'Commodities': 15, 'Arbitrage / Cash': 40 } },
  risk_parity: { name: 'All-Weather Risk Parity', description: 'Balanced risk across all asset classes.', targets: { 'Direct Equities': 15, 'Index & Sectoral ETFs': 20, 'Mutual Funds': 15, 'Commodities': 20, 'Arbitrage / Cash': 30 } },
};

// ── HELPERS & ESCAPING ─────────────────────────────────────────────────────────
function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function formatINR(val, decimals = 0) {
  if (val === null || val === undefined || isNaN(val)) return '₹0';
  return '₹' + Number(val).toLocaleString('en-IN', { maximumFractionDigits: decimals, minimumFractionDigits: decimals });
}
function formatPct(val, withPlus = false) {
  if (val === null || val === undefined || isNaN(val)) return '0.0%';
  const n = Number(val);
  return (withPlus && n > 0 ? '+' : '') + n.toFixed(2) + '%';
}
function round1(v) { return Math.round(v * 10) / 10; }
function round2(v) { return Math.round(v * 100) / 100; }
function avg(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0; }

function normalizeProxyUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  try {
    const u = new URL(s);
    const isHttps = u.protocol === 'https:';
    const isLocalHttp = u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
    if (!isHttps && !isLocalHttp) return '';
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function showToast(message, type = 'info') {
  const c = document.getElementById('toast-container');
  if (!c) return;
  const t = document.createElement('div');
  t.className = `toast toast-${type}`;
  const span = document.createElement('span');
  span.textContent = String(message ?? '');
  t.appendChild(span);
  c.appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; setTimeout(() => t.remove(), 200); }, 3500);
}

function updateStatusBadge(title, subtitle) {
  const titleEl = document.getElementById('market-status-title');
  const syncEl = document.getElementById('last-sync-time');
  if (titleEl) titleEl.textContent = title;
  if (syncEl) syncEl.textContent = subtitle;
}

// ── INIT ───────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  initProxyConfig();
  setupEventListeners();
  loadSampleData();
});

function initProxyConfig() {
  const saved = localStorage.getItem(PROXY_STORAGE_KEY) || '';
  state.proxyUrl = normalizeProxyUrl(saved);
  const input = document.getElementById('proxy-url-input');
  if (input && state.proxyUrl) input.value = state.proxyUrl;
}

// ── THEME ──────────────────────────────────────────────────────────────────────
function initTheme() { setTheme(localStorage.getItem('quant_ft_theme') || 'ft-paper'); }
function setTheme(theme) {
  state.theme = theme;
  document.body.classList.toggle('ft-dark-theme', theme === 'ft-dark');
  document.body.classList.toggle('ft-paper-theme', theme !== 'ft-dark');
  const icon = document.getElementById('theme-toggle-icon'), txt = document.getElementById('theme-toggle-text');
  if (icon) icon.textContent = theme === 'ft-dark' ? '☀️' : '🌙';
  if (txt) txt.textContent = theme === 'ft-dark' ? 'FT Paper Edition' : 'FT Dark Edition';
  localStorage.setItem('quant_ft_theme', theme);
  if (state.activeView === 'view-allocation') renderAllocationCharts();
}

// ── EVENT LISTENERS ────────────────────────────────────────────────────────────
function setupEventListeners() {
  document.getElementById('btn-theme-toggle')?.addEventListener('click', () => setTheme(state.theme === 'ft-paper' ? 'ft-dark' : 'ft-paper'));
  document.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click', () => switchView(btn.dataset.view)));
  document.querySelectorAll('#category-filter-buttons .category-chip').forEach(chip => chip.addEventListener('click', () => {
    document.querySelectorAll('#category-filter-buttons .category-chip').forEach(c => c.classList.remove('active'));
    chip.classList.add('active'); state.activeCategory = chip.dataset.category; state.activeRecCategory = 'all';
    updateActiveFilterBanner(); renderHoldingsTable();
  }));
  [['chip-filter-oversold', 'oversold'], ['chip-filter-strong-buy', 'strong_buy'], ['chip-filter-gainers', 'gainers'], ['chip-filter-laggards', 'laggards']].forEach(([id, filter]) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('click', () => {
      if (state.quickFilter === filter) { state.quickFilter = 'all'; el.classList.remove('active'); }
      else { document.querySelectorAll('.isolation-chip').forEach(c => c.classList.remove('active')); el.classList.add('active'); state.quickFilter = filter; }
      updateActiveFilterBanner(); renderHoldingsTable();
    });
  });
  document.querySelectorAll('th.sortable-th').forEach(th => th.addEventListener('click', () => {
    const col = th.dataset.sort;
    if (state.sortColumn === col) state.sortDirection = state.sortDirection === 'desc' ? 'asc' : 'desc';
    else { state.sortColumn = col; state.sortDirection = col === 'instrument' ? 'asc' : 'desc'; }
    updateSortHeaderIndicators(); renderHoldingsTable();
  }));
  const btnGrouped = document.getElementById('btn-mode-grouped'), btnFlat = document.getElementById('btn-mode-flat');
  btnGrouped?.addEventListener('click', () => { btnGrouped.classList.add('active'); btnFlat?.classList.remove('active'); state.viewMode = 'grouped'; renderHoldingsTable(); });
  btnFlat?.addEventListener('click', () => { btnFlat.classList.add('active'); btnGrouped?.classList.remove('active'); state.viewMode = 'flat'; renderHoldingsTable(); });
  const si = document.getElementById('holding-search-input'), bc = document.getElementById('btn-clear-search');
  si?.addEventListener('input', e => { state.searchQuery = e.target.value.toLowerCase().trim(); if (bc) bc.style.display = state.searchQuery ? 'block' : 'none'; updateActiveFilterBanner(); renderHoldingsTable(); });
  bc?.addEventListener('click', () => { if (si) si.value = ''; state.searchQuery = ''; bc.style.display = 'none'; updateActiveFilterBanner(); renderHoldingsTable(); });
  document.getElementById('btn-reset-filters')?.addEventListener('click', resetAllFilters);
  document.getElementById('btn-refresh-data')?.addEventListener('click', () => {
    state.yfinanceCache = {};
    if (!state.proxyUrl) {
      showToast('No proxy URL configured. Open Upload Daily CSV to add your Cloudflare Worker URL.', 'info');
      return;
    }
    if (state.rawHoldings.length > 0) enrichAndRender(state.rawHoldings, true);
    else showToast('Upload a CSV first to refresh quotes.', 'info');
  });
  document.querySelectorAll('.strategy-card').forEach(card => card.addEventListener('click', () => {
    document.querySelectorAll('.strategy-card').forEach(c => c.classList.remove('selected'));
    card.classList.add('selected'); state.rebalanceParams.strategy_key = card.dataset.strategy; runRebalanceSimulation();
  }));
  const btnSmart = document.getElementById('btn-mode-smart'), btnFull = document.getElementById('btn-mode-full');
  btnSmart?.addEventListener('click', () => { btnSmart.classList.add('active'); btnFull?.classList.remove('active'); state.rebalanceParams.rebalance_mode = 'smart_inflow'; runRebalanceSimulation(); });
  btnFull?.addEventListener('click', () => { btnFull.classList.add('active'); btnSmart?.classList.remove('active'); state.rebalanceParams.rebalance_mode = 'full_rebalance'; runRebalanceSimulation(); });
  const slc = document.getElementById('slider-fresh-capital'), lbc = document.getElementById('lbl-fresh-capital');
  slc?.addEventListener('input', e => { state.rebalanceParams.fresh_capital = Number(e.target.value); if (lbc) lbc.textContent = formatINR(Number(e.target.value)); });
  slc?.addEventListener('change', runRebalanceSimulation);
  const slt = document.getElementById('slider-tolerance'), lbt = document.getElementById('lbl-tolerance');
  slt?.addEventListener('input', e => { state.rebalanceParams.tolerance_band = Number(e.target.value); if (lbt) lbt.textContent = `±${Number(e.target.value).toFixed(1)}%`; });
  slt?.addEventListener('change', runRebalanceSimulation);
  document.getElementById('btn-calculate-rebalance')?.addEventListener('click', runRebalanceSimulation);
  document.getElementById('btn-copy-orders')?.addEventListener('click', copyOrdersToClipboard);
  document.getElementById('btn-export-orders-csv')?.addEventListener('click', exportOrdersToCSV);

  const um = document.getElementById('upload-modal');
  document.getElementById('btn-open-upload-modal')?.addEventListener('click', () => um?.classList.add('open'));
  document.getElementById('upload-modal-close-btn')?.addEventListener('click', () => um?.classList.remove('open'));
  document.getElementById('modal-close-btn')?.addEventListener('click', () => document.getElementById('deepdive-modal')?.classList.remove('open'));

  document.getElementById('btn-save-proxy')?.addEventListener('click', () => {
    const input = document.getElementById('proxy-url-input');
    const normalized = normalizeProxyUrl(input?.value || '');
    if (!normalized) {
      showToast('Enter a valid https:// Worker URL (or http://localhost).', 'error');
      return;
    }
    state.proxyUrl = normalized;
    state.yfinanceCache = {};
    localStorage.setItem(PROXY_STORAGE_KEY, normalized);
    if (input) input.value = normalized;
    showToast('Proxy URL saved locally. Refreshing live quotes...', 'success');
    if (state.rawHoldings.length > 0) enrichAndRender(state.rawHoldings, true);
  });
  document.getElementById('btn-clear-proxy')?.addEventListener('click', () => {
    state.proxyUrl = '';
    state.yfinanceCache = {};
    localStorage.removeItem(PROXY_STORAGE_KEY);
    const input = document.getElementById('proxy-url-input');
    if (input) input.value = '';
    updateStatusBadge(state.dataSource === 'demo' ? 'DEMO SNAPSHOT' : 'LOCAL CSV MODE', 'No proxy · in-memory only');
    showToast('Proxy cleared. Running in local CSV-only mode.', 'info');
  });

  const dz = document.getElementById('csv-dropzone'), fi = document.getElementById('csv-file-input');
  if (dz && fi) {
    dz.addEventListener('click', () => fi.click());
    dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', e => { e.preventDefault(); dz.classList.remove('dragover'); if (e.dataTransfer.files[0]) handleCSVFile(e.dataTransfer.files[0]); });
    fi.addEventListener('change', e => { if (e.target.files[0]) handleCSVFile(e.target.files[0]); fi.value = ''; });
  }
  document.getElementById('btn-load-sample')?.addEventListener('click', () => { um?.classList.remove('open'); loadSampleData(); });
}

// ── CSV HANDLING ───────────────────────────────────────────────────────────────
function splitCSVLine(line) {
  const out = [];
  let cur = '', inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function handleCSVFile(file) {
  const um = document.getElementById('upload-modal');
  um?.classList.remove('open');
  showToast(`Reading ${file.name} locally in memory...`, 'info');
  const reader = new FileReader();
  reader.onload = e => {
    const parsed = parseZerodhaCSV(e.target.result);
    if (parsed.length === 0) { showToast('No valid holdings found in CSV. Check format.', 'error'); return; }
    state.dataSource = 'csv';
    state.yfinanceCache = {};
    showToast(`Loaded ${parsed.length} holdings locally (file not uploaded).`, 'success');
    enrichAndRender(parsed, false);
  };
  reader.onerror = () => showToast('Failed to read file.', 'error');
  reader.readAsText(file);
}

function parseZerodhaCSV(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const headerIdx = lines.findIndex(l => {
    const cols = splitCSVLine(l).map(h => h.toLowerCase());
    return cols.some(h => h === 'instrument' || h === 'symbol' || h === 'stock name') && cols.some(h => h === 'qty.' || h === 'qty' || h === 'quantity');
  });
  if (headerIdx === -1) return [];
  const headers = splitCSVLine(lines[headerIdx]).map(h => h.toLowerCase());
  const findCol = names => headers.findIndex(h => names.includes(h));
  const ci = {
    instrument: findCol(['instrument', 'symbol', 'stock name', 'scrip name', 'trading symbol']),
    qty: findCol(['qty.', 'qty', 'quantity', 'available qty']),
    avg_cost: findCol(['avg. cost', 'avg cost', 'average price', 'buy avg']),
    ltp: findCol(['ltp', 'last price', 'current price', 'nav', 'close']),
    invested: findCol(['invested', 'invested value', 'buy value']),
    cur_val: findCol(['cur. val', 'cur val', 'current value']),
    pnl: findCol(['p&l', 'p & l', 'unrealized p&l']),
    net_chg: findCol(['net chg.', 'net chg', 'p&l %']),
    day_chg: findCol(['day chg.', 'day chg', '1d change %']),
  };
  const holdings = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const parts = splitCSVLine(lines[i]);
    const instrument = (parts[ci.instrument] || '').trim();
    const qtyRaw = ci.qty >= 0 ? parts[ci.qty] : '';
    const qty = parseFloat(String(qtyRaw).replace(/,/g, ''));
    if (!instrument || isNaN(qty) || qty <= 0) continue;
    const num = idx => (idx >= 0 ? parseFloat(String(parts[idx] || '').replace(/,/g, '')) : NaN);
    const avgCost = isNaN(num(ci.avg_cost)) ? 0 : num(ci.avg_cost);
    const ltp = isNaN(num(ci.ltp)) ? 0 : num(ci.ltp);
    const invested = isNaN(num(ci.invested)) ? round2(qty * avgCost) : num(ci.invested);
    const curVal = isNaN(num(ci.cur_val)) ? round2(qty * ltp) : num(ci.cur_val);
    const pnl = isNaN(num(ci.pnl)) ? round2(curVal - invested) : num(ci.pnl);
    const netChg = isNaN(num(ci.net_chg)) ? (invested > 0 ? round2((pnl / invested) * 100) : 0) : num(ci.net_chg);
    const dayChg = isNaN(num(ci.day_chg)) ? 0 : num(ci.day_chg);
    const classified = classifyHolding(instrument);
    holdings.push({ instrument, quantity: qty, avg_cost: avgCost, ltp, invested, current_value: curVal, pnl, net_chg: netChg, day_chg: dayChg, live_price: ltp, ...classified });
  }
  return holdings;
}

function classifyHolding(name) {
  const upper = name.toUpperCase();
  const isGoldSilver = upper.includes('GOLD') || upper.includes('SILVER') || upper.includes('HDFCMFGETF');
  const etfPatterns = ['BEES', 'SETF', 'ETF'];
  if (!isGoldSilver && (upper.includes('ARBITRAGE') || upper.includes('LIQUID'))) {
    return { asset_class: 'Arbitrage / Cash', sub_class: 'Arbitrage Fund', is_equity: false, is_etf: false, is_mf: true, ticker: null };
  }
  if (etfPatterns.some(p => upper.includes(p)) && !upper.includes('FUND')) {
    return { asset_class: isGoldSilver ? 'Commodities' : 'Index & Sectoral ETFs', sub_class: isGoldSilver ? 'Commodity ETF' : 'Index ETF', is_equity: false, is_etf: true, is_mf: false, ticker: upper + '.NS' };
  }
  const mfKw = ['FUND', 'FLEXI', 'ELSS', 'NIFTY', 'SAVINGS'];
  if (mfKw.some(k => upper.includes(k)) || name.includes(' ')) {
    if (isGoldSilver) return { asset_class: 'Commodities', sub_class: 'Commodity MF', is_equity: false, is_etf: false, is_mf: true, ticker: null };
    let sc = 'Multi Cap Fund';
    if (upper.includes('SMALL')) sc = 'Small Cap Fund';
    else if (upper.includes('MID')) sc = 'Mid Cap Fund';
    else if (upper.includes('LARGE')) sc = 'Large Cap Fund';
    else if (upper.includes('ELSS') || upper.includes('TAX')) sc = 'ELSS Tax Saver';
    else if (upper.includes('INDEX') || upper.includes('NIFTY')) sc = 'Index Fund';
    else if (upper.includes('FLEXI')) sc = 'Flexi Cap Fund';
    else if (upper.includes('NATURAL') || upper.includes('ENERGY')) sc = 'Thematic Fund';
    return { asset_class: 'Mutual Funds', sub_class: sc, is_equity: false, is_etf: false, is_mf: true, ticker: null };
  }
  const lc = ['RELIANCE', 'TCS', 'INFY', 'ICICIBANK', 'BHARTIARTL', 'LT', 'SUNPHARMA'];
  return { asset_class: 'Direct Equities', sub_class: lc.includes(upper) ? 'Large Cap' : 'Mid Cap', is_equity: true, is_etf: false, is_mf: false, ticker: upper + '.NS' };
}

// ── SYNTHETIC DEMO DATA (purely random fictional values — zero real holdings) ──
const SAMPLE_CSV = `"Instrument","Qty.","Avg. cost","LTP","Invested","Cur. val","P&L","Net chg.","Day chg.",""
"RELIANCE",42,2480.00,2640.00,104160.00,110880.00,6720.00,6.45,0.42,""
"TCS",28,3540.00,3825.00,99120.00,107100.00,7980.00,8.05,-0.18,""
"INFY",65,1460.00,1545.00,94900.00,100425.00,5525.00,5.82,0.84,""
"ICICIBANK",90,1045.00,1135.00,94050.00,102150.00,8100.00,8.61,0.31,""
"BHARTIARTL",55,1190.00,1295.00,65450.00,71225.00,5775.00,8.82,0.65,""
"LT",22,3280.00,3510.00,72160.00,77220.00,5060.00,7.01,-0.22,""
"SUNPHARMA",48,1535.00,1655.00,73680.00,79440.00,5760.00,7.82,0.49,""
"NIFTYBEES",520,242.00,258.50,125840.00,134420.00,8580.00,6.82,0.28,""
"BANKBEES",215,476.00,508.00,102340.00,109220.00,6880.00,6.72,0.19,""
"AUTOBEES",430,208.00,221.00,89440.00,95030.00,5590.00,6.25,0.52,""
"CPSEETF",1100,76.50,83.20,84150.00,91520.00,7370.00,8.76,0.14,""
"HDFCNIF100",340,218.00,233.00,74120.00,79220.00,5100.00,6.88,0.21,""
"MOM30",260,312.00,296.00,81120.00,76960.00,-4160.00,-5.13,-0.74,""
"HDFCMFGETF",1650,61.50,68.00,101475.00,112200.00,10725.00,10.57,0.61,""
"SILVERBEES",1150,74.00,78.40,85100.00,90160.00,5060.00,5.95,0.72,""
"HDFC Nifty 50 Index Fund",1100.000,178.00,191.00,195800.00,210100.00,14300.00,7.30,0.24,""
"UTI Nifty Next 50 Index Fund",2200.000,54.50,58.80,119900.00,129360.00,9460.00,7.89,-0.12,""
"PPFAS Dynamic Flexi Cap Fund",1800.000,71.00,76.40,127800.00,137520.00,9720.00,7.61,0.16,""
"SBI Bluechip Equity Fund",1400.000,81.50,86.20,114100.00,120680.00,6580.00,5.77,-0.19,""
"ICICI Prudential Multi Cap Fund",700.000,146.00,141.50,102200.00,99050.00,-3150.00,-3.08,-0.55,""
"Axis Midcap Growth Fund",950.000,94.00,102.00,89300.00,96900.00,7600.00,8.51,-0.33,""
"Sample Liquid Arbitrage Fund",20000.000,36.20,37.25,724000.00,745000.00,21000.00,2.90,0.03,""`;

function loadSampleData() {
  const parsed = parseZerodhaCSV(SAMPLE_CSV);
  state.dataSource = 'demo';
  showToast(`Synthetic demo portfolio loaded (${parsed.length} random holdings).`, 'info');
  enrichAndRender(parsed, false);
}

// ── CSV-FIRST RENDER + OPTIONAL WORKER ENRICHMENT ──────────────────────────────
function renderAll(holdings) {
  state.holdings = holdings;
  state.metrics = computePortfolioMetrics(holdings);
  renderKPICards();
  renderCategoryFocusCards();
  renderHoldingsTable();
  updateSortHeaderIndicators();
  runRebalanceSimulation();
}

async function runWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

async function enrichAndRender(rawHoldings, isRefresh) {
  state.rawHoldings = rawHoldings;
  const refreshBtn = document.getElementById('btn-refresh-data');

  // 1. Render immediately from CSV / demo values — zero blocking spinner!
  const baseline = rawHoldings.map(h => ({
    ...h,
    technical: null,
    fundamental: null,
    analysis: calculateAnalysis(h, null, null),
  }));
  renderAll(baseline);

  if (!state.proxyUrl) {
    updateStatusBadge(
      state.dataSource === 'demo' ? 'DEMO SNAPSHOT' : 'LOCAL CSV MODE',
      'In-memory only · no proxy'
    );
    return;
  }

  // 2. If user configured their own Worker proxy, enrich in bounded parallel batches.
  if (refreshBtn) refreshBtn.disabled = true;
  updateStatusBadge('UPDATING VIA PROXY', 'Fetching quotes...');
  const enriched = await runWithConcurrency(rawHoldings, FETCH_CONCURRENCY, h => enrichHolding(h));
  const liveHits = enriched.filter(h => h.technical || h.mf_nav_updated).length;
  renderAll(enriched);

  const timeStr = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  if (liveHits > 0) {
    updateStatusBadge('PROXY LIVE FEED', `${liveHits}/${enriched.length} updated · ${timeStr} IST`);
    if (isRefresh) showToast(`Updated ${liveHits}/${enriched.length} holdings via proxy.`, 'success');
  } else {
    updateStatusBadge('CSV FALLBACK', `Proxy unreachable · showing CSV values`);
    if (isRefresh) showToast('Proxy unreachable; keeping CSV values.', 'error');
  }
  if (refreshBtn) refreshBtn.disabled = false;
}

async function enrichHolding(h) {
  const result = { ...h };
  const ticker = h.ticker;
  let techData = null, fundData = null, mfNavUpdated = false;

  if (ticker) {
    const cached = getCached(ticker);
    if (cached) { techData = cached.tech; fundData = cached.fund; }
    else {
      [techData, fundData] = await Promise.all([
        fetchTechnicalData(ticker),
        h.is_equity ? fetchFundamentalData(ticker) : Promise.resolve(null),
      ]);
      setCache(ticker, techData, fundData);
    }
    if (techData?.current_price) {
      result.live_price = techData.current_price;
      result.current_value = round2(h.quantity * techData.current_price);
      result.pnl = round2(result.current_value - h.invested);
      result.net_chg = h.invested > 0 ? round2((result.pnl / h.invested) * 100) : 0;
      if (techData.day_chg_pct !== null && techData.day_chg_pct !== undefined) {
        result.day_chg = techData.day_chg_pct;
      }
    }
  } else if (h.is_mf && state.proxyUrl) {
    const nav = await fetchMutualFundNav(h.instrument, h.ltp);
    if (nav && nav > 0) {
      result.live_price = nav;
      result.current_value = round2(h.quantity * nav);
      result.pnl = round2(result.current_value - h.invested);
      result.net_chg = h.invested > 0 ? round2((result.pnl / h.invested) * 100) : 0;
      mfNavUpdated = true;
    }
  }

  const analysis = calculateAnalysis(result, techData, fundData);
  return { ...result, technical: techData, fundamental: fundData, mf_nav_updated: mfNavUpdated, analysis };
}

function getCached(ticker) {
  const e = state.yfinanceCache[ticker];
  if (!e || Date.now() - e.time > state.cacheTTL) return null;
  return e;
}
function setCache(ticker, tech, fund) {
  state.yfinanceCache[ticker] = { tech, fund, time: Date.now() };
}

// ── PROXY FETCHING (timeouts + zero public CORS proxies) ───────────────────────
async function fetchJsonWithTimeout(url, timeoutMs = FETCH_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTechnicalData(ticker) {
  if (!state.proxyUrl) return null;
  const json = await fetchJsonWithTimeout(`${state.proxyUrl}/api/chart?ticker=${encodeURIComponent(ticker)}`);
  const result = json?.chart?.result?.[0];
  if (!result) return null;

  const meta = result.meta || {}, quotes = result.indicators?.quote?.[0] || {};
  const rawC = quotes.close || [], rawH = quotes.high || [], rawL = quotes.low || [];
  const closes = [], highs = [], lows = [];
  for (let i = 0; i < rawC.length; i++) {
    if (rawC[i] == null) continue;
    closes.push(Number(rawC[i]));
    highs.push(rawH[i] != null ? Number(rawH[i]) : Number(rawC[i]));
    lows.push(rawL[i] != null ? Number(rawL[i]) : Number(rawC[i]));
  }
  if (!closes.length) return null;

  const price = Number(meta.regularMarketPrice || closes[closes.length - 1]);
  const prevClose = closes.length >= 2 ? closes[closes.length - 2] : (meta.previousClose || meta.chartPreviousClose);
  const dayChgPct = prevClose && prevClose > 0 ? round2(((price - prevClose) / prevClose) * 100) : null;
  const sma20 = closes.length >= 20 ? avg(closes.slice(-20)) : price;
  const sma50 = closes.length >= 50 ? avg(closes.slice(-50)) : price;
  const sma200 = closes.length >= 200 ? avg(closes.slice(-200)) : null;
  const rsi14 = calcWilderRSI(closes, 14);
  const w52h = Number(meta.fiftyTwoWeekHigh || Math.max(...highs.slice(-252)));
  const w52l = Number(meta.fiftyTwoWeekLow || Math.min(...lows.slice(-252)));
  const support = Math.min(...lows.slice(-20));
  const resistance = Math.max(...highs.slice(-20));

  let trend = 'Consolidation';
  if (sma200 && price > sma50 && sma50 > sma200) trend = 'Strong Bullish';
  else if (price > sma20) trend = 'Bullish Uptrend';
  else if (sma200 && price < sma200) trend = 'Bearish Breakdown';

  return {
    current_price: round2(price),
    day_chg_pct: dayChgPct,
    sma20: round2(sma20),
    sma50: round2(sma50),
    sma200: sma200 ? round2(sma200) : null,
    rsi14: round1(rsi14),
    w52_high: round2(w52h),
    w52_low: round2(w52l),
    pct_from_high: w52h > 0 ? round1(((price - w52h) / w52h) * 100) : 0,
    pct_from_low: w52l > 0 ? round1(((price - w52l) / w52l) * 100) : 0,
    support: round2(support),
    resistance: round2(resistance),
    trend,
  };
}

async function fetchFundamentalData(ticker) {
  if (!state.proxyUrl) return null;
  const json = await fetchJsonWithTimeout(`${state.proxyUrl}/api/fundamentals?ticker=${encodeURIComponent(ticker)}`);
  const results = json?.quoteSummary?.result?.[0];
  if (!results) return null;
  const fin = results.financialData || {}, sumDet = results.summaryDetail || {};
  return {
    pe: sumDet.trailingPE?.raw ? round1(sumDet.trailingPE.raw) : null,
    forward_pe: sumDet.forwardPE?.raw ? round1(sumDet.forwardPE.raw) : null,
    market_cap_fmt: sumDet.marketCap?.fmt || 'N/A',
    profit_margins_pct: fin.profitMargins?.raw ? round1(fin.profitMargins.raw * 100) : null,
    roe_pct: fin.returnOnEquity?.raw ? round1(fin.returnOnEquity.raw * 100) : null,
    debt_to_equity: fin.debtToEquity?.raw ? round1(fin.debtToEquity.raw) : null,
    recommendation_key: fin.recommendationKey || 'hold',
    num_analysts: fin.numberOfAnalystOpinions?.raw || 0,
    target_mean: fin.targetMeanPrice?.raw ? round2(fin.targetMeanPrice.raw) : null,
    target_high: fin.targetHighPrice?.raw ? round2(fin.targetHighPrice.raw) : null,
    target_low: fin.targetLowPrice?.raw ? round2(fin.targetLowPrice.raw) : null,
  };
}

async function fetchMutualFundNav(fundName, expectedLtp) {
  const clean = fundName.replace(/\b(Fund|Direct|Growth|Option|Plan)\b/gi, ' ').replace(/-/g, ' ').trim();
  const words = clean.split(/\s+/).filter(w => w.length > 2).slice(0, 3);
  if (!words.length) return null;
  const results = await fetchJsonWithTimeout(`${state.proxyUrl}/api/mf/search?q=${encodeURIComponent(words.join(' '))}`);
  if (!Array.isArray(results) || !results.length) return null;
  const direct = results.filter(x => /direct/i.test(x.schemeName || '') && /growth/i.test(x.schemeName || ''));
  const candidates = (direct.length ? direct : results).slice(0, 2);
  let bestNav = null, bestDiff = Infinity;
  for (const c of candidates) {
    if (!c.schemeCode) continue;
    const data = await fetchJsonWithTimeout(`${state.proxyUrl}/api/mf/${encodeURIComponent(c.schemeCode)}`);
    const latest = data?.data?.[0]?.nav;
    const navVal = parseFloat(latest);
    if (!isNaN(navVal) && navVal > 0) {
      const diff = expectedLtp ? Math.abs(navVal - expectedLtp) : 0;
      if (diff < bestDiff) { bestDiff = diff; bestNav = navVal; }
    }
  }
  return bestNav;
}

// ── MATH (Wilder's RSI-14, aligned with Stonks) ────────────────────────────────
function calcWilderRSI(closes, period = 14) {
  if (closes.length < period + 1) return 50;
  const deltas = [];
  for (let i = 1; i < closes.length; i++) deltas.push(closes[i] - closes[i - 1]);
  let avgGain = avg(deltas.slice(0, period).map(d => Math.max(d, 0)));
  let avgLoss = avg(deltas.slice(0, period).map(d => Math.max(-d, 0)));
  for (let i = period; i < deltas.length; i++) {
    avgGain = (avgGain * (period - 1) + Math.max(deltas[i], 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-deltas[i], 0)) / period;
  }
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

// ── ANALYSIS SCORING ───────────────────────────────────────────────────────────
function calculateAnalysis(holding, tech, fund) {
  const price = holding.live_price || holding.ltp || 0;
  let techScore = 50;
  if (tech) {
    const rsi = tech.rsi14 || 50;
    if (rsi <= 20) techScore += 25; else if (rsi <= 35) techScore += 15; else if (rsi >= 75) techScore -= 20; else if (rsi >= 65) techScore -= 5;
    if (tech.sma200) techScore += price > tech.sma200 ? 15 : -15;
    if (tech.sma50 && price > tech.sma50) techScore += 10;
    if (tech.sma20 && price > tech.sma20) techScore += 5;
    if (tech.support && price > 0 && (price - tech.support) / price < 0.03) techScore += 10;
    techScore = Math.max(10, Math.min(95, techScore));
  }
  let fundScore = 50;
  if (fund) {
    const rec = (fund.recommendation_key || '').toLowerCase();
    if (rec.includes('strong_buy')) fundScore += 25; else if (rec.includes('buy')) fundScore += 15; else if (rec.includes('sell')) fundScore -= 20;
    if ((fund.num_analysts || 0) >= 20) fundScore += 10;
    if (fund.pe && fund.forward_pe && fund.forward_pe < fund.pe) fundScore += 10;
    if (fund.pe && fund.pe < 20) fundScore += 10; else if (fund.pe && fund.pe > 80) fundScore -= 10;
    if (fund.profit_margins_pct && fund.profit_margins_pct > 15) fundScore += 10;
    fundScore = Math.max(10, Math.min(95, fundScore));
  } else if (holding.is_etf) fundScore = 70; else if (holding.is_mf) fundScore = 65;

  const composite = fund && tech ? round1(0.55 * fundScore + 0.45 * techScore) : tech ? round1(techScore) : 60;
  const targetMean = fund?.target_mean;
  const upsidePct = targetMean && price > 0 ? round1(((targetMean - price) / price) * 100) : null;
  const t1 = tech?.resistance && tech.resistance > price ? tech.resistance : round2(price * 1.08);
  const t2 = targetMean && targetMean > price ? targetMean : round2(price * 1.20);
  const sl = tech?.support && tech.support < price ? round2(tech.support * 0.98) : round2(price * 0.94);
  const risk = Math.max(0.01, price - sl), reward = Math.max(0.01, t1 - price), rr = round1(reward / risk);

  let recommendation, actionBadge, reason;
  const ac = holding.asset_class;
  if (ac === 'Arbitrage / Cash') {
    recommendation = 'HOLD / BUFFER'; actionBadge = 'neutral';
    reason = 'Liquid debt surrogate providing capital preservation and dry powder for market dips.';
  } else if (composite >= 75 || (upsidePct !== null && upsidePct >= 25 && composite >= 60)) {
    recommendation = 'STRONG BUY'; actionBadge = 'success';
    reason = `High conviction score (${composite}/100) with risk-reward ${rr}:1${upsidePct !== null ? ` and analyst upside (${upsidePct}%)` : ''}.`;
  } else if (composite >= 60 || (tech?.rsi14 && tech.rsi14 < 30)) {
    recommendation = 'ACCUMULATE'; actionBadge = 'info';
    reason = tech ? `Oversold pullback or solid backing (${composite}/100). Support zone near ${formatINR(sl)}.` : 'Baseline CSV view (connect your Worker proxy for live technical & fundamental scoring).';
  } else if (composite <= 35) {
    recommendation = 'TRIM / REBALANCE'; actionBadge = 'warning';
    reason = 'Weak momentum and stretched valuation. Consider trimming to reallocate.';
  } else {
    recommendation = 'HOLD'; actionBadge = 'secondary';
    reason = 'Consolidating within normal bounds. Maintain position and track trend.';
  }

  const upper = (holding.instrument || '').toUpperCase(), rsiV = tech?.rsi14 || 50;
  let recCategory, recTheme;
  if (ac === 'Arbitrage / Cash') { recCategory = 'Tactical Cash Reserve'; recTheme = 'Capital Preservation and Dry Powder'; }
  else if (upper.includes('GOLD') || upper.includes('SILVER') || ac === 'Commodities') { recCategory = 'Precious Metals Hedge'; recTheme = 'Inflation and Geopolitical Hedge'; }
  else if (tech && (rsiV <= 32 || (tech.pct_from_high && tech.pct_from_high < -15 && composite >= 60))) { recCategory = 'Oversold Deep Value'; recTheme = 'High-Conviction Dip Accumulation'; }
  else if (recommendation === 'STRONG BUY' || (upsidePct && upsidePct >= 20)) { recCategory = 'Growth Compounder'; recTheme = 'High Upside and Strong Fundamentals'; }
  else if (['Large Cap', 'Index ETF', 'Index Fund'].includes(holding.sub_class) || upper.includes('NIFTY')) { recCategory = 'Institutional Core'; recTheme = 'Market Beta and Bluechip Foundation'; }
  else if (holding.is_mf) { recCategory = 'Active Alpha Fund'; recTheme = 'Managed Multi-Cap Alpha'; }
  else { recCategory = 'Strategic Satellite'; recTheme = 'Selective Mid/Small Cap Exposure'; }

  return { tech_score: tech ? round1(techScore) : null, fund_score: fund ? round1(fundScore) : null, composite_score: composite, recommendation, recommendation_category: recCategory, recommendation_theme: recTheme, action_badge: actionBadge, reason, target_1: t1, target_2: t2, stop_loss: sl, risk_reward: rr, upside_pct: upsidePct };
}

// ── PORTFOLIO METRICS ──────────────────────────────────────────────────────────
function computePortfolioMetrics(holdings) {
  const totalInvested = holdings.reduce((a, h) => a + (h.invested || 0), 0);
  const totalCurVal = holdings.reduce((a, h) => a + (h.current_value || 0), 0);
  const totalPnl = totalCurVal - totalInvested;
  const dayPnl = holdings.reduce((a, h) => a + ((h.current_value || 0) * (h.day_chg || 0) / 100), 0);
  const cb = {};
  for (const h of holdings) {
    const ac = h.asset_class || 'Other';
    if (!cb[ac]) cb[ac] = { value: 0, invested: 0, holdings_count: 0 };
    cb[ac].value += h.current_value || 0; cb[ac].invested += h.invested || 0; cb[ac].holdings_count++;
  }
  for (const ac of Object.keys(cb)) {
    const d = cb[ac];
    d.weight_pct = totalCurVal > 0 ? round2((d.value / totalCurVal) * 100) : 0;
    d.pnl = round2(d.value - d.invested); d.pnl_pct = d.invested > 0 ? round2((d.pnl / d.invested) * 100) : 0; d.value = round2(d.value);
  }
  return { total_invested: round2(totalInvested), total_current_value: round2(totalCurVal), total_pnl: round2(totalPnl), total_pnl_pct: round2(totalInvested > 0 ? (totalPnl / totalInvested) * 100 : 0), day_pnl: round2(dayPnl), day_pnl_pct: round2(totalCurVal > 0 ? (dayPnl / totalCurVal) * 100 : 0), class_breakdown: cb, total_holdings: holdings.length };
}

// ── REBALANCE SIMULATION ───────────────────────────────────────────────────────
function runRebalanceSimulation() {
  if (!state.holdings.length) return;
  const plan = generateRebalancePlan(state.holdings, state.rebalanceParams.strategy_key, state.rebalanceParams.rebalance_mode, state.rebalanceParams.fresh_capital, state.rebalanceParams.tolerance_band);
  state.rebalancePlan = plan;
  renderRebalanceOrders();
  renderDriftTable();
  if (state.activeView === 'view-allocation') renderAllocationCharts();
}

function generateRebalancePlan(holdings, strategyKey, mode, freshCapital, toleranceBand) {
  const metrics = computePortfolioMetrics(holdings);
  const totalPool = metrics.total_current_value + freshCapital;
  const strategy = STRATEGIES[strategyKey] || STRATEGIES.core_satellite;
  const targetWeights = { ...strategy.targets };
  for (const ac of Object.keys(metrics.class_breakdown)) { if (!(ac in targetWeights)) targetWeights[ac] = 0; }
  const classDrift = {};
  for (const [ac, data] of Object.entries(metrics.class_breakdown)) {
    const currW = data.weight_pct, targW = targetWeights[ac] || 0;
    const targV = round2(totalPool * targW / 100), driftP = round2(currW - targW), driftV = round2(data.value - targV);
    let status, action;
    if (Math.abs(driftP) <= toleranceBand) { status = 'Within Tolerance'; action = 'HOLD'; }
    else if (driftP > toleranceBand) { status = 'Overweight'; action = mode === 'full_rebalance' ? 'TRIM / HARVEST' : 'HOLD (OVERWEIGHT)'; }
    else { status = 'Underweight'; action = 'BUY / ALLOCATE'; }
    classDrift[ac] = { current_value: data.value, current_weight_pct: currW, target_weight_pct: targW, target_value: targV, drift_pct: driftP, drift_value: driftV, status, action };
  }
  const orders = [], grouped = {};
  for (const h of holdings) { const ac = h.asset_class || 'Other'; if (!grouped[ac]) grouped[ac] = []; grouped[ac].push(h); }
  const arbClass = 'Arbitrage / Cash', arbData = metrics.class_breakdown[arbClass], arbDrift = classDrift[arbClass];
  let arbDeployable = 0, totalBuyAmount = 0, cashFromArb = 0;
  if (arbData && arbDrift && arbDrift.drift_pct > toleranceBand) arbDeployable = Math.abs(arbDrift.drift_value) * 0.8;

  for (const [ac, acHoldings] of Object.entries(grouped)) {
    const drift = classDrift[ac];
    if (!drift) continue;
    const acDeficit = Math.max(0, drift.target_value - drift.current_value);
    if (ac === arbClass) {
      for (const h of acHoldings) orders.push({ action: 'HOLD BUFFER', instrument: h.instrument, asset_class: ac, recommendation_category: h.analysis?.recommendation_category || 'Tactical Cash Reserve', recommendation: h.analysis?.recommendation || 'HOLD', current_value: round2(h.current_value), target_value: round2(h.current_value), price: round2(h.live_price || h.ltp), order_quantity: 0, order_amount: 0, current_quantity: h.quantity, priority: 'LOW', target_1: h.analysis?.target_1, target_2: h.analysis?.target_2, stop_loss: h.analysis?.stop_loss });
      continue;
    }
    if (drift.action === 'BUY / ALLOCATE' && acDeficit > 0) {
      const scored = acHoldings.map(h => ({ ...h, _score: h.analysis?.composite_score || 50 }));
      const totalScore = scored.reduce((a, h) => a + h._score, 0) || 1;
      for (const h of scored) {
        const weight = h._score / totalScore;
        let buyAmount = round2(acDeficit * weight);
        if (freshCapital <= 0 && arbDeployable > 0) { const fa = Math.min(buyAmount, arbDeployable); arbDeployable -= fa; cashFromArb += fa; buyAmount = fa; }
        else if (freshCapital > 0) buyAmount = Math.min(buyAmount, freshCapital);
        const price = h.live_price || h.ltp || 0;
        if (buyAmount < 100 || price <= 0) {
          orders.push({ action: 'HOLD', instrument: h.instrument, asset_class: ac, recommendation_category: h.analysis?.recommendation_category || '', recommendation: h.analysis?.recommendation || 'HOLD', current_value: round2(h.current_value), target_value: round2(h.current_value), price: round2(price), order_quantity: 0, order_amount: 0, current_quantity: h.quantity, priority: 'LOW', target_1: h.analysis?.target_1, target_2: h.analysis?.target_2, stop_loss: h.analysis?.stop_loss });
          continue;
        }
        const units = Math.max(1, Math.floor(buyAmount / price));
        const actualAmount = round2(units * price);
        totalBuyAmount += actualAmount;
        const score = h.analysis?.composite_score || 50, priority = score >= 70 ? 'HIGH' : score >= 55 ? 'MED' : 'LOW';
        orders.push({ action: 'BUY', instrument: h.instrument, asset_class: ac, recommendation_category: h.analysis?.recommendation_category || '', recommendation: h.analysis?.recommendation || 'ACCUMULATE', current_value: round2(h.current_value), target_value: round2(h.current_value + actualAmount), price: round2(price), order_quantity: units, order_amount: actualAmount, current_quantity: h.quantity, priority, target_1: h.analysis?.target_1, target_2: h.analysis?.target_2, stop_loss: h.analysis?.stop_loss });
      }
    } else {
      for (const h of acHoldings) orders.push({ action: 'HOLD', instrument: h.instrument, asset_class: ac, recommendation_category: h.analysis?.recommendation_category || '', recommendation: h.analysis?.recommendation || 'HOLD', current_value: round2(h.current_value), target_value: round2(h.current_value), price: round2(h.live_price || h.ltp), order_quantity: 0, order_amount: 0, current_quantity: h.quantity, priority: 'LOW', target_1: h.analysis?.target_1, target_2: h.analysis?.target_2, stop_loss: h.analysis?.stop_loss });
    }
  }
  const po = { HIGH: 0, MED: 1, LOW: 2 };
  orders.sort((a, b) => {
    if (a.action === 'BUY' && b.action !== 'BUY') return -1;
    if (b.action === 'BUY' && a.action !== 'BUY') return 1;
    if (a.action === 'BUY' && b.action === 'BUY') return (po[a.priority] || 2) - (po[b.priority] || 2);
    return 0;
  });
  const buyOrders = orders.filter(o => o.action === 'BUY');
  return { strategy, class_drift: classDrift, orders, summary: { total_buy_orders: buyOrders.length, total_buy_amount: round2(totalBuyAmount), cash_deployed_from_arbitrage: round2(cashFromArb), net_cash_required: round2(Math.max(0, totalBuyAmount - cashFromArb - freshCapital)) } };
}

// ── RENDER: KPI CARDS ──────────────────────────────────────────────────────────
function renderKPICards() {
  const m = state.metrics;
  if (!m.total_current_value) return;
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  const setClass = (id, cls) => { const el = document.getElementById(id); if (el) el.className = cls; };
  set('kpi-total-val', formatINR(m.total_current_value)); set('kpi-invested-val', formatINR(m.total_invested));
  set('kpi-pnl-val', (m.total_pnl >= 0 ? '+' : '') + formatINR(m.total_pnl));
  setClass('kpi-pnl-val', m.total_pnl >= 0 ? 'kpi-main-number font-serif text-success' : 'kpi-main-number font-serif text-danger');
  set('kpi-pnl-pct', formatPct(m.total_pnl_pct, true) + ' Net');
  setClass('kpi-pnl-pct', m.total_pnl >= 0 ? 'kpi-badge badge-success' : 'kpi-badge badge-danger');
  set('kpi-day-badge', formatPct(m.day_pnl_pct, true) + ' Today');
  set('kpi-day-pnl', (m.day_pnl >= 0 ? '+' : '') + formatINR(m.day_pnl) + ' today');
  setClass('kpi-day-badge', m.day_pnl >= 0 ? 'kpi-badge badge-neutral' : 'kpi-badge badge-danger');
  const arbData = m.class_breakdown?.['Arbitrage / Cash'];
  if (arbData) { set('kpi-cash-val', formatINR(arbData.value)); set('kpi-cash-pct', `${arbData.weight_pct}% Reserve`); }
  const countBadge = document.getElementById('badge-total-holdings');
  if (countBadge) countBadge.textContent = state.holdings.length;
}

// ── RENDER: CATEGORY CARDS ────────────────────────────────────────────────────
function renderCategoryFocusCards() {
  const container = document.getElementById('category-cards-grid');
  if (!container) return;
  const groups = {};
  state.holdings.forEach(h => {
    const cat = h.analysis?.recommendation_category || 'Strategic Satellite';
    if (!groups[cat]) groups[cat] = { name: cat, theme: h.analysis?.recommendation_theme || '', count: 0, totalVal: 0, totalPnl: 0 };
    groups[cat].count++; groups[cat].totalVal += h.current_value || 0; groups[cat].totalPnl += h.pnl || 0;
  });
  container.innerHTML = Object.values(groups).map(cat =>
    `<div class="cat-card ${state.activeRecCategory === cat.name ? 'active' : ''}" data-reccat="${escapeHtml(cat.name)}"><div><div class="cat-card-header"><span class="cat-card-name">${escapeHtml(cat.name)}</span><span class="cat-card-count">${cat.count}</span></div><div class="cat-card-desc">${escapeHtml(cat.theme)}</div></div><div class="cat-card-footer"><span class="cat-card-val">${formatINR(cat.totalVal)}</span><span class="${cat.totalPnl >= 0 ? 'text-success' : 'text-danger'}">${cat.totalPnl >= 0 ? '+' : ''}${formatINR(cat.totalPnl)}</span></div></div>`
  ).join('');
  container.querySelectorAll('.cat-card').forEach(card => card.addEventListener('click', () => {
    const cat = card.dataset.reccat;
    if (state.activeRecCategory === cat) { state.activeRecCategory = 'all'; card.classList.remove('active'); }
    else { container.querySelectorAll('.cat-card').forEach(c => c.classList.remove('active')); card.classList.add('active'); state.activeRecCategory = cat; }
    updateActiveFilterBanner(); renderHoldingsTable();
  }));
}

// ── FILTER / SORT ──────────────────────────────────────────────────────────────
function getFilteredAndSortedHoldings() {
  let list = [...state.holdings];
  if (state.activeCategory !== 'all') list = list.filter(h => h.asset_class === state.activeCategory);
  if (state.activeRecCategory !== 'all') list = list.filter(h => (h.analysis?.recommendation_category || '') === state.activeRecCategory);
  if (state.quickFilter === 'oversold') list = list.filter(h => (h.technical?.rsi14 || 50) <= 32);
  if (state.quickFilter === 'strong_buy') list = list.filter(h => (h.analysis?.recommendation || '').includes('STRONG BUY'));
  if (state.quickFilter === 'gainers') list = list.filter(h => (h.pnl || 0) > 0);
  if (state.quickFilter === 'laggards') list = list.filter(h => (h.pnl || 0) < 0);
  if (state.searchQuery) {
    list = list.filter(h => {
      const q = state.searchQuery;
      return (h.instrument || '').toLowerCase().includes(q) || (h.sub_class || '').toLowerCase().includes(q) || (h.analysis?.recommendation_category || '').toLowerCase().includes(q) || (h.analysis?.recommendation || '').toLowerCase().includes(q);
    });
  }
  list.sort((a, b) => {
    let av, bv; const dir = state.sortDirection === 'asc' ? 1 : -1;
    switch (state.sortColumn) {
      case 'instrument': return dir * (a.instrument || '').localeCompare(b.instrument || '');
      case 'qty': av = a.quantity || 0; bv = b.quantity || 0; break;
      case 'ltp': av = a.live_price || a.ltp || 0; bv = b.live_price || b.ltp || 0; break;
      case 'val': av = a.current_value || 0; bv = b.current_value || 0; break;
      case 'pnl': av = a.pnl || 0; bv = b.pnl || 0; break;
      case 'rsi': av = a.technical?.rsi14 ?? 999; bv = b.technical?.rsi14 ?? 999; break;
      case 'upside': av = a.analysis?.upside_pct ?? -999; bv = b.analysis?.upside_pct ?? -999; break;
      case 'score': av = a.analysis?.composite_score || 0; bv = b.analysis?.composite_score || 0; break;
      default: av = a.current_value || 0; bv = b.current_value || 0;
    }
    return dir * (av > bv ? 1 : av < bv ? -1 : 0);
  });
  return list;
}

function resetAllFilters() {
  state.activeCategory = 'all'; state.activeRecCategory = 'all'; state.quickFilter = 'all'; state.searchQuery = '';
  const si = document.getElementById('holding-search-input'), bc = document.getElementById('btn-clear-search');
  if (si) si.value = ''; if (bc) bc.style.display = 'none';
  document.querySelectorAll('#category-filter-buttons .category-chip').forEach(c => c.classList.toggle('active', c.dataset.category === 'all'));
  document.querySelectorAll('.isolation-chip').forEach(c => c.classList.remove('active'));
  document.querySelectorAll('.cat-card').forEach(c => c.classList.remove('active'));
  updateActiveFilterBanner(); renderHoldingsTable(); showToast('All filters cleared', 'info');
}

function updateSortHeaderIndicators() {
  document.querySelectorAll('th.sortable-th').forEach(th => {
    const col = th.dataset.sort, iconEl = th.querySelector('.sort-icon');
    th.classList.toggle('sorted-active', col === state.sortColumn);
    if (iconEl) iconEl.textContent = col === state.sortColumn ? (state.sortDirection === 'desc' ? '▼' : '▲') : '↕';
  });
}

function updateActiveFilterBanner() {
  const banner = document.getElementById('active-filter-banner'), txt = document.getElementById('active-filter-text');
  if (!banner || !txt) return;
  const filters = [];
  if (state.activeRecCategory !== 'all') filters.push(`Category: "${escapeHtml(state.activeRecCategory)}"`);
  if (state.activeCategory !== 'all') filters.push(`Asset Class: "${escapeHtml(state.activeCategory)}"`);
  if (state.quickFilter !== 'all') {
    const lbl = { oversold: 'RSI ≤ 32 Dips', strong_buy: 'Strong Buys', gainers: 'Gainers', laggards: 'Drawdowns' };
    filters.push(escapeHtml(lbl[state.quickFilter] || state.quickFilter));
  }
  if (state.searchQuery) filters.push(`Search: "${escapeHtml(state.searchQuery)}"`);
  if (filters.length) {
    const list = getFilteredAndSortedHoldings();
    const sv = list.reduce((a, h) => a + (h.current_value || 0), 0);
    txt.innerHTML = `Isolating: <strong>${filters.join(' &bull; ')}</strong> (${list.length} holdings &bull; ${formatINR(sv)})`;
    banner.style.display = 'flex';
  } else banner.style.display = 'none';
}

// ── RENDER: HOLDINGS TABLE ────────────────────────────────────────────────────
function switchView(viewId) {
  state.activeView = viewId;
  document.querySelectorAll('.tab-btn').forEach(btn => { btn.classList.toggle('active', btn.dataset.view === viewId); btn.setAttribute('aria-selected', btn.dataset.view === viewId ? 'true' : 'false'); });
  document.querySelectorAll('.view-content').forEach(v => v.classList.toggle('active', v.id === viewId));
  if (viewId === 'view-allocation') renderAllocationCharts();
}

function renderHoldingsTable() {
  const tbody = document.getElementById('holdings-tbody');
  if (!tbody) return;
  const filtered = getFilteredAndSortedHoldings();
  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="text-center" style="padding:48px;color:var(--ft-muted);"><div style="font-size:1.1rem;font-family:var(--font-serif);margin-bottom:6px;color:var(--ft-ink);">No holdings match your current filter</div><p style="font-size:0.8rem;">Try clearing search or resetting category isolation.</p><button type="button" class="btn btn-secondary btn-sm" id="btn-inline-reset-filters" style="margin-top:12px;">Reset All Filters</button></td></tr>`;
    document.getElementById('btn-inline-reset-filters')?.addEventListener('click', resetAllFilters);
    return;
  }
  if (state.viewMode === 'grouped') {
    const groups = {};
    filtered.forEach(h => { const c = h.analysis?.recommendation_category || 'Strategic Satellite'; if (!groups[c]) groups[c] = []; groups[c].push(h); });
    let html = '';
    for (const [gn, items] of Object.entries(groups)) {
      const gV = items.reduce((a, h) => a + (h.current_value || 0), 0), gP = items.reduce((a, h) => a + (h.pnl || 0), 0);
      html += `<tr class="group-header-row"><td colspan="10"><div class="group-header-content"><span><strong class="group-title-badge font-serif">■ ${escapeHtml(gn)}</strong> <span style="font-size:0.75rem;color:var(--ft-muted);">(${items.length} assets)</span></span><span class="group-subtotal font-mono">Total: <strong style="color:var(--ft-ink);">${formatINR(gV)}</strong> &bull; P&amp;L: <strong class="${gP >= 0 ? 'text-success' : 'text-danger'}">${gP >= 0 ? '+' : ''}${formatINR(gP)}</strong></span></div></td></tr>` + items.map(renderHoldingRow).join('');
    }
    tbody.innerHTML = html;
  } else {
    tbody.innerHTML = filtered.map(renderHoldingRow).join('');
  }
  tbody.querySelectorAll('.btn-deepdive').forEach(btn => btn.addEventListener('click', () => openDeepDiveModal(btn.dataset.symbol)));
}

function renderHoldingRow(h) {
  const tech = h.technical || {}, fund = h.fundamental || {}, an = h.analysis || {}, price = h.live_price || h.ltp;
  const rsi = tech.rsi14;
  let rsiBadge = '<span class="pill-rsi rsi-neutral">CSV</span>';
  if (rsi !== undefined && rsi !== null) {
    if (rsi <= 20) rsiBadge = `<span class="pill-rsi rsi-deep-oversold">RSI ${rsi}</span>`;
    else if (rsi <= 32) rsiBadge = `<span class="pill-rsi rsi-oversold">RSI ${rsi}</span>`;
    else if (rsi >= 70) rsiBadge = `<span class="pill-rsi rsi-overbought">RSI ${rsi}</span>`;
    else rsiBadge = `<span class="pill-rsi rsi-neutral">RSI ${rsi}</span>`;
  }
  const rec = an.recommendation || 'HOLD';
  let recCls = 'badge-hold';
  if (rec.includes('STRONG BUY')) recCls = 'badge-strong-buy'; else if (rec.includes('ACCUMULATE')) recCls = 'badge-accumulate'; else if (rec.includes('TRIM')) recCls = 'badge-trim'; else if (rec.includes('BUFFER')) recCls = 'badge-deploy';
  let upsideHtml = '<span class="text-muted">-</span>';
  if (an.upside_pct !== undefined && an.upside_pct !== null) upsideHtml = `<span class="${an.upside_pct > 0 ? 'text-success' : 'text-danger'} font-mono font-bold">${an.upside_pct > 0 ? '+' : ''}${an.upside_pct}%</span>`;
  const symEsc = escapeHtml(h.instrument);
  return `<tr><td><div class="col-instrument"><span class="instrument-symbol font-serif">${symEsc}</span><span class="instrument-category-tag">${escapeHtml(an.recommendation_category || h.asset_class)}</span><span class="instrument-sub">${escapeHtml(h.asset_class)} &bull; ${escapeHtml(h.sub_class)}</span></div></td><td class="text-right"><div class="price-cell font-mono">${(h.quantity || 0).toLocaleString('en-IN')}</div><span class="price-change text-muted">Cost ${formatINR(h.avg_cost, 2)}</span></td><td class="text-right"><div class="price-cell font-mono font-bold">${formatINR(price, 2)}</div><span class="price-change ${(h.day_chg || 0) >= 0 ? 'text-success' : 'text-danger'} font-mono">${formatPct(h.day_chg, true)}</span></td><td class="text-right"><div class="price-cell font-mono font-bold">${formatINR(h.current_value)}</div><span class="price-change text-muted font-mono">${formatINR(h.invested)} cost</span></td><td class="text-right"><div class="price-cell font-mono ${(h.pnl || 0) >= 0 ? 'text-success' : 'text-danger'} font-bold">${(h.pnl || 0) >= 0 ? '+' : ''}${formatINR(h.pnl)}</div><span class="price-change ${(h.pnl || 0) >= 0 ? 'text-success' : 'text-danger'} font-mono">${formatPct(h.net_chg, true)}</span></td><td class="text-center"><div style="display:flex;flex-direction:column;align-items:center;gap:3px;">${rsiBadge}<span style="font-size:0.68rem;color:var(--ft-muted);">${escapeHtml(tech.trend || 'CSV baseline')}</span></div></td><td class="text-center"><div style="font-size:0.78rem;">${fund.pe ? `<span class="font-mono text-muted">PE ${fund.pe}</span> &bull; ` : ''} ${upsideHtml}</div></td><td class="text-center"><div style="display:flex;flex-direction:column;align-items:center;gap:3px;"><span class="badge-rec ${recCls}">${escapeHtml(rec)}</span><span style="font-size:0.68rem;font-family:var(--font-mono);color:var(--ft-muted);">Score ${an.composite_score || 50}/100</span></div></td><td class="text-center"><div class="target-cluster font-mono"><div class="target-row"><span>T1:</span> <strong class="text-teal">${formatINR(an.target_1, 1)}</strong></div><div class="target-row"><span>T2:</span> <strong class="text-success">${formatINR(an.target_2, 1)}</strong></div><div class="target-row"><span>SL:</span> <strong class="sl-text">${formatINR(an.stop_loss, 1)}</strong></div></div></td><td class="text-center"><button type="button" class="btn btn-secondary btn-sm btn-deepdive" data-symbol="${symEsc}">Inspect</button></td></tr>`;
}

// ── RENDER: REBALANCE ORDERS ──────────────────────────────────────────────────
function renderRebalanceOrders() {
  const plan = state.rebalancePlan;
  if (!plan) return;
  const summaryEl = document.getElementById('orders-summary-container');
  if (summaryEl) summaryEl.innerHTML = `<div class="order-stat-card"><div class="order-stat-label">TOTAL BUY ORDERS</div><div class="order-stat-number text-success font-serif">${plan.summary.total_buy_orders} Orders</div></div><div class="order-stat-card"><div class="order-stat-label">CAPITAL DEPLOYMENT</div><div class="order-stat-number text-teal font-serif">${formatINR(plan.summary.total_buy_amount)}</div></div><div class="order-stat-card"><div class="order-stat-label">ARBITRAGE RESERVE DRAW</div><div class="order-stat-number text-claret font-serif">${formatINR(plan.summary.cash_deployed_from_arbitrage)}</div></div><div class="order-stat-card"><div class="order-stat-label">NET FRESH CASH REQUIRED</div><div class="order-stat-number font-serif">${formatINR(plan.summary.net_cash_required)}</div></div>`;
  const badgeOrders = document.getElementById('badge-action-orders');
  if (badgeOrders) badgeOrders.textContent = `${plan.summary.total_buy_orders} Orders`;
  const tbody = document.getElementById('orders-tbody');
  if (!tbody) return;
  tbody.innerHTML = plan.orders.map(o => {
    let aBadge = 'badge-hold';
    if (o.action === 'BUY') aBadge = 'badge-strong-buy'; else if (o.action === 'SELL') aBadge = 'badge-danger'; else if (o.action === 'DEPLOY CASH') aBadge = 'badge-deploy';
    const pBadge = o.priority === 'HIGH' ? 'priority-high' : o.priority === 'LOW' ? 'priority-low' : 'priority-med';
    return `<tr><td><span class="badge-rec ${aBadge}">${escapeHtml(o.action)}</span></td><td><div class="col-instrument"><span class="instrument-symbol font-serif">${escapeHtml(o.instrument)}</span><span class="instrument-category-tag">${escapeHtml(o.recommendation_category || o.recommendation)}</span></div></td><td><span class="instrument-sub">${escapeHtml(o.asset_class)}</span></td><td class="text-right font-mono">${formatINR(o.current_value)}</td><td class="text-right font-mono">${formatINR(o.target_value)}</td><td class="text-right font-mono">${formatINR(o.price, 2)}</td><td class="text-center font-mono font-bold ${o.order_quantity > 0 ? 'text-teal' : 'text-muted'}">${o.order_quantity > 0 ? o.order_quantity.toLocaleString('en-IN') : '-'}</td><td class="text-right font-mono font-bold ${o.order_amount > 0 ? 'text-success' : 'text-muted'}">${o.order_amount > 0 ? formatINR(o.order_amount) : '-'}</td><td class="text-center"><span class="priority-pill ${pBadge}">${escapeHtml(o.priority)}</span></td><td class="text-center font-mono text-muted" style="font-size:0.72rem;">${o.target_1 ? `T1: ${formatINR(o.target_1, 0)} &bull; T2: ${formatINR(o.target_2, 0)}` : '-'}</td></tr>`;
  }).join('');
}

// ── RENDER: DRIFT TABLE ───────────────────────────────────────────────────────
function renderDriftTable() {
  const plan = state.rebalancePlan;
  if (!plan?.class_drift) return;
  const tbody = document.getElementById('drift-tbody');
  if (!tbody) return;
  tbody.innerHTML = Object.entries(plan.class_drift).map(([ac, d]) => {
    const dColor = d.drift_pct > 0 ? 'text-danger' : d.drift_pct < 0 ? 'text-teal' : 'text-muted';
    return `<tr><td class="font-bold font-serif">${escapeHtml(ac)}</td><td class="text-right font-mono">${formatINR(d.current_value)}</td><td class="text-right font-mono">${d.current_weight_pct}%</td><td class="text-right font-mono text-teal font-bold">${d.target_weight_pct}%</td><td class="text-right font-mono">${formatINR(d.target_value)}</td><td class="text-right font-mono ${dColor} font-bold">${d.drift_pct > 0 ? '+' : ''}${d.drift_pct}%</td><td class="text-right font-mono ${dColor}">${formatINR(d.drift_value)}</td><td class="text-center"><span class="badge ${d.status === 'Within Tolerance' ? 'badge-neutral' : d.status === 'Overweight' ? 'badge-amber' : 'badge-claret'}">${escapeHtml(d.status)}</span></td><td class="text-center"><span class="badge-rec ${d.action.includes('BUY') ? 'badge-strong-buy' : d.action.includes('TRIM') ? 'badge-trim' : 'badge-hold'}">${escapeHtml(d.action)}</span></td></tr>`;
  }).join('');
}

// ── RENDER: CHARTS ────────────────────────────────────────────────────────────
function renderAllocationCharts() {
  const m = state.metrics, plan = state.rebalancePlan;
  if (!m.class_breakdown || !plan || typeof Chart === 'undefined') return;
  const labels = Object.keys(m.class_breakdown);
  const currentVals = labels.map(l => m.class_breakdown[l].value);
  const currentWts = labels.map(l => m.class_breakdown[l].weight_pct);
  const targetWts = labels.map(l => plan.class_drift[l]?.target_weight_pct || 0);
  const isDark = state.theme === 'ft-dark';
  const textColor = isDark ? '#f7ede2' : '#262a33', gridColor = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)';
  const ftColors = ['#990f3d', '#0d7680', '#0f5499', '#a85d00', '#008040'];
  const ctxA = document.getElementById('chart-current-allocation');
  if (ctxA) {
    if (state.charts.allocation) state.charts.allocation.destroy();
    state.charts.allocation = new Chart(ctxA, { type: 'doughnut', data: { labels, datasets: [{ data: currentVals, backgroundColor: ftColors, borderColor: isDark ? '#1a1f2c' : '#fff', borderWidth: 2, hoverOffset: 6 }] }, options: { responsive: true, maintainAspectRatio: false, cutout: '68%', plugins: { legend: { position: 'right', labels: { color: textColor, font: { family: 'Inter', size: 12 }, padding: 14 } }, tooltip: { callbacks: { label: ctx => { const t = ctx.dataset.data.reduce((a, b) => a + b, 0); return ` ${ctx.label}: ${formatINR(ctx.raw)} (${((ctx.raw / t) * 100).toFixed(1)}%)`; } } } } } });
  }
  const ctxD = document.getElementById('chart-drift-bars');
  if (ctxD) {
    if (state.charts.drift) state.charts.drift.destroy();
    state.charts.drift = new Chart(ctxD, { type: 'bar', data: { labels, datasets: [{ label: 'Current Allocation (%)', data: currentWts, backgroundColor: isDark ? 'rgba(230,57,107,0.75)' : '#990f3d', borderRadius: 3 }, { label: 'Target Bounds (%)', data: targetWts, backgroundColor: isDark ? 'rgba(34,184,199,0.75)' : '#0d7680', borderRadius: 3 }] }, options: { responsive: true, maintainAspectRatio: false, scales: { x: { grid: { color: gridColor }, ticks: { color: textColor, font: { family: 'Inter', size: 11 } } }, y: { grid: { color: gridColor }, ticks: { color: textColor, callback: v => v + '%' } } }, plugins: { legend: { labels: { color: textColor, font: { family: 'Inter', size: 12 } } } } } });
  }
}

// ── DEEP DIVE MODAL ───────────────────────────────────────────────────────────
function openDeepDiveModal(symbol) {
  const modal = document.getElementById('deepdive-modal'), body = document.getElementById('modal-content-area');
  const tickerEl = document.getElementById('modal-ticker'), nameEl = document.getElementById('modal-company-name'), badgeEl = document.getElementById('modal-badge-rec');
  if (!modal || !body) return;
  const h = state.holdings.find(x => x.instrument === symbol);
  if (!h) { body.innerHTML = '<div class="text-center" style="padding:40px;color:var(--ft-muted);">Holding not found.</div>'; modal.classList.add('open'); return; }
  modal.classList.add('open');
  const tech = h.technical || {}, fund = h.fundamental || {}, an = h.analysis || {}, curPrice = h.live_price || h.ltp;
  const w52H = tech.w52_high || curPrice, w52L = tech.w52_low || curPrice;
  const rangeSpan = Math.max(1, w52H - w52L), curPosPct = Math.min(100, Math.max(0, ((curPrice - w52L) / rangeSpan) * 100));
  if (tickerEl) tickerEl.textContent = h.instrument;
  if (nameEl) nameEl.textContent = `${h.instrument} (${h.asset_class} \u2022 ${an.recommendation_category || ''})`;
  if (badgeEl) { badgeEl.textContent = an.recommendation || 'HOLD'; badgeEl.className = `badge ${an.action_badge === 'success' ? 'badge-success' : 'badge-claret'}`; }
  const mRow = (lbl, val, cls = '') => `<div class="metric-row"><span class="metric-lbl">${escapeHtml(lbl)}</span><span class="metric-val ${cls}">${escapeHtml(val)}</span></div>`;
  body.innerHTML = `<div class="target-slider-card"><div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px;"><div><span style="font-size:2rem;font-weight:800;font-family:var(--font-serif);">${formatINR(curPrice, 2)}</span><span style="margin-left:8px;" class="${(h.day_chg || 0) >= 0 ? 'text-success' : 'text-danger'} font-mono font-bold">${formatPct(h.day_chg, true)}</span></div><div style="font-size:0.82rem;color:var(--ft-muted);">Holding: <strong style="color:var(--ft-ink);">${h.quantity} units</strong> &bull; Value: <strong style="color:var(--ft-ink);">${formatINR(h.current_value)}</strong></div></div><div style="margin-top:14px;"><div style="display:flex;justify-content:space-between;font-size:0.72rem;color:var(--ft-muted);font-family:var(--font-mono);"><span>52W Low: ${formatINR(w52L, 1)}</span><span>52-Week Range (${curPosPct.toFixed(0)}%)</span><span>52W High: ${formatINR(w52H, 1)}</span></div><div class="analyst-bar"><div class="analyst-marker" style="left:${curPosPct}%;"></div></div></div></div><div class="deepdive-grid"><div class="metric-box"><div class="metric-box-title"><span>Technical Indicators</span></div>${mRow('RSI (14-period)', tech.rsi14 ?? 'N/A', tech.rsi14 <= 32 ? 'text-danger' : '')}${mRow('20 SMA (Short-term)', tech.sma20 ? formatINR(tech.sma20, 1) : 'N/A')}${mRow('50 SMA (Medium-term)', tech.sma50 ? formatINR(tech.sma50, 1) : 'N/A')}${mRow('200 SMA (Long-term)', tech.sma200 ? formatINR(tech.sma200, 1) : 'N/A')}${mRow('20-Day Support', tech.support ? formatINR(tech.support, 1) : 'N/A', 'text-success font-bold')}${mRow('20-Day Resistance', tech.resistance ? formatINR(tech.resistance, 1) : 'N/A', 'text-teal font-bold')}</div><div class="metric-box"><div class="metric-box-title"><span>Fundamentals &amp; Institutional Consensus</span></div>${mRow('Trailing P/E', fund.pe ?? 'N/A')}${mRow('Forward P/E', fund.forward_pe ?? 'N/A')}${mRow('Net Profit Margin', fund.profit_margins_pct != null ? fund.profit_margins_pct + '%' : 'N/A')}${mRow('Debt to Equity', fund.debt_to_equity != null ? fund.debt_to_equity + 'x' : 'N/A')}${mRow('Analyst Consensus', `${(fund.recommendation_key || 'N/A').toUpperCase()} (${fund.num_analysts || 0} analysts)`, 'text-claret font-bold')}${mRow('Analyst Target (Mean)', fund.target_mean ? formatINR(fund.target_mean, 1) : 'N/A', 'text-success font-bold')}</div></div><div class="target-slider-card"><div class="metric-box-title"><span>Quant Trade Plan &amp; Strategic Bounds</span></div><div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-top:10px;"><div class="order-stat-card"><div class="order-stat-label">SWING TARGET 1</div><div class="order-stat-number text-teal font-serif">${formatINR(an.target_1, 1)}</div></div><div class="order-stat-card"><div class="order-stat-label">CONSENSUS TARGET 2</div><div class="order-stat-number text-success font-serif">${formatINR(an.target_2, 1)}</div></div><div class="order-stat-card"><div class="order-stat-label">STOP LOSS</div><div class="order-stat-number text-danger font-serif">${formatINR(an.stop_loss, 1)}</div></div><div class="order-stat-card"><div class="order-stat-label">RISK / REWARD</div><div class="order-stat-number font-serif">${an.risk_reward}:1</div></div></div><p style="font-size:0.82rem;color:var(--ft-muted);margin-top:12px;line-height:1.4;font-style:italic;"><strong>Editorial Rationale:</strong> ${escapeHtml(an.reason || 'Consolidating position.')}</p></div>`;
}

// ── EXPORT (Blob-safe) ────────────────────────────────────────────────────────
function copyOrdersToClipboard() {
  const plan = state.rebalancePlan;
  if (!plan?.orders) return;
  const lines = ['=== QuantRebalance Trade Orders (FT Edition) ===', `Strategy: ${plan.strategy.name}`, `Total Buy: ${formatINR(plan.summary.total_buy_amount)}`, ''];
  plan.orders.filter(o => o.action !== 'HOLD' && o.action !== 'HOLD BUFFER').forEach(o => lines.push(`${o.action} | ${o.instrument} | ${o.recommendation_category} | ${o.order_quantity} units | ${formatINR(o.price, 2)} | ${formatINR(o.order_amount)} | ${o.priority}`));
  navigator.clipboard.writeText(lines.join('\n')).then(() => showToast('Orders copied to clipboard!', 'success')).catch(() => showToast('Could not copy.', 'error'));
}

function csvCell(val) {
  const s = String(val ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportOrdersToCSV() {
  const plan = state.rebalancePlan;
  if (!plan?.orders) return;
  const rows = [['Action', 'Instrument', 'Category', 'Asset Class', 'Current Units', 'Order Units', 'Price', 'Order Amount', 'Priority', 'T1', 'T2', 'Stop Loss']];
  plan.orders.forEach(o => rows.push([o.action, o.instrument, o.recommendation_category || '', o.asset_class, o.current_quantity, o.order_quantity, o.price, o.order_amount, o.priority, o.target_1 || '', o.target_2 || '', o.stop_loss || '']));
  const csv = rows.map(r => r.map(csvCell).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `rebalance_orders_${new Date().toISOString().split('T')[0]}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Orders exported!', 'success');
}
