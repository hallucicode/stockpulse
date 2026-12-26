# StockPulse — Volatile Stock Trading Assistant

[![CI](https://github.com/hallucicode/stockpulse/actions/workflows/ci.yml/badge.svg)](https://github.com/hallucicode/stockpulse/actions/workflows/ci.yml)

A personal app for following US stocks: news, earnings dates, chart readings, your own positions, and a tested label for how risky a stock is. Built with Next.js, Prisma (SQLite), and Yahoo Finance.

## What It Does

1. **Scanner** — Lists stocks with a Low, Medium or High risk label, plus news, upcoming events and chart readings
2. **Portfolio Tracker** — Tracks all owned positions with live P&L calculations
3. **Price Notices** — Tells you when a stock you hold is down 15% or up 25% since you bought it
4. **Easy Removal** — One-click to remove/close any position
5. **Push Notifications** — Optional price notices via ntfy.sh (free, no signup)

**It gives no buy or sell advice.** About 60 buy and sell signals were tested and none passed. See Phase 16.2 in [`DONE.md`](./DONE.md).

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Set up the database
cp .env.example .env
npx prisma db push

# 3. Seed the watchlist with default volatile tickers
npm run db:seed

# 4. Start the dev server
npm run dev
```

Open http://localhost:3000 — that's it. No API keys needed for basic functionality (Yahoo Finance is the default data source and requires no key).

## Architecture

```
stockpulse/
├── prisma/
│   ├── schema.prisma      # Database schema (SQLite)
│   └── seed.ts            # Seeds default watchlist
├── src/
│   ├── app/
│   │   ├── layout.tsx     # Root layout
│   │   ├── page.tsx       # Main app page (client component)
│   │   ├── globals.css    # Tailwind + custom styles
│   │   └── api/
│   │       ├── scanner/route.ts   # GET scanner data
│   │       ├── portfolio/route.ts # GET portfolio
│   │       └── trade/route.ts     # POST buy/sell/remove
│   ├── components/
│   │   ├── scanner-view.tsx   # Stock scanner with filters/sorting
│   │   ├── portfolio-view.tsx # Positions, P&L, price notices
│   │   ├── detail-view.tsx    # Single stock deep-dive
│   │   ├── sparkline.tsx      # Mini chart component
│   │   └── indicators.tsx     # SignalBadge
│   ├── hooks/
│   │   ├── use-store.ts   # Zustand global state
│   │   └── use-data.ts    # Data fetching + trade actions
│   ├── lib/
│   │   ├── db.ts          # Prisma client singleton
│   │   ├── market-data.ts # Yahoo Finance + Polygon.io fetcher
│   │   ├── analysis.ts    # Technical analysis engine
│   │   ├── actions.ts     # Server actions (all DB mutations)
│   │   ├── notifications.ts # Push notifications via ntfy.sh
│   │   └── cron-alerts.ts # Scheduled alert checker script
│   └── types/
│       └── index.ts       # TypeScript type definitions
├── .env.example
├── package.json
├── tailwind.config.js
└── tsconfig.json
```

## Data Sources (in priority order)

| Source | Key Needed? | Rate Limit | Notes |
|--------|-------------|------------|-------|
| Yahoo Finance | No | ~2000/hr | Default. Works out of the box via `yahoo-finance2` npm |
| Polygon.io | Yes (free tier) | 5/min free | Better real-time data. Set `POLYGON_API_KEY` in .env |
| Alpha Vantage | Yes (free tier) | 25/day free | Fallback only. Set `ALPHA_VANTAGE_KEY` in .env |

## Push Notifications (Optional)

Uses [ntfy.sh](https://ntfy.sh) — completely free, no signup required:

1. Pick a topic name (e.g., `stockpulse-yourname-alerts`)
2. Set `NTFY_TOPIC=stockpulse-yourname-alerts` in `.env`
3. Install the ntfy app on your phone and subscribe to that topic
4. Run the alert checker: `npm run cron:alerts`

Each position gets at most one notice for a loss and one for a gain.

For automatic notices during market hours, add to crontab:
```
*/5 9-16 * * 1-5 cd /path/to/stockpulse && npx tsx src/lib/cron-alerts.ts
```

## Risk Label

Based on how much a stock's daily price moved over the last 126 trading days, scaled to a year.

| Label | Yearly price swings | S&P 500 stocks that fell 20% or more within three months, 2010 to 2026 |
|-------|---------------------|------------------------------------------------------------------------|
| Low | Under 20% | 2 to 6 out of 100 |
| Medium | 20% to 35% | 8 to 10 out of 100 |
| High | 35% or more | 11 to 24 out of 100 |

The label warns about sharp falls. It doesn't say whether a stock will go up. Stocks outside the S&P 500 weren't tested.

## Composite Score (backtest only)

The app still calculates a score from -100 to +100 for the backtest and the audit log. It isn't shown on the scanner, because it did no better than chance. It combines:

| Indicator | Buy Signal | Sell Signal | Weight |
|-----------|-----------|-------------|--------|
| RSI (14) | < 25 oversold | > 75 overbought | ±30 |
| Bollinger Bands | At lower band | At upper band | ±25 |
| Mean Reversion | Weekly dip > 12% | Weekly rally > 15% | ±20 |
| Volume Spike | Capitulation (2x avg + down day) | — | +15 |
| SMA Cross | SMA20 > SMA50, price above | SMA20 < SMA50, price below | ±10 |
| MACD | Positive histogram | Negative histogram | ±10 |

## Claude Code Prompts

Here are useful prompts to extend this app with Claude Code:

### Add a new stock to the watchlist
```
Add RIVN (Rivian Automotive, sector: EV) to the watchlist in the seed file and create a server action to add stocks from the UI
```

### Add historical trade performance chart
```
Add a recharts line chart to the portfolio view showing cumulative P&L over time from closed positions in the trade history
```

### Add price target alerts
```
Add a feature where I can set a target buy price for a watchlist stock, and get notified when the price drops to that level
```

### Improve the MACD calculation
```
The MACD in analysis.ts uses a simplified signal line. Implement proper 9-period EMA of the MACD line by computing MACD values for each historical bar
```

### Add a mobile PWA
```
Convert this to a Progressive Web App with offline support and push notifications using the Web Push API instead of ntfy.sh
```

### Deploy to a VPS
```
Create a Dockerfile and docker-compose.yml for deploying this app. Use SQLite in a Docker volume for persistence. Include the cron job for alerts.
```

## Disclaimer

This is a personal tool for educational purposes. Technical analysis signals are not financial advice. Past performance does not predict future results. Always do your own research before trading.
