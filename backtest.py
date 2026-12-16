#!/usr/bin/env python3
"""Local backtest of Polar Night Trend Guard on the kit's dev bars.

Mirrors main.ts: equal-weight start, hourly trailing stop 3% / hard stop
2.5%, rotation every 12 bars into the top-3 positive blended 12h/24h
momentum names at 25% of equity each. Orders decided on a bar fill at
the next bar's open; buys after sells wait one extra bar for proceeds.
Costs: 10 bps fee + 5 bps slippage per side, as in competition.yaml.

Usage: python3 backtest.py <kit-dir>
"""
import gzip
import json
import pathlib
import statistics
import sys

SYMBOLS = ["FARTCOIN", "JITOSOL", "POPCAT", "RAY", "SOL", "WETH", "WIF"]
COST = 0.0015
TOP_N, REBALANCE, TRAILING, HARD = 3, 12, 0.03, 0.025


def load(kit):
    opens, closes = {}, {}
    for s in SYMBOLS:
        rows = [json.loads(l) for l in gzip.open(kit / f"dataset/bars/{s}.ndjson.gz", "rt")]
        opens[s] = [float(r["o"]) for r in rows]
        closes[s] = [float(r["c"]) for r in rows]
    return opens, closes


def simulate(opens, closes, start, length):
    end = start + length
    cash, pos, pending, trades = 10000.0, {}, [], 0
    peak_eq, max_dd = 10000.0, 0.0
    hist = {s: [] for s in SYMBOLS}

    def equity(seq):
        return cash + sum(q * closes[s][seq] for s, (q, e, p) in pos.items())

    for seq in range(start, end):
        for _, side, s, amt in [p for p in pending if p[0] == seq]:
            if side == "buy" and cash >= amt * 0.99 and amt > 1:
                spend = min(amt, cash)
                qty = spend * (1 - COST) / opens[s][seq]
                if s in pos:
                    q, e, p = pos[s]
                    pos[s] = [q + qty, (q * e + qty * opens[s][seq]) / (q + qty), max(p, opens[s][seq])]
                else:
                    pos[s] = [qty, opens[s][seq], opens[s][seq]]
                cash -= spend
                trades += 1
            elif side == "sell" and s in pos:
                q, e, p = pos.pop(s)
                cash += q * opens[s][seq] * (1 - COST)
                trades += 1
        pending = [p for p in pending if p[0] != seq]
        for s in SYMBOLS:
            hist[s].append(closes[s][seq])
        eq = equity(seq)
        peak_eq = max(peak_eq, eq)
        max_dd = max(max_dd, 1 - eq / peak_eq)
        t = seq - start
        if seq == end - 1:
            break
        orders, selling = [], set()
        for s in list(pos):
            pos[s][2] = max(pos[s][2], closes[s][seq])
            if closes[s][seq] < pos[s][2] * (1 - TRAILING) or closes[s][seq] < pos[s][1] * (1 - HARD):
                orders.append(("sell", s, 0))
                selling.add(s)
        if t == 0:
            orders += [("buy", s, cash / len(SYMBOLS)) for s in SYMBOLS]
        elif t % REBALANCE == 0:
            scores = {}
            for s in SYMBOLS:
                h, sc, w = hist[s], 0.0, 0
                for lookback, weight in ((12, 5), (24, 3)):
                    if len(h) > lookback:
                        sc += weight * (h[-1] / h[-1 - lookback] - 1)
                        w += weight
                scores[s] = sc / w if w else None
            ranked = sorted((s for s in SYMBOLS if scores[s] is not None), key=lambda s: -scores[s])
            want = [s for s in ranked[:TOP_N] if scores[s] > 0]
            for s in list(pos):
                if s not in want and s not in selling:
                    orders.append(("sell", s, 0))
                    selling.add(s)
            newcomers = [s for s in want if s not in pos]
            proj_cash = cash + sum(pos[s][0] * closes[s][seq] for s in selling)
            for s in newcomers:
                amt = min(0.25 * eq, proj_cash / max(1, len(newcomers)))
                if amt > 50:
                    orders.append(("buy", s, amt))
            if not newcomers and want and cash > 0.05 * eq:
                for s in want:
                    if s in pos and pos[s][0] * closes[s][seq] < 0.22 * eq:
                        orders.append(("buy", s, min(0.25 * eq - pos[s][0] * closes[s][seq], cash / len(want))))
        has_sell = any(o[0] == "sell" for o in orders)
        for side, s, amt in orders:
            exec_seq = seq + 1 + (1 if side == "buy" and has_sell and t > 0 else 0)
            if exec_seq < end:
                pending.append((exec_seq, side, s, amt))
    bh = 10000 * sum(closes[s][end - 1] / opens[s][start] for s in SYMBOLS) / len(SYMBOLS)
    return equity(end - 1) - 10000, bh - 10000, trades, max_dd


def main():
    kit = pathlib.Path(sys.argv[1])
    opens, closes = load(kit)
    n = len(closes[SYMBOLS[0]])
    pnl, bh, trades, dd = simulate(opens, closes, 0, n)
    print(f"dev {n} bars: bot PnL ${pnl:.2f} | buy-and-hold ${bh:.2f} | margin ${pnl - bh:.2f} "
          f"| trades {trades} | max drawdown {dd * 100:.1f}%")
    wins = [simulate(opens, closes, st, 72) for st in range(0, n - 72 + 1, 4)]
    margins = [w[0] - w[1] for w in wins]
    print(f"rolling 72h windows: beat buy-and-hold {sum(m > 0 for m in margins)}/{len(margins)}, "
          f"median margin ${statistics.median(margins):.2f}, median PnL ${statistics.median([w[0] for w in wins]):.2f}")


if __name__ == "__main__":
    main()
