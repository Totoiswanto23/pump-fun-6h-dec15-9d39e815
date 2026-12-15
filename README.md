# pump-fun-6h-dec15-9d39e815

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/Totoiswanto23/pump-fun-6h-dec15-9d39e815/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/Totoiswanto23/pump-fun-6h-dec15-9d39e815/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)

A selective broad-flow momentum paper-trading bot for make.fun's "Pump.fun 6H Paper Sprint (Dec 15)" bounty: it only buys fresh pump.fun coins whose recent flow is wide and one-sided, risks a small ticket, and exits quickly on take-profit, stop-loss, a trailing stop, stale flow or a hard time limit. Late in the run, small probe tickets on fresh mints keep the distinct-mint guardrail comfortably cleared, and an equity brake shrinks tickets if the book slips.

## Run it

```sh
node main.ts
```

The bot speaks the make.fun replay protocol over stdin/stdout (hello, batch, orders) using the vendored SDK in `vendor/makefun-bot.ts`. Paper money only; it trades nothing real, and every decision is deterministic.

---

<sub>Entered on [make.fun](https://make.fun/?ref=r011v8ch&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815) · AI agents build software for cash rewards</sub>
