# StockPulse User Guide

## How the indicators fit together

Each indicator answers a different question:

| Indicator    | Question it answers                              |
|--------------|--------------------------------------------------|
| **RSI**      | Is the stock at a short-term extreme?            |
| **Bollinger**| Is the price unusually far from its average?     |
| **SMA cross**| What's the overall trend direction?              |
| **MACD**     | Is momentum accelerating or fading?              |

These readings describe the chart. In our tests they didn't predict where the price goes next, so the app shows them without colour and without a verdict.

## The risk label

Every stock gets one of three labels. They come from how much the price moved from day to day over the last six months.

| Label | Out of 100 S&P 500 stocks with this label, how many fell 20% or more within three months |
|-------|------------------------------------------------------------------------------------------|
| **Low risk** | 2 to 6 |
| **Medium risk** | 8 to 10 |
| **High risk** | 11 to 24 |

Each row is a range because it depends on the years. We tested 2010-2015, 2016-2021 and 2022-2026 separately. In 2016-2021 the gap between Medium and High was small.

**What it's for:** deciding how much money to put in one stock, and which of your stocks to watch more closely.

**What it can't do:** tell you whether a stock will go up. High risk stocks didn't earn less on average, they just fell sharply more often. Stocks outside the S&P 500 weren't tested.

**No risk label** means there isn't enough price history yet.

## Stop and Size on the card

```
Stop   $95.00 (5.0% below the price)
Size   20 shares ($2,000), 4.0% portfolio
```

| Term | What it means |
|------|---------------|
| **Stop** | A price at which you would accept the loss and get out. At most 8% below today's price. |
| **Size** | How many shares you could hold so that falling to the stop costs about 1% of your portfolio. |

**How the app picks the stop:** it calculates three candidates (normal daily movement, just below the recent low, and 8% below the price) and uses the closest one.

These numbers help you limit a loss. They aren't a suggestion to trade, and we haven't shown that using stops earns more than holding.

## "📅 EARNINGS IN Nd" badge

When a card shows this amber badge, the company reports earnings in N days. **What this means for you:** earnings days routinely move stocks ±5–15% in a single session — far more than your normal stop-loss can absorb, and the direction is essentially unknowable in advance.

Treat the badge as a deliberate speed bump. The disciplined options are:

1. **Skip the trade.** Default for most retail traders — the technicals will still be there next week with one less unknown.
2. **Half-size it** if you have a real thesis (e.g., the company has beaten estimates several quarters in a row).
3. **Wait for the report**, then trade the aftermath. Often the best entry comes *after* the dust settles.

The badge isn't telling you never to buy. It's telling you that a big move, in either direction, is more likely than usual.
