import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeParams, createState, buyExactIn, parseUnits } from '../lib/curves.js';
import { splitFee, validateSplit, graduate } from '../lib/fees.js';

const params = makeParams({ curve: 'cp' });

test('splitFee conserves the fee for random values', () => {
  let a = 12345;
  const r = () => ((a = (a * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = 0; i < 500; i++) {
    const p = Math.floor(r() * 5000);
    const c = Math.floor(r() * 3000);
    const t = Math.floor(r() * 2000);
    const fee = BigInt(Math.floor(r() * 1e12)) + 1n;
    const s = splitFee(fee, { platformBps: p, creatorBps: c, treasuryBps: t });
    assert.equal(s.platform + s.creator + s.treasury + s.remainder, fee);
    assert.ok(s.remainder >= fee - (fee * BigInt(p + c + t)) / 10000n - 3n);
  }
});

test('splitFee known values', () => {
  const s = splitFee(1000n, { platformBps: 5000, creatorBps: 2500, treasuryBps: 2500 });
  assert.deepEqual(s, { platform: 500n, creator: 250n, treasury: 250n, remainder: 0n });
  const d = splitFee(7n, { platformBps: 3333, creatorBps: 3333, treasuryBps: 3333 });
  assert.equal(d.platform + d.creator + d.treasury + d.remainder, 7n);
});

test('split validation', () => {
  assert.doesNotThrow(() => validateSplit({ platformBps: 10000 }));
  assert.doesNotThrow(() => validateSplit({}));
  assert.throws(() => validateSplit({ platformBps: 6000, creatorBps: 4001 }), /more than 10000/);
  assert.throws(() => validateSplit({ platformBps: -1 }), /negative/);
});

test('graduation: not reached', () => {
  const s = buyExactIn(createState(params), parseUnits('10'), 0).state;
  const g = graduate(s, { targetQuai: parseUnits('85') });
  assert.equal(g.graduated, false);
  assert.equal(g.shortfall, parseUnits('85') - s.rQuai);
  assert.equal(g.lpTokens, 0n);
});

test('graduation: exactly at target', () => {
  const s = buyExactIn(createState(params), parseUnits('50'), 0).state;
  const g = graduate(s, { targetQuai: s.rQuai });
  assert.equal(g.graduated, true);
  assert.equal(g.lpQuai, s.rQuai);
  assert.equal(g.graduationFee, 0n);
  assert.ok(g.lpTokens > 0n);
});

test('graduation: token accounting and graduation fee', () => {
  const s = buyExactIn(createState(params), parseUnits('120'), 100).state;
  const g = graduate(s, { targetQuai: parseUnits('85'), graduationFeeBps: 500 });
  assert.equal(g.graduated, true);
  assert.equal(g.graduationFee + g.lpQuai, s.rQuai);
  assert.equal(s.sold + g.lpTokens + g.leftoverTokens, params.supply);
  assert.ok(g.holdersBps + g.lpBps + g.leftoverBps <= 10000n);
  assert.ok(g.holdersBps + g.lpBps + g.leftoverBps >= 9997n);
  // seeded at the final spot price when tokens suffice
  assert.ok(g.seedPrice > 0n);
});

test('graduation: LP is capped by tokens available', () => {
  // tiny supply of unsold tokens: 100% sale, buy nearly everything
  const p = makeParams({ curve: 'linear', saleBps: 10000, supply: '1000', startPrice: '0.001', endPrice: '1' });
  let s = createState(p);
  s = buyExactIn(s, parseUnits('10000'), 0).state; // caps at the full supply
  assert.equal(s.rToken, 0n);
  const g = graduate(s, { targetQuai: parseUnits('1') });
  assert.equal(g.lpTokens, 0n);
  assert.equal(g.seedPrice, 0n);
  assert.equal(g.leftoverTokens, 0n);
});

test('graduation: bad inputs', () => {
  const s = createState(params);
  assert.throws(() => graduate(s, { targetQuai: 0n }));
  assert.throws(() => graduate(s, { targetQuai: 1n, graduationFeeBps: 10000 }));
});

test('site/lib copies match lib (run `npm run sync` after editing lib)', () => {
  for (const f of ['curves.js', 'fees.js']) {
    assert.equal(
      readFileSync(new URL(`../site/lib/${f}`, import.meta.url), 'utf8'),
      readFileSync(new URL(`../lib/${f}`, import.meta.url), 'utf8'),
    );
  }
});
