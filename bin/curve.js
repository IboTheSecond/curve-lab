#!/usr/bin/env node
// curve-lab CLI. Examples:
//   node bin/curve.js quote --curve cp --quai 100
//   node bin/curve.js sell  --curve linear --quai 50 --tokens 1000000
//   node bin/curve.js graduate --curve exp --quai 120 --target 85
import {
  makeParams, createState, buyExactIn, sellExactIn, price, marketCap, graduationProgress,
  parseUnits, formatUnits,
} from '../lib/curves.js';
import { graduate } from '../lib/fees.js';

const HELP = `curve-lab 0.1.0

usage: curve <quote|sell|graduate> [options]

  quote      buy with --quai <amount>, print tokens out, fee, price impact
  sell       buy --quai <amount> first, then sell --tokens <amount> back
  graduate   buy --quai <amount>, then report graduation at --target

options (decimal strings, QUAI and whole tokens):
  --curve cp|linear|exp   default cp
  --supply 1000000000     total supply
  --sale-bps 8000         share of supply sold on the curve
  --fee-bps 100           trade fee
  --vquai 30              (cp) virtual QUAI reserve
  --vtoken-mult-bps 13500 (cp) virtual token reserve / sale supply
  --start-price 0.00000003  (linear, exp) price at zero sold, QUAI per token
  --end-price 0.0000004     (linear, exp) price when the sale supply is gone
  --target 85             graduation target in QUAI
  --json                  machine-readable output`;

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const o = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) throw new Error(`unexpected argument: ${a}`);
    const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (key === 'json') o.json = true;
    else {
      if (rest[i + 1] === undefined) throw new Error(`missing value for ${a}`);
      o[key] = rest[++i];
    }
  }
  return { cmd, o };
}

const fmt = (v, dp = 18) => formatUnits(v, dp, 12);

function main() {
  const { cmd, o } = parseArgs(process.argv.slice(2));
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') return console.log(HELP);
  const params = makeParams({
    curve: o.curve, supply: o.supply, saleBps: o.saleBps, vQuai: o.vquai ?? o.vQuai,
    vTokenMultBps: o.vtokenMultBps, startPrice: o.startPrice, endPrice: o.endPrice,
  });
  const feeBps = BigInt(o.feeBps ?? 100);
  const state = createState(params);
  if (o.quai === undefined) throw new Error('--quai is required');
  const buy = buyExactIn(state, parseUnits(o.quai), feeBps);
  const out = {
    curve: params.curve,
    feeBps: feeBps.toString(),
    startPrice: fmt(price(state)),
    quaiIn: o.quai,
    tokensOut: fmt(buy.tokensOut),
    fee: fmt(buy.fee),
    refund: fmt(buy.refund),
    avgPrice: fmt(buy.avgPrice),
    priceAfter: fmt(buy.priceAfter),
    priceImpactPct: (Number(buy.impactBps) / 100).toFixed(2),
    marketCapAfter: fmt(marketCap(buy.state)),
    sellOutCapped: buy.capped,
  };
  if (cmd === 'sell') {
    if (o.tokens === undefined) throw new Error('--tokens is required for sell');
    const t = parseUnits(o.tokens);
    const sell = sellExactIn(buy.state, t > buy.state.sold ? buy.state.sold : t, feeBps);
    out.sold = { tokensIn: fmt(sell.tokensIn), quaiOut: fmt(sell.quaiOut), fee: fmt(sell.fee), priceAfter: fmt(sell.priceAfter) };
  }
  if (cmd === 'graduate') {
    const target = parseUnits(o.target ?? '85');
    const g = graduate(buy.state, { targetQuai: target });
    out.progress = graduationProgress(buy.state, target);
    out.graduation = {
      graduated: g.graduated,
      shortfall: fmt(g.shortfall),
      lpQuai: fmt(g.lpQuai),
      lpTokens: fmt(g.lpTokens),
      leftoverTokens: fmt(g.leftoverTokens),
      seedPrice: fmt(g.seedPrice),
    };
  }
  if (!['quote', 'sell', 'graduate'].includes(cmd)) throw new Error(`unknown command: ${cmd}`);
  if (o.json) return console.log(JSON.stringify(out, null, 2));
  const flat = (obj, pre = '') => Object.entries(obj).forEach(([k, v]) =>
    typeof v === 'object' ? flat(v, `${pre}${k}.`) : console.log(`${(pre + k).padEnd(24)} ${v}`));
  flat(out);
}

try {
  main();
} catch (e) {
  console.error(`error: ${e.message}`);
  process.exit(1);
}
