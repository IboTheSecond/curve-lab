// curve-lab: bonding-curve math. Dependency-free ESM.
//
// Units: QUAI and tokens are 18-decimal fixed point BigInts ("wei"). A price is
// quai-wei per WHOLE token (1e18 token-wei), so price 1e10n means 1e-8 QUAI/token.
//
// Rounding rules (all in favour of the pool, never the trader):
//   fee            = ceil(gross * feeBps / 10000)
//   buy  tokens    = floor   (the pool keeps the remainder)
//   buy  cost      = ceil    (exact-out quotes)
//   sell proceeds  = floor
// Integral curves (linear, exp) price every trade as C(s1) - C(s0) for one
// deterministic, monotone cumulative-cost function C, so buy and sell of the
// same interval cost and pay exactly the same; fees make a round trip lose.

export const WAD = 10n ** 18n;
export const BPS = 10000n;
export const CURVES = ['cp', 'linear', 'exp'];

const ceilDiv = (a, b) => (a + b - 1n) / b;
const big = (v) => (typeof v === 'bigint' ? v : BigInt(v));

export function parseUnits(v, dp = 18) {
  if (typeof v === 'bigint') return v * 10n ** BigInt(dp);
  let s = typeof v === 'number' ? v.toFixed(dp) : String(v).trim();
  if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') throw new Error(`bad number: ${v}`);
  let [i, f = ''] = s.split('.');
  f = (f + '0'.repeat(dp)).slice(0, dp);
  return BigInt(i || '0') * 10n ** BigInt(dp) + BigInt(f || '0');
}

export function formatUnits(v, dp = 18, show = dp) {
  const neg = v < 0n;
  if (neg) v = -v;
  const s = v.toString().padStart(dp + 1, '0');
  const i = s.slice(0, s.length - dp);
  let f = s.slice(s.length - dp).slice(0, show).replace(/0+$/, '');
  return (neg ? '-' : '') + i + (f ? '.' + f : '');
}

function checkFee(feeBps) {
  const f = big(feeBps);
  if (f < 0n || f >= BPS) throw new Error('feeBps must be in [0, 10000)');
  return f;
}

// ---------- parameters and state ----------

// opts uses decimal strings so nothing passes through floats:
//  curve, supply, saleBps, vQuai, vTokenMultBps (cp), startPrice, endPrice (linear, exp)
export function makeParams(o = {}) {
  const curve = o.curve ?? 'cp';
  if (!CURVES.includes(curve)) throw new Error(`unknown curve: ${curve}`);
  const supply = parseUnits(o.supply ?? '1000000000');
  const saleBps = big(o.saleBps ?? 8000);
  if (saleBps <= 0n || saleBps > BPS) throw new Error('saleBps must be in (0, 10000]');
  const saleSupply = (supply * saleBps) / BPS;
  if (saleSupply <= 0n) throw new Error('empty sale supply');
  const p = { curve, supply, saleSupply };
  if (curve === 'cp') {
    p.vQuai = parseUnits(o.vQuai ?? '30');
    const mult = big(o.vTokenMultBps ?? 13500);
    if (mult <= BPS) throw new Error('vTokenMultBps must exceed 10000');
    if (p.vQuai <= 0n) throw new Error('vQuai must be positive');
    p.vToken = (saleSupply * mult) / BPS;
  } else {
    p.p0 = parseUnits(o.startPrice ?? '0.00000003');
    const pEnd = parseUnits(o.endPrice ?? '0.0000004');
    if (p.p0 <= 0n) throw new Error('startPrice must be positive');
    if (pEnd < p.p0) throw new Error('endPrice must be >= startPrice');
    if (curve === 'linear') {
      // quai-wei per token per token, scaled by 1e18 to keep precision
      p.slope = ((pEnd - p.p0) * WAD * WAD) / saleSupply;
    } else {
      const ratio = Number((pEnd * 1000000n) / p.p0) / 1e6;
      const ln = Math.round(Math.log(ratio) * 1e12);
      if (ln < 1e8) throw new Error('exp curve needs endPrice > startPrice');
      p.scale = (saleSupply * 10n ** 12n) / BigInt(ln); // token-wei per e-fold
    }
  }
  return p;
}

export function createState(params) {
  const s = { curve: params.curve, params, sold: 0n, rQuai: 0n, rToken: params.saleSupply };
  if (params.curve === 'cp') {
    s.vQuai = params.vQuai;
    s.vToken = params.vToken;
  }
  return s;
}

export const k = (state) => state.vQuai * state.vToken;

// ---------- integral curves: cumulative cost C(s), s in token-wei ----------

const P36 = 10n ** 36n;

// exp(x / 1e18) * 1e36, x >= 0. Range reduction by halving, Taylor, then squaring.
function expFixed(x) {
  let sh = 0n;
  while (x >> sh > WAD) sh++;
  const r = (x * WAD) >> sh; // x/2^sh at 1e36 scale
  let term = P36;
  let sum = P36;
  for (let i = 1n; i < 45n; i++) {
    term = (term * r) / (P36 * i);
    if (term === 0n) break;
    sum += term;
  }
  for (let i = 0n; i < sh; i++) sum = (sum * sum) / P36;
  return sum;
}

export function cumCost(params, s) {
  if (s <= 0n) return 0n;
  if (params.curve === 'linear') {
    return (2n * WAD * WAD * params.p0 * s + params.slope * s * s) / (2n * WAD * WAD * WAD);
  }
  const e = expFixed((s * WAD) / params.scale);
  return (params.p0 * params.scale * (e - P36)) / (P36 * WAD);
}

// ---------- spot price and market cap ----------

export function price(state) {
  const p = state.params;
  if (p.curve === 'cp') return (state.vQuai * WAD) / state.vToken;
  if (p.curve === 'linear') return p.p0 + (p.slope * state.sold) / (WAD * WAD);
  return (p.p0 * expFixed((state.sold * WAD) / p.scale)) / P36;
}

export const marketCap = (state) => (price(state) * state.params.supply) / WAD;

// Fraction of the graduation target raised, as a Number in [0, 1] (1e-6 resolution).
export function graduationProgress(state, targetQuai) {
  const t = big(targetQuai);
  if (t <= 0n) throw new Error('target must be positive');
  if (state.rQuai >= t) return 1;
  return Number((state.rQuai * 1000000n) / t) / 1e6;
}

// ---------- internal curve engine ----------

function netForTokens(state, out) {
  if (state.curve === 'cp') return ceilDiv(k(state), state.vToken - out) - state.vQuai;
  const p = state.params;
  return cumCost(p, state.sold + out) - state.rQuai;
}

// Largest token amount whose net cost is <= net. Capped at the real token reserve.
function tokensForNet(state, net) {
  if (state.curve === 'cp') {
    const t = state.vToken - ceilDiv(k(state), state.vQuai + net);
    return t >= state.rToken ? { tokens: state.rToken, capped: true } : { tokens: t, capped: false };
  }
  const p = state.params;
  const base = state.rQuai;
  const top = state.sold + state.rToken;
  if (cumCost(p, top) - base <= net) return { tokens: state.rToken, capped: true };
  let lo = state.sold;
  let hi = top;
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    if (cumCost(p, mid) - base <= net) lo = mid;
    else hi = mid - 1n;
  }
  return { tokens: lo - state.sold, capped: false };
}

function applyBuy(state, net, tokens) {
  const n = { ...state, sold: state.sold + tokens, rToken: state.rToken - tokens };
  if (state.curve === 'cp') {
    n.vQuai = state.vQuai + net;
    n.vToken = state.vToken - tokens;
    n.rQuai = state.rQuai + net;
  } else {
    n.rQuai = cumCost(state.params, n.sold);
  }
  return n;
}

const impact = (a, b) => (a === 0n ? 0n : ((b - a) * BPS) / a);

// ---------- trades ----------

export function buyExactIn(state, quaiIn, feeBps = 0) {
  const gross = big(quaiIn);
  const bps = checkFee(feeBps);
  if (gross <= 0n) throw new Error('quaiIn must be positive');
  const priceBefore = price(state);
  let net = gross - ceilDiv(gross * bps, BPS);
  let { tokens, capped } = tokensForNet(state, net);
  let used = gross;
  if (capped) {
    // pay only what the last tokens need, refund the rest
    net = netForTokens(state, tokens);
    used = ceilDiv(net * BPS, BPS - bps);
    if (used > gross) used = gross;
  }
  // integral curves: the pool receives the exact cost; rounding dust joins the fee
  const cost = state.curve === 'cp' || capped ? net : netForTokens(state, tokens);
  const next = applyBuy(state, state.curve === 'cp' ? net : cost, tokens);
  const priceAfter = price(next);
  return {
    side: 'buy',
    state: next,
    tokensOut: tokens,
    quaiUsed: used,
    refund: gross - used,
    netIn: state.curve === 'cp' ? net : cost,
    fee: used - (state.curve === 'cp' ? net : cost),
    capped,
    priceBefore,
    priceAfter,
    avgPrice: tokens === 0n ? 0n : (used * WAD) / tokens,
    impactBps: impact(priceBefore, priceAfter),
  };
}

export function sellExactIn(state, tokensIn, feeBps = 0) {
  const t = big(tokensIn);
  const bps = checkFee(feeBps);
  if (t <= 0n) throw new Error('tokensIn must be positive');
  if (t > state.sold) throw new Error('cannot sell more than has been sold on the curve');
  const priceBefore = price(state);
  const n = { ...state, sold: state.sold - t, rToken: state.rToken + t };
  let gross;
  if (state.curve === 'cp') {
    n.vToken = state.vToken + t;
    n.vQuai = ceilDiv(k(state), n.vToken);
    gross = state.vQuai - n.vQuai;
    n.rQuai = state.rQuai - gross;
  } else {
    n.rQuai = cumCost(state.params, n.sold);
    gross = state.rQuai - n.rQuai;
  }
  const fee = ceilDiv(gross * bps, BPS);
  const priceAfter = price(n);
  return {
    side: 'sell',
    state: n,
    tokensIn: t,
    gross,
    fee,
    quaiOut: gross - fee,
    priceBefore,
    priceAfter,
    avgPrice: t === 0n ? 0n : ((gross - fee) * WAD) / t,
    impactBps: impact(priceBefore, priceAfter),
  };
}

// Gross QUAI (fee included) needed to receive at least tokensOut.
export function quoteBuyExactOut(state, tokensOut, feeBps = 0) {
  const out = big(tokensOut);
  const bps = checkFee(feeBps);
  if (out <= 0n) throw new Error('tokensOut must be positive');
  if (out > state.rToken) throw new Error('exceeds tokens left on the curve');
  const net = netForTokens(state, out);
  const gross = ceilDiv(net * BPS, BPS - bps);
  return { tokensOut: out, netCost: net, quaiIn: gross, fee: gross - net };
}

// ---------- series ----------

// trades: [{ side: 'buy' | 'sell', amount }]  amount = QUAI-wei (buy) or token-wei (sell).
// A sell larger than the sold amount is clamped; with nothing sold it is skipped.
export function simulate(state, trades, feeBps = 0) {
  const series = [];
  let s = state;
  trades.forEach((tr, i) => {
    let r;
    if (tr.side === 'buy') {
      r = buyExactIn(s, tr.amount, feeBps);
    } else {
      const amt = big(tr.amount) > s.sold ? s.sold : big(tr.amount);
      if (amt <= 0n) {
        series.push({ i, side: 'sell', skipped: true, price: price(s), marketCap: marketCap(s), rQuai: s.rQuai, sold: s.sold });
        return;
      }
      r = sellExactIn(s, amt, feeBps);
    }
    s = r.state;
    series.push({
      i,
      side: r.side,
      amountIn: r.side === 'buy' ? r.quaiUsed : r.tokensIn,
      amountOut: r.side === 'buy' ? r.tokensOut : r.quaiOut,
      fee: r.fee,
      price: price(s),
      marketCap: marketCap(s),
      rQuai: s.rQuai,
      sold: s.sold,
    });
  });
  return { series, state: s };
}

// ---------- float fast path (human units: QUAI and whole tokens) ----------
// For charts and sliders only. Never use for settlement-style amounts.

export function floatParams(p) {
  const n = (x) => Number(x) / 1e18;
  const f = { curve: p.curve, supply: n(p.supply), sale: n(p.saleSupply) };
  if (p.curve === 'cp') Object.assign(f, { vQuai: n(p.vQuai), vToken: n(p.vToken) });
  else f.p0 = n(p.p0);
  if (p.curve === 'linear') f.slope = Number(p.slope) / 1e36;
  if (p.curve === 'exp') f.scale = n(p.scale);
  return f;
}

export function priceAtF(f, s) {
  if (f.curve === 'cp') return (f.vQuai * f.vToken) / (f.vToken - s) ** 2;
  if (f.curve === 'linear') return f.p0 + f.slope * s;
  return f.p0 * Math.exp(s / f.scale);
}

// Net QUAI needed to have sold s tokens.
export function costAtF(f, s) {
  if (f.curve === 'cp') return (f.vQuai * f.vToken) / (f.vToken - s) - f.vQuai;
  if (f.curve === 'linear') return f.p0 * s + (f.slope * s * s) / 2;
  return f.p0 * f.scale * (Math.exp(s / f.scale) - 1);
}

// Tokens sold after q net QUAI (inverse of costAtF), capped at the sale supply.
export function soldAtF(f, q) {
  let s;
  if (f.curve === 'cp') s = f.vToken - (f.vQuai * f.vToken) / (f.vQuai + q);
  else if (f.curve === 'linear') s = f.slope === 0 ? q / f.p0 : (Math.sqrt(f.p0 * f.p0 + 2 * f.slope * q) - f.p0) / f.slope;
  else s = f.scale * Math.log(1 + q / (f.p0 * f.scale));
  return Math.min(s, f.sale);
}
