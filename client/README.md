# DEAD HEAT — Phaser client

The game client for DEAD HEAT, the pari-mutuel horse-racing tote built on
MagicBlock Ephemeral Rollups + VRF (Solana Blitz v10). Phaser 3 + TypeScript
+ Vite. The on-chain program lives in `../app` (program
`HwZdVSmKfR4uMzMWSuoJyJwf6xSJxhcX5gaVJJKNZj5G`).

## Run it

```bash
cd client
npm install
npm run dev        # http://localhost:5173 — LOCAL DEMO mode by default
npm run build      # production bundle in dist/
npm run smoke      # determinism + demo-loop checks (plain Node, no browser)
npm run typecheck  # tsc --noEmit
```

## The two modes (one adapter interface, two drivers)

The chain layer sits behind `src/chain/types.ts` (`ChainAdapter`). The UI and
the Phaser scene only ever talk to that interface.

- **LOCAL DEMO (default, tagged in the UI)** — `src/chain/demoAdapter.ts` is a
  faithful local mirror of the program: same states (Betting → Locked →
  Settled), same pot math, one bet per bettor per race (the Bet PDA rule), a
  sha256 seed commitment shown before betting closes, the seed revealed only
  at lock, and the winner derived by the program's exact rule. The balance is
  demo scrip and extra tote flow is labelled `DEMO FLOW`. Demo settlement
  credits the pari-mutuel payout instantly so the loop is playable today;
  nothing here pretends to be on-chain.
- **DEVNET** — `src/chain/devnetAdapter.ts` is the real wiring: Phantom
  connect, Anchor reads of Race/Bet (routed to the ER endpoint while the race
  account is delegated), and the on-chain bet flow — `open_bet` →
  `delegate_bet` on base, then `apply_bet` inside the ER signed by the
  session key; sessions are created once via the official gum SDK
  (`createSessionV2`, target = dead_heat, 1h, 0.005 SOL top-up). The program
  is live on devnet and a keeper (`tools/keeper.ts`) runs the global race
  loop — initialize → delegate → lock → settle — so devnet mode drops every
  visitor into the same live race.

## The race is the seed

`src/game/raceSim.ts` turns the revealed 32-byte seed into the race you
watch: the winner is always `winningHorseFromSeed(seed)` (first 8 bytes LE
u64 mod 8 — the program's own derivation), 2nd/3rd are pulled in tight for
near-misses, and each horse runs a 28-segment pace profile normalised to its
finish time. Same seed → same race, on any machine, forever (verified for
400 seeds in `npm run smoke`). The Phaser scene (`src/game/RaceScene.ts`)
adds the course: parallax sky/grandstand/rail/dirt, lane dressing, hoof
dust, a pack-following camera, and slow motion at the line (with a PHOTO
FINISH call when the margin is under 0.12s).

## Art

The 8 runners use the sprite strips in `public/assets/`: LPC horses
(CC-BY 3.0, bluecarrot16 — attribution in the game credits and in
`../FREE_ART.md`) with the code-drawn jockey, silks matched
to each coat (brown→red, black→gold, white→purple, gray→teal, golden→green,
chestnut→navy, darkbay→orange, palomino→pink).

## Layout

```
index.html            shell + DOM tote board / bet slip / feed
src/main.ts           UI controller (adapter ↔ DOM ↔ Phaser bridge)
src/styles.css        racecourse theme
src/config.ts         program id, endpoints, MagicBlock constants, runners
src/idl/dead_heat.json  copy of ../app/target/idl/dead_heat.json
src/shared/derive.ts  seed→winner mirror + splitmix64 PRNG (pure)
src/game/raceSim.ts   deterministic race from the seed (pure)
src/game/RaceScene.ts Phaser racecourse scene
src/game/bridge.ts    scene ↔ UI callbacks
src/chain/types.ts    the ChainAdapter interface
src/chain/demoAdapter.ts    local mirror (playable today)
src/chain/devnetAdapter.ts  real Anchor/gum/ER wiring
scripts/smoke.ts      derivation vectors + determinism + demo loop
```
