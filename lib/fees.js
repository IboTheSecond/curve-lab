// curve-lab: fee split model and graduation maths. Dependency-free ESM.
import { BPS, WAD, price } from './curves.js';

const big = (v) => (typeof v === 'bigint' ? v : BigInt(v));

// A fee split says how a collected trade fee is divided, in bps of the fee.
// platform + creator + treasury must be <= 10000; whatever is left over is
// reported as `remainder` (a model may leave it in the pool or burn it).
export function validateSplit(split) {
  const out = {};
  for (const key of ['platformBps', 'creatorBps', 'treasuryBps']) {
    const v = big(split[key] ?? 0);
    if (v < 0n) throw new Error(`${key} must not be negative`);
    out[key] = v;
  }
  if (out.platformBps + out.creatorBps + out.treasuryBps > BPS) {
    throw new Error('fee split sums to more than 10000 bps');
  }
  return out;
}

// Each share rounds down; the rounding dust goes to `remainder`, so
// platform + creator + treasury + remainder === fee always holds.
export function splitFee(fee, split) {
  const f = big(fee);
  if (f < 0n) throw new Error('fee must not be negative');
  const s = validateSplit(split);
  const platform = (f * s.platformBps) / BPS;
  const creator = (f * s.creatorBps) / BPS;
  const treasury = (f * s.treasuryBps) / BPS;
  return { platform, creator, treasury, remainder: f - platform - creator - treasury };
}

// Graduation: once the real QUAI reserve reaches the target, the reserve (less an
// optional graduation fee) seeds a liquidity pool at the curve's final spot price.
// Tokens not sold on the curve (the LP reserve plus any unsold sale tokens) are the
// pool of tokens available for seeding; whatever the seed does not use is leftover.
export function graduate(state, { targetQuai, graduationFeeBps = 0 } = {}) {
  const target = big(targetQuai ?? 0);
  if (target <= 0n) throw new Error('targetQuai must be positive');
  const gfBps = big(graduationFeeBps);
  if (gfBps < 0n || gfBps >= BPS) throw new Error('graduationFeeBps must be in [0, 10000)');
  const supply = state.params.supply;
  const reached = state.rQuai >= target;
  if (!reached) {
    return { graduated: false, shortfall: target - state.rQuai, lpQuai: 0n, graduationFee: 0n, lpTokens: 0n, leftoverTokens: 0n, seedPrice: 0n, holdersBps: 0n, lpBps: 0n, leftoverBps: 0n };
  }
  const graduationFee = (state.rQuai * gfBps) / BPS;
  const lpQuai = state.rQuai - graduationFee;
  const spot = price(state);
  const available = supply - state.sold;
  const wanted = (lpQuai * WAD) / spot;
  const lpTokens = wanted < available ? wanted : available;
  const leftoverTokens = available - lpTokens;
  return {
    graduated: true,
    shortfall: 0n,
    lpQuai,
    graduationFee,
    lpTokens,
    leftoverTokens,
    seedPrice: lpTokens === 0n ? 0n : (lpQuai * WAD) / lpTokens,
    holdersBps: (state.sold * BPS) / supply,
    lpBps: (lpTokens * BPS) / supply,
    leftoverBps: (leftoverTokens * BPS) / supply,
  };
}
