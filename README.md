# token-radar-01

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/uncle-vince/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/uncle-vince/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Launch Radar: a token launch radar over a sealed DefiLlama snapshot of 758 protocols. It finds the protocols that record no token yet and are genuine launch candidates — not wrapped, staked or bridged products of a token that already trades, and not exchange reserve pages — and ranks all 198 of them (the full 40-protocol watchlist included) by implied value: what a token launch would be worth if the protocol's record stayed as it is.

The value model is calibrated on the snapshot itself, never on a hand-kept list. For each category, the snapshot's tokened protocols reveal a market-cap-per-TVL multiple (the median, winsorized and shrunk toward the global median when a category has few peers). A candidate's implied value is its TVL times its category multiple, adjusted for its 7-day TVL momentum, for how long it has run with no token, and for chain breadth. Each board row carries a concrete farm plan: actions, position sizes, gas costs per chain, and a weekly time budget over an 8–12 week season.

The dashboard (`dashboard/`) renders fully offline: a sortable, filterable board (chain, category, value band, watchlist-only), a tokened-comparables view that shows exactly which peers calibrate each multiple, and a detail view per protocol with its figures, the model's arithmetic for that protocol, and its farm steps.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /input/snapshot.json
```

With the competition kit unpacked beside this repository, point `--input` at the kit's `input/snapshot.json` instead. The run writes `out/board.json`, `out/data.js`, `out/dashboard/`, `out/screenshots/` and `out/dossier.json`, and two runs over the same snapshot write identical bytes.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
