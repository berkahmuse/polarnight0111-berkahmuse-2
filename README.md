# Polar Night Trend Guard

[![make.fun](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242.svg)](https://make.fun/c/u-gentle-badger-68-polar-night-sol-c2a96242)
[![rank](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/berkahmuse/polarnight0111-berkahmuse-2/rank.svg)](https://make.fun/c/u-gentle-badger-68-polar-night-sol-c2a96242)
[![reward](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/berkahmuse/polarnight0111-berkahmuse-2/reward.svg)](https://make.fun/c/u-gentle-badger-68-polar-night-sol-c2a96242)

Entry for [Polar Night SOL Hourly Sprint on make.fun](https://make.fun/c/u-gentle-badger-68-polar-night-sol-c2a96242):
an hourly trading bot on the house Solana bars template, ranked by paper
Net PnL, qualifying only above buy-and-hold.

## Strategy

- **Neutral start:** equal slices of all seven symbols on the first
  tradable bar, so the opening hours track the universe instead of
  sitting in cash with no history.
- **Hourly risk exits:** sell a position that falls 3% from its peak
  close (trailing stop) or 2.5% below its cost (hard stop).
- **Momentum rotation:** every 12 bars, rank symbols by blended 12h/24h
  close-to-close momentum (5:3) and hold the top three — only while
  their momentum is positive — at 25% of equity each. Sells fill first;
  buys go out on the next bar against real cash.
- In a falling tape the stops and the positive-momentum gate move the
  book to cash; in a rising tape it concentrates in the three leaders.
  Parameters are round numbers, not fitted to the dev window.

## Local backtest (kit dev data, 136 hourly bars)

```
$ python3 backtest.py <kit-dir>
dev 136 bars: bot PnL $-376.55 | buy-and-hold $-863.22 | margin $486.67 | trades 33 | max drawdown 3.9%
rolling 72h windows: beat buy-and-hold 15/17, median margin $149.15, median PnL $-137.51
```

The dev window is a downtrend, so both lose; the bot loses less than
half as much. Costs modelled at 10 bps fee + 5 bps slippage per side,
orders filling at the next bar's open.

Official `grade-local` (process driver, two executions reproduced byte
for byte): net PnL **-453.23 USDC**, 33 trades over 7 symbols, max
drawdown 4.53%, 0 rejected orders, guardrails met. The kit's
buy-and-hold baseline grades at **-869.34 USDC** on the same window —
a margin of **+416.11 USDC** over buy-and-hold.

## Layout

- `main.ts` — the bot (Node 22+, no dependencies).
- `vendor/makefun-bars.ts` — the kit SDK, vendored byte-identical.
- `backtest.py` — the local simulator behind the numbers above.
