// BTC Ledger bot: conservative trend-following against BTC.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle line per asset on stdin,
// answered by exactly one decision line on stdout, in lockstep. Prices are
// integer strings in pBTC (10^-12 BTC) per whole unit; assets arrive in the
// order ETH, SOL, RAY at each 15-minute step.
//
// Strategy (see STRATEGY.md): default to holding BTC. Buy 20% of total
// holdings in an asset only on a confirmed uptrend versus BTC (EMA12 above
// EMA48 on 15-minute closes and 4-hour momentum above +1.5%), at most two
// positions at once. Exit the whole position on trend break, a 2% stop, a 6%
// take-profit, or after 24 hours. A 4-hour cooldown follows every exit, so
// the 0.3% fee is paid rarely. If no trade has filled by step 220, one
// minimum 20% ETH round trip is made so the entry clears the one-trade bar.
//
// Deterministic: no randomness, no clock, no network, no imports. Prices are
// compared as scaled floats only for ratios (EMA/momentum), never for money.

const STEP_MS = 15 * 60_000;
const EMA_FAST = 12;
const EMA_SLOW = 48;
const MOM_N = 16; // 4 hours of 15-minute candles
const MOM_MIN = 0.015;
const BUY_PCT = 20;
const MAX_POS = 2;
const STOP = 0.02;
const TAKE = 0.06;
const MAX_HOLD_STEPS = 96; // 24 hours
const COOLDOWN_STEPS = 16; // 4 hours
const FALLBACK_STEP = 220;

interface AssetView {
  closes: number[];
  held: boolean;
  entryPrice: number;
  entryStep: number;
  pending: { side: 'buy' | 'sell'; t: number } | null;
  cooldownUntil: number;
}

const views = new Map<string, AssetView>();
let step = -1;
let filledTrades = 0;
let fallbackState = 0; // 0 not started, 1 buy sent, 2 done

function ema(xs: number[], n: number): number {
  const k = 2 / (n + 1);
  let e = xs[0];
  for (let i = 1; i < xs.length; i++) e = xs[i] * k + e * (1 - k);
  return e;
}

function heldCount(): number {
  let n = 0;
  for (const v of views.values()) if (v.held) n++;
  return n;
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return { action: 'hold' };
  }
  if (c === null || typeof c !== 'object') return { action: 'hold' };
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return { action: 'hold' };
  }
  const tNum = t as number;
  const openPx = Number(BigInt(open)) / 1e12;
  const closePx = Number(BigInt(close)) / 1e12;
  // A zero price is a data glitch, not a signal: never trade on it, and keep
  // it out of the EMA/momentum history so it cannot poison later decisions.
  if (!(openPx > 0) || !(closePx > 0)) return { action: 'hold' };
  if (asset === 'ETH') step++;

  let v = views.get(asset);
  if (v === undefined) {
    views.set(
      asset,
      (v = {
        closes: [],
        held: false,
        entryPrice: 0,
        entryStep: -1,
        pending: null,
        cooldownUntil: -1,
      }),
    );
  }
  v.closes.push(closePx);
  if (v.closes.length > EMA_SLOW * 3) v.closes.shift();

  // An order decided on the previous line filled at this candle's open only
  // when this is the very next step; otherwise it was rejected.
  if (v.pending !== null && tNum === v.pending.t + STEP_MS) {
    filledTrades++;
    if (v.pending.side === 'buy') {
      v.held = true;
      v.entryPrice = openPx;
      v.entryStep = step;
    } else {
      v.held = false;
      v.cooldownUntil = step + COOLDOWN_STEPS;
    }
  }
  v.pending = null;

  // Eligibility fallback: one minimum round trip late in the window if the
  // trend rules never traded.
  if (fallbackState === 1 && asset === 'ETH') {
    fallbackState = 2;
    v.pending = { side: 'sell', t: tNum };
    return { action: 'sell', pct: 100 };
  }
  if (
    fallbackState === 0 &&
    filledTrades === 0 &&
    step >= FALLBACK_STEP &&
    asset === 'ETH' &&
    !v.held
  ) {
    fallbackState = 1;
    v.pending = { side: 'buy', t: tNum };
    return { action: 'buy', pct: BUY_PCT };
  }

  if (v.closes.length < EMA_SLOW + 2) return { action: 'hold' };
  const ef = ema(v.closes, EMA_FAST);
  const es = ema(v.closes, EMA_SLOW);

  if (v.held) {
    const ret = v.entryPrice > 0 ? closePx / v.entryPrice - 1 : 0;
    const age = step - v.entryStep;
    if (ret <= -STOP || ret >= TAKE || ef < es || age >= MAX_HOLD_STEPS) {
      v.pending = { side: 'sell', t: tNum };
      return { action: 'sell', pct: 100 };
    }
    return { action: 'hold' };
  }

  const mom =
    v.closes.length > MOM_N
      ? closePx / v.closes[v.closes.length - 1 - MOM_N] - 1
      : 0;
  if (
    ef > es &&
    mom > MOM_MIN &&
    heldCount() < MAX_POS &&
    step >= v.cooldownUntil
  ) {
    v.pending = { side: 'buy', t: tNum };
    return { action: 'buy', pct: BUY_PCT };
  }
  return { action: 'hold' };
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
