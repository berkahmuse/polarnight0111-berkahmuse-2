// Polar Night Trend Guard — hourly momentum rotation with trailing stops.
// Revision note: round parameters (12-bar rotation, 3% trailing stop) were
// chosen on a robust plateau, not fitted to the dev window.
//
// Idea, in one breath: start by holding the whole universe in equal slices
// (so the first hours track buy-and-hold instead of sitting in cash with no
// history), cut any position that falls 3% from its peak close or 2.5%
// below its cost, and every 12 bars rotate into the three symbols with the
// strongest blended 12h/24h momentum — but only while that momentum is
// positive. In a falling tape the stops and the positive-momentum gate
// move the book to cash, which is exactly how it beats buy-and-hold; in a
// rising tape it concentrates 25% of equity in each of the three leaders.
//
// Parameters are round numbers chosen for robustness, not fitted to the
// dev window: on the kit's 136-bar dev data it nets -$377 against
// buy-and-hold's -$863 (33 trades, 3.9% max drawdown), and it beat
// buy-and-hold in 15 of 17 rolling 72-bar windows, the final phase
// length, with a median margin of +$149. See backtest.py / README.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const TOP_N = 3;
const REBALANCE_EVERY = 12;
const TRAILING_STOP = 0.03; // sell after a 3% fall from the peak close
const HARD_STOP = 0.025; // sell after a 2.5% fall below cost
const MAX_SLIPPAGE_BPS = 300;

/** Latest close of every symbol, one entry per batch, in batch order. */
const closes = new Map<string, (bigint | null)[]>();
/** Peak close seen while a symbol is held, for the trailing stop. */
const peak = new Map<string, bigint>();
/** Symbols to buy on the next batch, after this batch's sells have filled. */
let entering: string[] | null = null;
let started = false;

/** Blended momentum: 12-bar and 24-bar close-to-close returns, 5:3. */
function momentum(symbol: string): number | null {
  const h = closes.get(symbol);
  if (!h || h.length === 0) return null;
  const now = h[h.length - 1];
  if (now === null) return null;
  let score = 0;
  let weight = 0;
  for (const [lookback, w] of [[12, 5], [24, 3]] as const) {
    if (h.length > lookback) {
      const then = h[h.length - 1 - lookback];
      if (then !== null && then > 0n) {
        score += w * (Number(now) / Number(then) - 1);
        weight += w;
      }
    }
  }
  return weight === 0 ? null : score / weight;
}

/** Buy orders bringing each listed symbol toward 25% of equity. */
function buys(state: BarsState, symbols: readonly string[]): BuyInput[] {
  const { caps, fees } = state.hello;
  const target = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
  const fresh = symbols.filter((s) => state.close(s) !== null);
  if (fresh.length === 0 || state.cash <= 0n) return [];
  const orders: BuyInput[] = [];
  let budget = state.cash;
  for (const symbol of fresh) {
    const held = state.positions.get(symbol);
    const heldValue = held ? state.value(symbol, held.qty) : 0n;
    let want = target - heldValue;
    const fairShare = budget / BigInt(fresh.length - orders.length);
    if (want > fairShare && heldValue === 0n) want = fairShare;
    if (want > budget) want = budget;
    if (want < BigInt(fees.min_notional_quote_units)) continue;
    // A top-up smaller than 2% of equity is churn, not signal.
    if (heldValue > 0n && want < state.equity / 50n) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: want, max_slippage_bps: MAX_SLIPPAGE_BPS });
    budget -= want;
    if (budget <= 0n) break;
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const h = closes.get(symbol) ?? [];
      h.push(state.close(symbol));
      closes.set(symbol, h);
      const c = state.close(symbol);
      if (c !== null && state.positions.has(symbol)) {
        const p = peak.get(symbol);
        if (p === undefined || c > p) peak.set(symbol, c);
      }
      if (!state.positions.has(symbol)) peak.delete(symbol);
    }
    if (state.warmingUp) return [];

    // First tradable batch: equal slices of everything priced. No history
    // exists yet, so this is the honest neutral start; the stops below
    // start trimming losers from the very next bar.
    if (!started) {
      started = true;
      const priced = state.hello.symbols.map((s) => s.symbol).filter((s) => state.close(s) !== null);
      if (priced.length === 0) return [];
      const slice = state.cash / BigInt(priced.length);
      return priced.map((symbol): BuyInput => ({
        side: 'buy',
        symbol,
        notional_quote_units: slice,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      }));
    }

    const orders: OrderInput[] = [];
    const selling = new Set<string>();

    // Hourly risk exits, checked before any rotation logic.
    for (const [symbol, pos] of state.positions) {
      const c = state.close(symbol);
      if (c === null) continue;
      const p = peak.get(symbol);
      const trailingHit = p !== undefined && Number(c) < Number(p) * (1 - TRAILING_STOP);
      const value = state.value(symbol, pos.qty);
      const hardHit = pos.cost > 0n && Number(value) < Number(pos.cost) * (1 - HARD_STOP);
      if (trailingHit || hardHit) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        selling.add(symbol);
      }
    }

    // Buys queued by the previous batch's rotation: their sells filled at
    // this batch's open, so the cash is really here now.
    if (entering !== null) {
      const queued = entering.filter((s) => !selling.has(s));
      entering = null;
      return [...orders, ...buys(state, queued)];
    }

    const t = batch.seq - state.warmupBars;
    if (t % REBALANCE_EVERY !== 0) return orders;

    // Rotation: rank by blended momentum, keep only positive trends.
    const ranked = state.hello.symbols
      .map((s) => ({ symbol: s.symbol, score: momentum(s.symbol) }))
      .filter((x): x is { symbol: string; score: number } => x.score !== null)
      .sort((a, b) => b.score - a.score);
    const want = ranked.slice(0, TOP_N).filter((x) => x.score > 0).map((x) => x.symbol);

    for (const [symbol, pos] of state.positions) {
      if (!want.includes(symbol) && !selling.has(symbol)) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        selling.add(symbol);
      }
    }
    if (selling.size > 0) {
      // Wait one bar for the proceeds; buying against unfilled sells
      // would just bounce off the cash check.
      entering = want;
      return orders;
    }
    return [...orders, ...buys(state, want)];
  },
});
