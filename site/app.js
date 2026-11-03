import {
  makeParams, createState, buyExactIn, sellExactIn, quoteBuyExactOut, price, marketCap,
  graduationProgress, parseUnits, formatUnits, floatParams, priceAtF, costAtF, soldAtF, CURVES,
} from './lib/curves.js';
import { splitFee, graduate } from './lib/fees.js';

const VERSION = '0.1.0';
const THIN = ' ';
const $ = (id) => document.getElementById(id);
const num = (id) => Number($(id).value);
const NAMES = { cp: 'Constant product', linear: 'Linear', exp: 'Exponential' };

// ---------- formatting (thin-space grouping) ----------
const groupInt = (s) => s.replace(/\B(?=(\d{3})+(?!\d))/g, THIN);
const groupFrac = (s) => s.replace(/(\d{3})(?=\d)/g, `$1${THIN}`);
function fmtNum(n, sig = 4) {
  if (!Number.isFinite(n)) return '-';
  if (n === 0) return '0';
  const a = Math.abs(n);
  if (a >= 1e15) return n.toExponential(3);
  const dp = Math.max(0, Math.min(18, sig - 1 - Math.floor(Math.log10(a))));
  const [i, f = ''] = Math.abs(n).toFixed(dp).split('.');
  return (n < 0 ? '-' : '') + groupInt(i) + (f ? '.' + groupFrac(f) : '');
}
function fmtExact(v, dp = 6) {
  const s = formatUnits(v, 18, dp);
  const neg = s.startsWith('-');
  const [i, f = ''] = (neg ? s.slice(1) : s).split('.');
  return (neg ? '-' : '') + groupInt(i) + (f ? '.' + groupFrac(f) : '');
}
const fmtPrice = (v) => fmtNum(Number(v) / 1e18, 4);
const fmtPct = (bps) => `${fmtNum(Number(bps) / 100, 4)}%`;
function axisNum(n) {
  if (n === 0) return '0';
  const a = Math.abs(n);
  if (a >= 1e12) return (n / 1e12).toFixed(1).replace(/\.0$/, '') + 'T';
  if (a >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, '') + 'B';
  if (a >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (a >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
  if (a >= 1) return n.toFixed(a < 10 ? 1 : 0);
  return n.toExponential(1).replace('e-', 'e−');
}

// ---------- UI state ----------
const ui = { curve: 'cp', side: 'buy' };
let sb = null; // sandbox state
let sbKey = '';
let cache = null;

function readInputs() {
  const supplyExp = num('supplyExp');
  const p0e = num('p0Exp');
  const p1e = Math.max(num('p1Exp'), p0e + 0.05);
  return {
    supplyExp,
    supply: '1' + '0'.repeat(supplyExp),
    saleBps: num('saleBps'),
    vQuai: String(num('vQuai')),
    vTokenMultBps: num('vMult') * 100,
    startPrice: (10 ** p0e).toFixed(18),
    endPrice: (10 ** p1e).toFixed(18),
    p0e, p1e,
    feeBps: num('feeBps'),
    split: { platformBps: num('splitPlatform'), creatorBps: num('splitCreator'), treasuryBps: num('splitTreasury') },
    target: num('target'),
  };
}

function labels(o) {
  const set = (id, t) => { $('o_' + id).textContent = t; };
  set('supplyExp', fmtNum(10 ** o.supplyExp, 3));
  set('saleBps', fmtPct(o.saleBps));
  set('vQuai', `${fmtNum(Number(o.vQuai), 3)} QUAI`);
  set('vMult', `${(o.vTokenMultBps / 10000).toFixed(2)}×`);
  set('p0Exp', `${fmtNum(10 ** o.p0e, 3)} QUAI`);
  set('p1Exp', `${fmtNum(10 ** o.p1e, 3)} QUAI`);
  set('feeBps', fmtPct(o.feeBps));
  set('splitPlatform', fmtPct(o.split.platformBps));
  set('splitCreator', fmtPct(o.split.creatorBps));
  set('splitTreasury', fmtPct(o.split.treasuryBps));
  set('target', `${fmtNum(o.target, 4)} QUAI`);
  const sum = o.split.platformBps + o.split.creatorBps + o.split.treasuryBps;
  const note = $('splitNote');
  if (sum > 10000) {
    note.textContent = `Shares total ${fmtPct(sum)}, over 100%. Lower one of them.`;
    note.className = 'note bad';
  } else {
    note.textContent = `Unallocated: ${fmtPct(10000 - sum)} of each fee.`;
    note.className = 'note';
  }
  return sum <= 10000;
}

// ---------- chart ----------
const INK = '#8d8d95';
const GRID = '#1f1f24';
const RED = '#e5322d';

function drawChart(cv, o) {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth;
  const h = cv.clientHeight;
  if (!w || !h) return;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  const pad = { l: w < 420 ? 44 : 54, r: 12, t: 12, b: 30 };
  const X = (x) => pad.l + (x / o.xMax) * (w - pad.l - pad.r);
  const Y = (y) => h - pad.b - (y / o.yMax) * (h - pad.t - pad.b);
  c.font = '11px ui-monospace, Menlo, Consolas, monospace';
  c.fillStyle = INK;
  c.strokeStyle = GRID;
  c.lineWidth = 1;
  c.textAlign = 'right';
  c.textBaseline = 'middle';
  for (let i = 0; i <= 4; i++) {
    const y = (o.yMax * i) / 4;
    c.beginPath(); c.moveTo(pad.l, Y(y) + 0.5); c.lineTo(w - pad.r, Y(y) + 0.5); c.stroke();
    c.fillText(axisNum(y), pad.l - 6, Y(y));
  }
  c.textAlign = 'center';
  c.textBaseline = 'top';
  for (let i = 0; i <= 4; i++) {
    const x = (o.xMax * i) / 4;
    c.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
    c.fillText(axisNum(x), X(x), h - pad.b + 8);
  }
  c.textAlign = 'right';
  c.fillText(o.xLabel, w - pad.r, h - 12);
  for (const s of o.series) {
    c.beginPath();
    s.pts.forEach(([x, y], i) => (i ? c.lineTo(X(x), Y(y)) : c.moveTo(X(x), Y(y))));
    c.setLineDash(s.dash ? [5, 4] : []);
    c.strokeStyle = s.color;
    c.lineWidth = s.dash ? 1.5 : 2.5;
    c.lineJoin = 'round';
    c.stroke();
  }
  c.setLineDash([]);
  for (const v of o.vlines) {
    if (v.x < 0 || v.x > o.xMax) continue;
    c.beginPath(); c.setLineDash([3, 4]); c.strokeStyle = RED; c.lineWidth = 1;
    c.moveTo(X(v.x) + 0.5, pad.t); c.lineTo(X(v.x) + 0.5, h - pad.b); c.stroke();
    c.setLineDash([]);
    c.fillStyle = RED; c.textBaseline = 'top';
    c.textAlign = X(v.x) > w * 0.7 ? 'right' : 'left';
    c.fillText(v.label, X(v.x) + (X(v.x) > w * 0.7 ? -6 : 6), pad.t + 2);
  }
  if (o.marker && o.marker.x <= o.xMax && o.marker.y <= o.yMax) {
    c.beginPath(); c.arc(X(o.marker.x), Y(o.marker.y), 5, 0, Math.PI * 2);
    c.fillStyle = '#f4f4f2'; c.fill(); c.lineWidth = 2.5; c.strokeStyle = RED; c.stroke();
  }
}

// ---------- model ----------
function buildParams(o, curve) {
  return makeParams({
    curve, supply: o.supply, saleBps: o.saleBps, vQuai: o.vQuai, vTokenMultBps: o.vTokenMultBps,
    startPrice: o.startPrice, endPrice: o.endPrice,
  });
}

function derive(o, params) {
  const f = floatParams(params);
  const init = createState(params);
  const full = quoteBuyExactOut(init, params.saleSupply, o.feeBps);
  const reach = costAtF(f, f.sale) >= o.target;
  const sAtT = reach ? soldAtF(f, o.target) : f.sale;
  const out = {
    startPrice: price(init),
    endPrice: price(buyExactIn(init, full.quaiIn, 0).state),
    sellOutNet: full.netCost,
    sellOutGross: full.quaiIn,
    reach,
    soldAtTarget: sAtT,
    priceAtTarget: priceAtF(f, sAtT),
    capAtTarget: priceAtF(f, sAtT) * f.supply,
    capStart: Number(marketCap(init)) / 1e18,
  };
  const at = buyExactIn(init, parseUnits(Math.min(o.target, 1e9)), 0).state;
  out.grad = graduate(at, { targetQuai: at.rQuai > 0n ? at.rQuai : 1n });
  out.gradState = at;
  return out;
}

function renderDerived(o, params, d) {
  const rows = [
    ['Start price', `${fmtPrice(d.startPrice)} QUAI`],
    ['Price when sale supply is gone', `${fmtPrice(d.endPrice)} QUAI`],
    ['Market cap at start', `${fmtNum(d.capStart, 4)} QUAI`],
    ['Net QUAI to sell out the curve', `${fmtExact(d.sellOutNet, 4)} QUAI`],
    ['Gross incl. fees', `${fmtExact(d.sellOutGross, 4)} QUAI`],
    ['Target reached before sell-out', d.reach ? 'yes' : 'no'],
  ];
  if (d.reach) {
    rows.push(
      ['Sold at target', `${fmtNum(d.soldAtTarget, 4)} (${fmtNum((d.soldAtTarget / (Number(params.saleSupply) / 1e18)) * 100, 3)}% of sale supply)`],
      ['Price at target', `${fmtNum(d.priceAtTarget, 4)} QUAI`],
      ['Market cap at target', `${fmtNum(d.capAtTarget, 4)} QUAI`],
      ['LP seed: QUAI', `${fmtExact(d.grad.lpQuai, 4)}`],
      ['LP seed: tokens', `${fmtExact(d.grad.lpTokens, 0)}`],
      ['Tokens not used by the seed', `${fmtExact(d.grad.leftoverTokens, 0)} (${fmtPct(d.grad.leftoverBps)} of supply)`],
    );
  }
  $('derived').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
}

function update() {
  const o = readInputs();
  const okSplit = labels(o);
  document.querySelectorAll('.grp').forEach((g) => { g.hidden = !g.dataset.for.split(' ').includes(ui.curve); });
  const compare = $('compare').checked;
  const all = {};
  for (const c of CURVES) all[c] = { params: buildParams(o, c) };
  for (const c of CURVES) all[c].f = floatParams(all[c].params);
  const active = all[ui.curve];
  const d = derive(o, active.params);
  renderDerived(o, active.params, d);

  const draw = compare ? CURVES : [ui.curve];
  const N = 160;
  const s1 = []; const s2 = [];
  let yMax1 = 0; let yMax2 = 0;
  const xMax1 = active.f.sale;
  const xMax2 = Math.max(o.target * 1.5, 1);
  for (const c of draw) {
    const f = all[c].f;
    const color = c === ui.curve ? RED : (c === 'linear' ? '#f4f4f2' : '#9a9aa2');
    const dash = c !== ui.curve;
    const p1 = []; const p2 = [];
    for (let i = 0; i <= N; i++) {
      const s = (f.sale * i) / N;
      const y = priceAtF(f, s);
      p1.push([s, y]); yMax1 = Math.max(yMax1, y);
      const q = (xMax2 * i) / N;
      if (q <= costAtF(f, f.sale)) {
        const m = priceAtF(f, soldAtF(f, q)) * f.supply;
        p2.push([q, m]); yMax2 = Math.max(yMax2, m);
      }
    }
    s1.push({ pts: p1, color, dash }); s2.push({ pts: p2, color, dash });
  }
  const gradX = d.reach ? d.soldAtTarget : -1;
  cache = {
    c1: { series: s1, xMax: xMax1, yMax: yMax1 * 1.05 || 1, vlines: [{ x: gradX, label: 'graduation' }], xLabel: 'tokens sold', marker: null },
    c2: { series: s2, xMax: xMax2, yMax: yMax2 * 1.05 || 1, vlines: [{ x: o.target, label: 'target' }], xLabel: 'QUAI in, net of fees', marker: null },
  };

  // sandbox state follows the parameters
  const key = JSON.stringify([ui.curve, o.supply, o.saleBps, o.vQuai, o.vTokenMultBps, o.startPrice, o.endPrice]);
  if (key !== sbKey || !sb) { sbKey = key; sb = createState(active.params); }
  cache.o = o; cache.okSplit = okSplit; cache.active = active;
  $('legend1').innerHTML = draw.map((c) => `<span><i class="${c === ui.curve ? '' : 'd'}"></i>${NAMES[c]}</span>`).join('');
  renderSandbox();
  paint();
}

function paint() {
  if (!cache) return;
  const af = cache.active.f;
  const sold = Number(sb.sold) / 1e18;
  cache.c1.marker = sold > 0 ? { x: sold, y: priceAtF(af, sold) } : null;
  cache.c2.marker = sb.rQuai > 0n ? { x: Number(sb.rQuai) / 1e18, y: priceAtF(af, sold) * af.supply } : null;
  drawChart($('chartPrice'), cache.c1);
  drawChart($('chartCap'), cache.c2);
}

// ---------- sandbox ----------
function parseAmount() {
  const raw = $('amount').value.replace(/[\s, ]/g, '');
  if (!raw) return null;
  return parseUnits(raw);
}

let lastQuote = null;
function renderSandbox() {
  const o = cache.o;
  const err = $('tradeErr');
  err.textContent = ''; err.className = 'note';
  $('amountLab').textContent = ui.side === 'buy' ? 'QUAI to spend' : 'Tokens to sell';
  lastQuote = null;
  let amt = null;
  try { amt = parseAmount(); } catch { err.textContent = 'Enter a plain number.'; err.className = 'note bad'; }
  const rows = [];
  if (amt !== null && amt > 0n && cache.okSplit) {
    try {
      const r = ui.side === 'buy' ? buyExactIn(sb, amt, o.feeBps) : sellExactIn(sb, amt, o.feeBps);
      lastQuote = r;
      const sp = splitFee(r.fee, o.split);
      if (r.side === 'buy') {
        rows.push(['Tokens received', fmtExact(r.tokensOut, 4), 'hl'], ['QUAI used', fmtExact(r.quaiUsed, 6)]);
        if (r.refund > 0n) rows.push(['Refund (sale supply reached)', fmtExact(r.refund, 6)]);
      } else {
        rows.push(['QUAI received', fmtExact(r.quaiOut, 6), 'hl'], ['Gross before fee', fmtExact(r.gross, 6)]);
      }
      rows.push(
        ['Fee', fmtExact(r.fee, 6)],
        ['Fee to platform', fmtExact(sp.platform, 6)],
        ['Fee to creator', fmtExact(sp.creator, 6)],
        ['Fee to treasury', fmtExact(sp.treasury, 6)],
        ['Fee unallocated', fmtExact(sp.remainder, 6)],
        ['Average price', `${fmtPrice(r.avgPrice)} QUAI`],
        ['Price impact', `${fmtNum(Number(r.impactBps) / 100, 4)}%`],
        ['Spot price before', `${fmtPrice(r.priceBefore)} QUAI`],
        ['Spot price after', `${fmtPrice(r.priceAfter)} QUAI`],
        ['Market cap after', `${fmtNum(Number(marketCap(r.state)) / 1e18, 4)} QUAI`],
      );
    } catch (e) {
      err.textContent = e.message; err.className = 'note bad';
    }
  } else if (!cache.okSplit) {
    err.textContent = 'Fix the fee split first.'; err.className = 'note bad';
  }
  $('quote').innerHTML = rows.map(([k, v, c]) => `<dt>${k}</dt><dd class="${c || ''}">${v}</dd>`).join('');
  $('apply').disabled = !lastQuote;

  const target = parseUnits(Math.min(o.target, 1e9));
  const prog = graduationProgress(sb, target);
  const pos = [
    ['Tokens sold', fmtExact(sb.sold, 2)],
    ['QUAI in the reserve', fmtExact(sb.rQuai, 6)],
    ['Spot price', `${fmtPrice(price(sb))} QUAI`],
    ['Progress to target', `${fmtNum(prog * 100, 4)}%`],
  ];
  if (sb.rQuai >= target) {
    const g = graduate(sb, { targetQuai: target });
    pos.push(['Graduated: LP seed QUAI', fmtExact(g.lpQuai, 4)], ['Graduated: LP seed tokens', fmtExact(g.lpTokens, 0)]);
  }
  $('position').innerHTML = pos.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
}

// ---------- design sheet ----------
function sheet() {
  const o = cache.o;
  const p = cache.active.params;
  const d = derive(o, p);
  const params = { supply: o.supply, saleBps: o.saleBps };
  if (ui.curve === 'cp') Object.assign(params, { virtualQuai: o.vQuai, virtualTokenMultipleBps: o.vTokenMultBps });
  else Object.assign(params, { startPrice: formatUnits(p.p0), endPrice: formatUnits(d.endPrice) });
  return {
    tool: 'curve-lab',
    version: VERSION,
    curve: ui.curve,
    params,
    fees: { tradeFeeBps: o.feeBps, split: o.split, unallocatedBps: 10000 - o.split.platformBps - o.split.creatorBps - o.split.treasuryBps },
    graduation: { targetQuai: o.target },
    derived: {
      startPrice: formatUnits(d.startPrice),
      endPrice: formatUnits(d.endPrice),
      netQuaiToSellOut: formatUnits(d.sellOutNet),
      targetReachedBeforeSellOut: d.reach,
    },
  };
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

// ---------- wiring ----------
document.querySelectorAll('#curveSeg button').forEach((b) => b.addEventListener('click', () => {
  ui.curve = b.dataset.curve;
  document.querySelectorAll('#curveSeg button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
  update();
}));
document.querySelectorAll('#sideSeg button').forEach((b) => b.addEventListener('click', () => {
  ui.side = b.dataset.side;
  document.querySelectorAll('#sideSeg button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
  $('amount').value = ui.side === 'buy' ? '10' : '1000000';
  renderSandbox();
}));
document.querySelectorAll('input[type=range]').forEach((el) => el.addEventListener('input', update));
$('compare').addEventListener('change', update);
$('amount').addEventListener('input', renderSandbox);
$('apply').addEventListener('click', () => {
  if (!lastQuote) return;
  sb = lastQuote.state;
  renderSandbox();
  paint();
});
$('reset').addEventListener('click', () => {
  sb = createState(cache.active.params);
  renderSandbox();
  paint();
});
$('copySheet').addEventListener('click', async () => {
  const ok = await copyText(JSON.stringify(sheet(), null, 2));
  const n = $('copyNote');
  n.textContent = ok ? 'Design sheet copied as JSON.' : 'Copy failed. Your browser blocked clipboard access.';
  n.className = ok ? 'note' : 'note bad';
});
if (typeof ResizeObserver !== 'undefined') {
  const ro = new ResizeObserver(() => paint());
  ro.observe($('chartPrice')); ro.observe($('chartCap'));
} else {
  window.addEventListener('resize', paint);
}
update();
