# Contributing

Thanks for helping. Keep it small and exact.

- No runtime dependencies. Node 18+ and a browser are all this needs.
- Math lives in `lib/`. After editing it run `npm run sync` (copies to `site/lib`) and `npm test`; a test fails if the copies differ.
- A change to curve behaviour needs a test: a known value, or a seeded randomized invariant. Use the PRNG in `test/curves.test.js`, never `Math.random`.
- Rounding must favour the pool. Do not weaken the invariants: no negative reserves, `k` never decreases (constant product), round trips never profit.
- Keep wording neutral: no price predictions, no safe/risky verdicts, no token names in examples.
- Never commit secrets, keys or real deployment addresses.
- Use plain commits with a short imperative subject.

Run `npm test` and `node --check site/app.js` before opening a pull request.
