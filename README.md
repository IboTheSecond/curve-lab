<img src="assets/camel.svg" width="80">

# curve-lab

An open-source bonding-curve simulator and design tool for token launchpads.
Dependency-free JavaScript, exact integer (BigInt) trade math, a float fast path
for charts, a CLI, and a static web app. MIT licensed. It is chain-agnostic: the math applies to a launchpad on any chain, with Quai as the showcase.

Live demo: https://curve.hartii.org

curve-lab is arithmetic on the parameters you choose. It makes no forecasts and
gives no advice about any token.

## What is in the box

- `lib/curves.js`: constant-product virtual-reserve, linear and exponential curves. Price, buy, sell, exact-out quotes, market cap, graduation progress, series simulation.
- `lib/fees.js`: fee split model (platform / creator / treasury) and graduation maths (LP seed, leftover tokens).
- `bin/curve.js`: command-line quotes.
- `site/`: the web app (no build). Run `npm run serve` and open http://localhost:8080.
- `test/`: `node:test` suite with seeded randomized invariants.

## The three curves

Notation: `s` = tokens sold on the curve, `S` = tokens for sale, `Q(s)` = net QUAI the
pool has received when `s` tokens are sold (the real reserve), `P(s)` = spot price in QUAI per token.

Constant product (virtual reserves)

    x = virtual QUAI reserve (starts at vQuai, rises on buys)
    y = virtual token reserve (starts at vToken > S, falls on buys)
    k = x * y                  (never decreases)
    P(s) = x / y = k / (vToken - s)^2
    Q(s) = k / (vToken - s) - vQuai
    buy:  y' = ceil(k / (x + net)),  tokens out = y - y'
    sell: y' = y + t, x' = ceil(k / y'),  gross out = x - x'

The virtual reserves make the start price non-zero (`vQuai / vToken`) and fix
how steep the curve gets. `vToken` is set as a multiple of `S`; a multiple closer
to 1.0 makes the last tokens much more expensive.

Linear

    P(s) = p0 + m * s          m = (pEnd - p0) / S
    Q(s) = p0 * s + m * s^2 / 2

Exponential

    P(s) = p0 * e^(s / c)      c = S / ln(pEnd / p0)
    Q(s) = p0 * c * (e^(s / c) - 1)

For linear and exponential, `Q` is evaluated in integer arithmetic (the
exponential with a fixed-point series at 36 digits) and every trade is priced as
`Q(s1) - Q(s0)`. The pool's real reserve always equals `Q(sold)` exactly.

## Fees and rounding

A trade fee of `feeBps` is taken from the QUAI side: `fee = ceil(gross * feeBps / 10000)`.
Rounding always favours the pool: buys give `floor` tokens, exact-out quotes
`ceil` the cost, sells pay `floor`. Guaranteed by tests with seeded random trades:

- reserves never go negative, `sold + unsold = sale supply` always,
- for constant product `k` never decreases on a buy or a sell,
- buy then sell of the same tokens never returns more QUAI than was paid.

A buy that would pass the end of the sale supply is capped; the unused QUAI is refunded.

Fee split: `platformBps + creatorBps + treasuryBps <= 10000`, each in bps of the
fee. Shares round down and the dust joins `remainder`, so the parts always add up
to the fee.

## Worked example

Defaults: supply 1 000 000 000, 80% on the curve (S = 800 000 000), `vQuai` = 30, `vToken` = 1.35 x S = 1 080 000 000, fee 1%.

    start price      = 30 / 1 080 000 000          = 0.000 000 027 78 QUAI
    k                = 30 * 1 080 000 000          = 32 400 000 000
    net QUAI to sell out = k / (vToken - S) - 30   = 32.4e9 / 280e6 - 30 = 85.714 QUAI

Buy with 10 QUAI: fee 0.1, net 9.9, `x' = 39.9`, `y' = ceil(k / 39.9)`, tokens out `= 1.08e9 - y'`
(about 267.97 million). Try it:

    node bin/curve.js quote --curve cp --quai 10

## How launchpads graduate

Most curve launchpads set a target for the real QUAI reserve. When it is reached, the
curve closes and the reserve seeds an AMM pool at the curve's last spot price, using
tokens that were kept aside for liquidity. `graduate(state, { targetQuai, graduationFeeBps })` returns:

- `lpQuai`: the reserve minus an optional graduation fee,
- `lpTokens`: `lpQuai / spot price`, capped at the tokens still available (`supply - sold`),
- `leftoverTokens`: available tokens the seed does not use (what happens to them is a design choice),
- `seedPrice`, and the split of supply into holders, LP and leftover in bps.

Edge cases covered by tests: target not reached (`shortfall`), reserve exactly at the target,
overshoot, a graduation fee, and no tokens left for the seed.

## Use the library

```js
import { makeParams, createState, buyExactIn, sellExactIn, price, parseUnits, formatUnits } from 'curve-lab/curves';
import { splitFee, graduate } from 'curve-lab/fees';

const params = makeParams({ curve: 'cp', supply: '1000000000', saleBps: 8000, vQuai: '30', vTokenMultBps: 13500 });
let state = createState(params);

const buy = buyExactIn(state, parseUnits('10'), 100);   // 100 bps fee
console.log(formatUnits(buy.tokensOut), formatUnits(buy.fee));
state = buy.state;                                      // states are immutable

const sell = sellExactIn(state, buy.tokensOut, 100);
console.log(formatUnits(sell.quaiOut));                 // less than 10

console.log(splitFee(buy.fee, { platformBps: 5000, creatorBps: 2500, treasuryBps: 2500 }));
```

Amounts are 18-decimal BigInts; prices are QUAI-wei per whole token. The float
helpers (`floatParams`, `priceAtF`, `costAtF`, `soldAtF`) work in human units and are for charts only.
To embed in a static page copy `lib/` next to your script (see `site/`; `npm run sync` refreshes `site/lib`).

## CLI

    node bin/curve.js quote    --curve cp --quai 100
    node bin/curve.js sell     --curve linear --quai 50 --tokens 1000000
    node bin/curve.js graduate --curve exp --quai 120 --target 85 --json

Options: `--curve cp|linear|exp --supply --sale-bps --fee-bps --vquai --vtoken-mult-bps --start-price --end-price --target`. Run `node bin/curve.js help`.

## Develop

    npm test        # node:test, no dependencies
    npm run sync    # copy lib/ into site/lib after editing lib/
    npm run serve   # static server for site/

## License

MIT, Hartii Labs 2026. Built by Hartii Labs, hartiilabs.com.

Built by Hartii Labs. Want it built for you? https://hartiilabs.com/build
