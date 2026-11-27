# DEAD HEAT

**Pick your horse. The gates fly open. And if it ends in a dead heat, the two tied horses sprint — winner takes the whole pot.**

### ▶ Play it live: https://dead-heat-seven.vercel.app

DEAD HEAT is a pari-mutuel horse-racing game that runs as **one live race for everybody**, on Solana devnet, powered by MagicBlock Ephemeral Rollups. Eight horses, one shared pot, a new race every couple of minutes — and roughly one race in five ends in a dead heat, settled by a sudden-death sprint.

Built for **Solana Blitz v10** (MagicBlock) — theme: Entertainment Finance.

## You're a player, not a spectator

Most on-chain games make you watch. DEAD HEAT puts you in the race:

- **Real starting gates.** Your horse waits in the stalls while the betting window ticks down. The bell rings, the gates snap open, and the field bursts out.
- **Your horse, marked.** The moment your bet lands you get the banner — and your runner carries a gold **YOUR #N** marker for the whole race, so you always know who you're riding.
- **A COLLECT counter that waits for you.** Win, and your payout doesn't vanish into a popup. It sits at the persistent COLLECT counter in the top bar — across races, across sessions — until you feel like collecting. Collecting is a real on-chain claim.
- **MY HISTORY.** Every bet you've placed, won or lost, plus your trophies on a shelf — including the **Dead Heat Champion** trophy, minted as a Metaplex Core asset when your horse wins a sudden-death sprint.

## The four rules that make it DEAD HEAT

1. **Global Shared Race.** There is exactly one race, and everyone is in it. One live race, one shared pot, one result the whole room sees at the same time.
2. **DEAD HEAT → Sudden-Death Sprint.** When the seed produces a tie (~20% of races, by design), the two tied horses don't split the pot — they sprint again, head to head, and the winner takes **everything**. Backers of the sprint winner also earn the Dead Heat Champion trophy.
3. **Golden Jackpot Rollover.** If nobody backed the winning horse, the pot doesn't refund — it rolls into the Golden Jackpot and sweetens the following races until somebody takes it down.
4. **Form & Patterns from real races only.** The Form Book — form guide, recent results, patterns — is built **only** from races that actually ran and settled on-chain. No invented stats. Study the patterns, then bet like you mean it.

## How it works (MagicBlock under the hood)

- **Ephemeral Rollups for real-time state.** The race account is delegated to a MagicBlock Ephemeral Rollup, so the live race — bets applying, the pot growing, the lock — runs at rollup speed and settles back to the Solana base layer. This is what makes one shared, real-time race possible.
- **VRF commit-then-reveal.** The race seed is committed before betting closes and revealed only at the lock. The winner is derived from that seed by a fixed rule — nobody picks the winner: not the keeper, not the players.
- **Session keys for 1-tap bets.** Create a session once and bets sign instantly — no wallet popup per bet, so betting feels like a game, not a checkout.
- **Pari-mutuel payouts, enforced on-chain.** Winners split the pot (plus any jackpot added) in proportion to their stake: `stake × (total pot + jackpot) / winning total`.

## Live proof (devnet)

This isn't a mockup — the program is deployed and the race loop runs continuously:

- **Program:** `HwZdVSmKfR4uMzMWSuoJyJwf6xSJxhcX5gaVJJKNZj5G` (Solana devnet)
- **Golden Jackpot account:** `BbkC5s9mdjjJzqL7wok49G13sYnxYhAFqcViD2xAUxkM`
- **Race 36** produced a genuine dead heat on-chain: the tied horses went to a sudden-death sprint, the sprint winner's backer claimed **+0.499995 SOL**, and the **Dead Heat Champion trophy** was minted as a Metaplex Core asset (`EMrdcR1c76vXA2MxXgsgSLUJmPxgStf6b9PwPk1Ap4Ha`). The jackpot reset to zero — exactly as designed.

Open the live demo, switch to DEVNET MODE, and you'll land in whatever race is running right now.

## Run it locally

### The game client

```bash
cd client
npm install
npm run dev        # http://localhost:5173 — DEMO mode by default, fully playable offline
npm run build      # production bundle
npm run smoke      # derivation vectors + determinism checks (plain Node)
npm run typecheck
```

Demo mode is a faithful local mirror of the program — same states, same pot math, same seed derivation. Toggle DEVNET MODE in the top bar to play the live on-chain race instead.

### The keeper (runs the global race loop on devnet)

```bash
cd client
npm run keeper
```

The keeper initializes each race, delegates it to the Ephemeral Rollup, locks betting when the window closes, reveals the seed and settles. It signs with an operator keypair kept at `builder-keypair.json` in the repo root (devnet only — fund it from a faucet; the file is gitignored, bring your own).

### The program

```bash
cd app
anchor build
cargo test
```

The MagicSVM integration tests live in `app/tests-magicsvm-rs/` and run the full race lifecycle against a local MagicSVM. They expect two standard program binaries in `tests/fixtures/` — the Session Keys program (`session-keys.so`) and Metaplex Core (`mpl-core.so`); drop the published builds in before running.

## Tech stack

- **Program:** Rust + Anchor, MagicBlock Ephemeral Rollups SDK, Ephemeral VRF, Session Keys (gum), Metaplex Core (trophies)
- **Client:** Phaser 3 + TypeScript + Vite, `@coral-xyz/anchor`, `@solana/web3.js`, `@magicblock-labs/gum-sdk`
- **Keeper:** Node + TypeScript, driving the race loop against devnet and the rollup

## Layout

```
app/       Anchor program (programs/dead-heat) + MagicSVM integration tests
client/    Phaser game client — src/ (game, chain adapters, UI), tools/ (keeper, tote bots)
```

## Art

The horses are **LPC Horses by bluecarrot16**, used under **CC-BY 3.0**, with a code-drawn jockey in silks matched to each coat. Full attribution and sources: [FREE_ART.md](FREE_ART.md).
