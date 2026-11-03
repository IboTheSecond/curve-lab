import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WAD, makeParams, createState, buyExactIn, sellExactIn, quoteBuyExactOut, price, marketCap,
  graduationProgress, simulate, k, parseUnits, formatUnits, floatParams, priceAtF, costAtF, soldAtF, CURVES,
} from '../lib/curves.js';

function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rint = (r, lo, hi) => lo + BigInt(Math.floor(r() * Number(hi - lo + 1n)));
const mk = (curve) => makeParams({ curve, supply: '1000000000', saleBps: 8000, vQuai: '30', vTokenMultBps: 13500, startPrice: '0.00000003', endPrice: '0.0000004' });

test('parse/format units round trip', () => {
  assert.equal(parseUnits('1.5'), 15n * 10n ** 17n);
  assert.equal(formatUnits(parseUnits('123.456789')), '123.456789');
  assert.equal(parseUnits(0.00000003), 30000000000n);
  assert.throws(() => parseUnits('abc'));
});

test('cp known values', () => {
  const p = mk('cp');
  const s = createState(p);
  assert.equal(p.vToken, 1080000000n * WAD);
  assert.equal(price(s), (30n * WAD * WAD) / (1080000000n * WAD));
  const r = buyExactIn(s, parseUnits('1'), 0);
  const kk = 30n * WAD * p.vToken;
  const x2 = 31n * WAD;
  const y2 = (kk + x2 - 1n) / x2;
  assert.equal(r.tokensOut, p.vToken - y2);
  assert.equal(r.fee, 0n);
  assert.ok(k(r.state) >= kk);
  // 1% fee: fee is ceil(1%) of the 1 QUAI, pool gets the rest
  const r2 = buyExactIn(s, parseUnits('1'), 100);
  assert.equal(r2.fee, parseUnits('0.01'));
  assert.equal(r2.netIn, parseUnits('0.99'));
});

test('cp sell-out costs closed form', () => {
  const p = mk('cp');
  const f = floatParams(p);
  const need = costAtF(f, f.sale);
  // k / (vToken - sale) - vQuai = 30*1.08e9/2.8e8 - 30
  assert.ok(Math.abs(need - (30 * 1.08e9 / 2.8e8 - 30)) < 1e-6);
  const q = quoteBuyExactOut(createState(p), p.saleSupply, 0);
  assert.ok(Math.abs(Number(q.quaiIn) / 1e18 - need) < 1e-6);
});

test('linear and exp match float closed forms', () => {
  for (const c of ['linear', 'exp']) {
    const p = mk(c);
    const f = floatParams(p);
    const q = quoteBuyExactOut(createState(p), p.saleSupply, 0);
    const want = costAtF(f, f.sale);
    assert.ok(Math.abs(Number(q.netCost) / 1e18 - want) / want < 1e-9, `${c} full-sale cost`);
    const s = createState(p);
    const half = p.saleSupply / 2n;
    const qh = quoteBuyExactOut(s, half, 0);
    assert.ok(Math.abs(Number(qh.netCost) / 1e18 - costAtF(f, f.sale / 2)) / costAtF(f, f.sale / 2) < 1e-9);
    // spot at start is the start price, at the end is the end price
    assert.equal(price(s), parseUnits('0.00000003'));
    const end = buyExactIn(s, q.quaiIn * 2n, 0);
    assert.ok(end.capped);
    assert.ok(Math.abs(Number(price(end.state)) / 1e18 - 4e-7) / 4e-7 < 1e-6, `${c} end price`);
  }
});

test('float inverse matches float forward', () => {
  for (const c of CURVES) {
    const f = floatParams(mk(c));
    const s = f.sale * 0.37;
    assert.ok(Math.abs(soldAtF(f, costAtF(f, s)) - s) / s < 1e-9);
    assert.ok(priceAtF(f, s) > priceAtF(f, 0));
  }
});

test('exact-out quote then exact-in delivers at least the tokens', () => {
  const r = prng(7);
  for (const c of CURVES) {
    const p = mk(c);
    for (let i = 0; i < 40; i++) {
      const s = createState(p);
      const out = rint(r, 1n, p.saleSupply / 3n);
      const fee = Number(rint(r, 0n, 1500n));
      const q = quoteBuyExactOut(s, out, fee);
      const b = buyExactIn(s, q.quaiIn, fee);
      assert.ok(b.tokensOut >= out, `${c} out ${out} got ${b.tokensOut}`);
      // and one wei less does not
      const b2 = buyExactIn(s, q.quaiIn - 1n, fee);
      assert.ok(b2.tokensOut <= b.tokensOut);
    }
  }
});

test('randomized invariants: reserves, k, round trip', () => {
  for (const c of CURVES) {
    for (let seed = 1; seed <= 25; seed++) {
      const r = prng(seed * 977 + c.length);
      const p = mk(c);
      let s = createState(p);
      const feeBps = Number(rint(r, 0n, 2000n));
      for (let i = 0; i < 30; i++) {
        const before = s;
        if (r() < 0.6 || s.sold === 0n) {
          const q = rint(r, 1n, parseUnits('40'));
          const t = buyExactIn(s, q, feeBps);
          s = t.state;
          assert.ok(t.quaiUsed + t.refund === q);
          assert.ok(t.fee >= 0n && t.quaiUsed >= t.fee);
          if (c === 'cp') assert.ok(k(s) >= k(before), 'k non-decreasing on buy');
          // round trip from the pre-trade state
          if (t.tokensOut > 0n) {
            const back = sellExactIn(t.state, t.tokensOut, feeBps);
            assert.ok(back.quaiOut <= t.quaiUsed, `${c} round trip profit`);
          }
        } else {
          const amt = rint(r, 1n, s.sold);
          const t = sellExactIn(s, amt, feeBps);
          s = t.state;
          if (c === 'cp') assert.ok(k(s) >= k(before), 'k non-decreasing on sell');
          assert.ok(t.quaiOut <= t.gross);
        }
        assert.ok(s.rQuai >= 0n && s.rToken >= 0n && s.sold >= 0n);
        assert.equal(s.sold + s.rToken, p.saleSupply);
        if (c === 'cp') {
          assert.ok(s.vQuai > 0n && s.vToken > 0n);
          assert.equal(s.vQuai - p.vQuai, s.rQuai);
          assert.equal(p.vToken - s.vToken, s.sold);
        }
        assert.ok(price(s) > 0n);
      }
    }
  }
});

test('price is monotone in tokens sold; buy raises, sell lowers', () => {
  for (const c of CURVES) {
    let s = createState(mk(c));
    let last = price(s);
    for (let i = 0; i < 10; i++) {
      s = buyExactIn(s, parseUnits('3'), 100).state;
      assert.ok(price(s) >= last);
      last = price(s);
    }
    const d = sellExactIn(s, s.sold / 2n, 100);
    assert.ok(price(d.state) < last);
  }
});

test('cap: buying past the sale supply refunds the excess', () => {
  for (const c of CURVES) {
    const p = mk(c);
    const s = createState(p);
    const need = quoteBuyExactOut(s, p.saleSupply, 100).quaiIn;
    const r = buyExactIn(s, need * 3n, 100);
    assert.ok(r.capped);
    assert.equal(r.tokensOut, p.saleSupply);
    assert.equal(r.state.rToken, 0n);
    assert.ok(r.refund >= need * 2n - 1n);
    assert.equal(r.quaiUsed + r.refund, need * 3n);
    // sold out: a further buy takes nothing and refunds everything
    const again = buyExactIn(r.state, 5n, 0);
    assert.equal(again.tokensOut, 0n);
    assert.equal(again.refund, 5n);
  }
});

test('errors: bad inputs', () => {
  const s = createState(mk('cp'));
  assert.throws(() => buyExactIn(s, 0n, 0));
  assert.throws(() => buyExactIn(s, 1n, 10000));
  assert.throws(() => sellExactIn(s, 1n, 0), /cannot sell/);
  assert.throws(() => quoteBuyExactOut(s, s.params.saleSupply + 1n, 0));
  assert.throws(() => makeParams({ curve: 'nope' }));
  assert.throws(() => makeParams({ curve: 'exp', startPrice: '0.1', endPrice: '0.1' }));
});

test('graduationProgress and marketCap', () => {
  const p = mk('cp');
  let s = createState(p);
  assert.equal(graduationProgress(s, parseUnits('85')), 0);
  s = buyExactIn(s, parseUnits('42.5'), 0).state;
  assert.equal(graduationProgress(s, parseUnits('85')), 0.5);
  s = buyExactIn(s, parseUnits('100'), 0).state;
  assert.equal(graduationProgress(s, parseUnits('85')), 1);
  assert.equal(marketCap(createState(p)), (price(createState(p)) * p.supply) / WAD);
  assert.throws(() => graduationProgress(s, 0n));
});

test('simulate returns a consistent series', () => {
  const p = mk('linear');
  const out = simulate(createState(p), [
    { side: 'sell', amount: 5n },
    { side: 'buy', amount: parseUnits('10') },
    { side: 'buy', amount: parseUnits('5') },
    { side: 'sell', amount: p.saleSupply },
  ], 100);
  assert.equal(out.series.length, 4);
  assert.ok(out.series[0].skipped);
  assert.ok(out.series[2].price > out.series[1].price);
  assert.equal(out.series[3].sold, 0n);
  assert.equal(out.state.sold, 0n);
});

test('determinism: same inputs same outputs', () => {
  const a = buyExactIn(createState(mk('exp')), parseUnits('12.345'), 137);
  const b = buyExactIn(createState(mk('exp')), parseUnits('12.345'), 137);
  assert.equal(a.tokensOut, b.tokensOut);
  assert.equal(a.fee, b.fee);
});
