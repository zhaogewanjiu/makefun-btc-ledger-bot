# Strategy

Score is final BTC × (1 − worst drawdown), every trade pays 0.3%, and the
minimum trade is 20% of total holdings. Fees and drawdown both punish
activity, so the default state is holding BTC and doing nothing.

## Entry

Buy 20% of total holdings in ETH, SOL or RAY (quoted against BTC) only when
both trend checks agree on 15-minute closes:

- EMA12 above EMA48 (3-hour trend above 12-hour trend), and
- 4-hour momentum (16 candles) above +1.5% versus BTC.

At most two positions at once, so at most ~40% of holdings is ever exposed
to alts. No entries during the first 50 steps while the slow EMA warms up.

## Exit

Sell the whole position when any of these fires:

- EMA12 falls below EMA48 (trend break),
- price is 2% below the fill open (stop),
- price is 6% above the fill open (take profit),
- the position is 24 hours old (96 steps).

After an exit the asset cools down for 4 hours before it can be bought
again, which keeps round trips — and the 0.3% fee on each side — rare.

## One-trade bar

An entry with no filled trade takes no prize. If the trend rules have not
traded by step 220 of 288, the bot makes one minimum 20% ETH buy and sells
it on the next step: a bounded ~0.12% fee cost that guarantees eligibility
without leaving a position open into the final liquidation.

## Determinism

No randomness, no wall clock, no network, no imports. The same candle lines
always produce the same decisions, so the two grading runs agree.

## Practice window

On the kit's practice window (2026-12-01 to 2026-12-04, when ETH/SOL/RAY
rose 7–10% against BTC) a local replay of these rules finished near
1.029 BTC with ~1.0% worst drawdown over 12 trades. That window was a
strong alt uptrend; the rules are deliberately set so that in a flat or
falling window the bot mostly holds BTC and only pays the fallback cost.
