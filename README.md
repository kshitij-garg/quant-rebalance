# QuantRebalance — Institutional Portfolio Intelligence Engine

[![Live Application](https://img.shields.io/badge/Live%20App-kshitij--garg.github.io%2Fquant--rebalance-00E5FF?style=for-the-badge&logo=google-chrome)](https://kshitij-garg.github.io/quant-rebalance/)
[![Architecture](https://img.shields.io/badge/Architecture-100%25%20Client--Side%20%7C%20Zero--Backend-brightgreen?style=for-the-badge)](#technical-architecture--privacy-guarantees)
[![Domain](https://img.shields.io/badge/Domain-FinTech%20%7C%20Quantitative%20Finance-blue?style=for-the-badge)](#product-overview--problem-statement)
[![License](https://img.shields.io/badge/License-MIT-orange?style=for-the-badge)](LICENSE)

An institutional-grade, zero-backend, browser-native **portfolio intelligence and multi-strategy rebalancing engine** built for Indian retail and HNI investors (Equities, Index/Sectoral ETFs, Mutual Funds, and Liquid Reserves).

👉 **Try the Live Web App:** [https://kshitij-garg.github.io/quant-rebalance/](https://kshitij-garg.github.io/quant-rebalance/)

---

## 🎯 Product Overview & Problem Statement

### The Problem
Retail and HNI equity portfolios suffer from severe structural underperformance caused by:
1. **Unmanaged Asset Drift:** Winners grow disproportionately large, exposing investors to unmitigated concentration risk without systematic rebalancing.
2. **Emotional & Indisciplined Execution:** Buying highs and panic-selling dips during market corrections due to absence of objective quantitative signals.
3. **Severe Privacy Risk with FinTech SaaS:** Existing portfolio aggregators demand OAuth broker access or store complete user transaction histories on third-party cloud servers.
4. **Tax Drag:** Traditional rebalancing forces selling long-term winners, triggering premature 12.5% LTCG and 20% STCG capital gains taxes.

### The Solution: QuantRebalance
A privacy-first, institutional quantitative engine running **entirely in the client's browser**:
- **Zero Cloud Storage:** Local client-side parsing of Zerodha daily holdings CSV exports with zero server transmission.
- **Quantitative Scoring (0–100):** Multi-factor composite ranking blending technical momentum (RSI, 50/200 SMA alignment) with fundamental valuation metrics (P/E, forward analyst consensus, margin growth).
- **Tax-Aware Cash Deployment:** Smart dry-powder allocation corrects portfolio drift by buying underweight undervalued assets without triggering taxable capital gains sales.
- **Financial Times Editorial UX:** High-density, professional typography and dual-palette interface designed for serious capital allocators.

---

## 🏗️ Technical Architecture & Privacy Guarantees

```mermaid
flowchart TD
    subgraph Client ["Client Browser (100% Local Execution)"]
        CSV["Zerodha Holdings CSV"] --> Parser["Client CSV Parser & Normalizer"]
        Parser --> Memory["In-Memory Portfolio State"]
        
        subgraph QuantEngine ["Quantitative Scoring & Rebalancing Engine"]
            Memory --> Scoring["Composite Multi-Factor Scorer (0-100)"]
            Memory --> Drift["Asset Drift Calculator"]
            Drift --> Strategy["Strategy Optimizer: Core-Satellite | Risk Parity | Growth"]
            Strategy --> OrderGen["Actionable Order Batch Generator"]
        end
        
        subgraph UI ["FT-Style Presentation Layer"]
            Scoring --> Table["Holdings Matrix & Deep-Dive Modals"]
            OrderGen --> Orders["Rebalance Order Sheet & CSV Export"]
            Drift --> Charts["Asset Allocation & Drift Visualizations"]
        end
    end

    subgraph DataSources ["External Market APIs (CORS Proxied)"]
        YF_Chart["Yahoo Finance Chart API (Technical Data)"]
        YF_Quote["Yahoo Finance Quote API (Fundamentals & Targets)"]
    end

    Parser -.->|"Live Ticker Queries"| DataSources
    DataSources -.->|"5-Min Cached JSON"| Scoring

    style Client fill:#161b22,stroke:#30363d,color:#fff
    style QuantEngine fill:#0d1117,stroke:#58a6ff,color:#fff
    style UI fill:#0d1117,stroke:#3fb950,color:#fff
```

### Privacy Guarantee
> [!IMPORTANT]
> **Zero Telemetry / Zero Cloud Storage:** Your holdings, investment amounts, quantities, and P&L **never leave your device**. All computations occur in local browser memory via JavaScript Web Workers and DOM pipelines.

---

## 📊 Quantitative Scoring Model

Every equity and ETF is ranked on a **Composite Factor Score ($0 - 100$)**:

$$\text{Score} = w_{\text{tech}} \cdot S_{\text{tech}} + w_{\text{fund}} \cdot S_{\text{fund}} + w_{\text{drift}} \cdot S_{\text{drift}}$$

| Factor Category | Signals Evaluated | Weight | Rationale |
| :--- | :--- | :---: | :--- |
| **Technical Momentum** | 14-day RSI, 50-day SMA, 200-day SMA, 52-week High/Low proximity | **40%** | Identifies oversold quality dips and avoids momentum traps |
| **Fundamental Valuation**| Trailing P/E, Forward P/E, Operating Margin, Consensus Target | **35%** | Anchors recommendations to intrinsic value and institutional expectations |
| **Asset Allocation Drift**| Target Weight vs. Current Portfolio Weight | **25%** | Penalizes over-allocated assets; prioritizes underweight core assets |

---

## 💼 Institutional Rebalancing Strategies

| Strategy | Allocation Profile | Best Suited For |
| :--- | :--- | :--- |
| **Core-Satellite (Recommended)** | 40% Core (Largecap/Index ETFs)<br>25% Satellite (Mid/Small Alpha)<br>10% Commodities (Gold/Silver)<br>25% Liquid Buffer (Dry Powder) | Balanced wealth compounding with tactical capital reserve for market corrections |
| **Aggressive Growth** | 55% Equities/ETFs<br>25% Active High-Growth MFs<br>10% Gold ETF<br>10% Liquid Cash | High-risk-tolerance capital accumulation; maximum equity exposure |
| **Conservative Wealth Preservation** | 45% Bluechip Equities<br>15% Precious Metals Hedge<br>40% Liquid Arbitrage Buffer | Capital preservation, drawdown mitigation, and regular income |
| **All-Weather Risk Parity** | 25% Equities / 25% Bonds / 25% Gold / 25% Cash | Low-volatility regime-independent compounding |

---

## 📑 Product Decision Log & Engineering Trade-offs

| Strategic Decision | Options Considered | Chosen Direction | PM / Technical Rationale |
| :--- | :--- | :--- | :--- |
| **Architecture** | SaaS Backend (Node/Postgres) vs. Static SPA | **Client-Side SPA (GitHub Pages)** | Zero hosting cost, infinite scalability, and 100% unassailable privacy for financial data. |
| **Data Fetching** | Paid Market API (Bloomberg/AlphaVantage) vs. Proxy | **Yahoo Finance Engine with 5-min Client Cache** | Zero user subscription friction while maintaining real-time quotes and fundamentals. |
| **Tax-Efficiency Mode**| Full Portfolio Liquidation vs. Smart Cash Deployment | **Smart Dry-Powder Inflow** | Allows investors to fix allocation drift without triggering 12.5% LTCG tax liability. |
| **Design Language** | Generic Material Design vs. Financial Times Editorial | **FT Editorial Aesthetic** | Distinctive institutional authority, serif typography, high information density. |

---

## 🗺️ Product Roadmap

- [x] **Phase 1: Core Engine** (Client-side CSV parser, Yahoo Finance integration, 4 strategies, rebalance order sheet).
- [x] **Phase 2: Python Backend Engine** (Modular algorithmic core with backtesting framework in [`stonks`](https://github.com/kshitij-garg/stonks)).
- [ ] **Phase 3: Automated Order Execution** (Direct Zerodha Kite Connect API integration for 1-click basket execution).
- [ ] **Phase 4: Multi-Broker Import** (Support for Groww, Upstox, Angel One, and ICICI Direct CSV exports).
- [ ] **Phase 5: Automated Tax-Loss Harvesting Module** (Identification of short-term capital loss offset opportunities prior to fiscal year-end).

---

## 🚀 Quick Start

1. Open the [Live Web Application](https://kshitij-garg.github.io/quant-rebalance/).
2. Click **Upload Daily CSV** and select your Zerodha holdings export (or click **Load Sample Portfolio** to test).
3. Select your desired strategy (**Core-Satellite**, **Aggressive**, or **Wealth Preservation**).
4. Review the actionable buy/sell orders and click **Copy Orders** or **Export CSV**.

---

## 👨‍💻 Author & Connect

Developed by **[Kshitij Garg](https://github.com/kshitij-garg)**  
💼 **LinkedIn:** [linkedin.com/in/garg-kshitij](https://in.linkedin.com/in/garg-kshitij)
