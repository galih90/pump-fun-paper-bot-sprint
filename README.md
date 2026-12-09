[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/galih90/pump-fun-paper-bot-sprint/rank.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/galih90/pump-fun-paper-bot-sprint/reward.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

# pump-fun-paper-bot-sprint

Launch sniper for the [Pump.fun 6H Paper Bot Sprint](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) on make.fun — a deterministic paper-trading bot on pump.fun bonding curves, scored by net PnL over a 6-hour replay window with 10 SOL paper capital.

## Strategy

The opening seconds of a launch carry the only reliable drift in the dev window: prices keep rising for a few slots after creation as buyers pile in, while the later tape mostly mean-reverts and bleeds. The bot therefore buys fresh launches only — decided within 10 slots of the `CreateEvent` — and gets out fast:

- **Entry:** age ≤ 10 slots, ≥ 1 and ≤ 3 distinct non-creator buyers, creator has not sold, creator's own buy in the create slot ≤ 2.5 SOL, real SOL reserve 1–30 SOL. One fixed stake of 0.1 SOL per coin (capped at 1% of the real reserve, minimum buy 0.01 SOL so every round trip counts toward the 20-coin guardrail).
- **No chasing:** buys carry 500 bps max slippage, so a fill that jumped in the 2-slot latency is refused.
- **Exits (whole position):** take-profit +25%, stop-loss −20%, time limit 30 slots, or immediately when the creator sells.
- **Risk:** max 5 open positions, one entry per coin, no adds, no pyramid. A failed transaction or a rug can only ever cost one small stake.

Everything is a pure function of the batches the harness sends — no clock, no randomness, no environment reads, no network — so the two graded executions produce byte-identical action logs.

## Layout

- `main.ts` — entrypoint the grader runs (`node /bot/main.ts`).
- `strategy.ts` — the strategy (all trading logic).
- `vendor/makefun-bot.ts` — the kit's `sdk/ts/makefun-bot.ts`, vendored byte for byte.
- `LICENSE` — MIT.

## Local verification (kit dev window, 24h)

Backtested with the kit's local simulator on the frozen dev dataset:

- Net PnL **−0.30 SOL** (both halves slightly negative and close: −0.06 / −0.24), stable across the failed-transaction draw (−0.31 without failures) and −0.47 SOL at 2× fees.
- **198 distinct coins**, 396 fills, 198 round trips, max drawdown **3.3%** — far inside the guardrails (≥ 20 coins, ≤ 50% drawdown).
- Two full backtest runs produce byte-identical output, including the per-trip listing.

The dev window is a losing regime for every strategy family tested (launch sniper, delayed dip, mean reversion, momentum all end negative); this entry is the least-bad and most robust of them, with the widest guardrail margins. The final 6-hour window is fresh data — the edge, if any, comes from the opening-seconds drift, not from dev tuning.

## License

MIT — see [LICENSE](LICENSE).
