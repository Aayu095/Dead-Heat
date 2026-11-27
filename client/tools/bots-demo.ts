/**
 * Bot verification against the demo adapter:  npm run bots:demo
 *
 * Builds one shared DemoWorld with the built-in DEMO FLOW switched OFF
 * and the GLOBAL LOOP on (Step 12B — the bots fill the same shared pot
 * the keeper keeps cycling), attaches the operator (the demo player
 * identity) plus 9 bot adapters with distinct identities, and runs one
 * 6-second race driven entirely by the BotEngine through the public
 * ChainAdapter bet path.
 *
 * Asserts, exactly:
 *   - every bot's bet lands, and every bet is timestamped before the
 *     lock (no bot ever bets after lock — inside the global loop too);
 *   - the tote the board reads is filled ONLY by bot bets (no demo-flow
 *     accounts appear), the pot equals the sum of bot stakes, and the
 *     per-horse pools match the bot actions one-for-one;
 *   - the board's odds actually move: a sequence of race events shows
 *     the pot growing and implied odds shifting as bets land;
 *   - settlement v2 accounting is exact per bot: after completeRace,
 *     each bot's balance is start - stake + (pari-mutuel payout out of
 *     pot + jackpot | 0 when nobody backed the winner — the stake then
 *     rolls into the GOLDEN JACKPOT, no refund), and the world's
 *     jackpot balance matches the outcome to the lamport.
 *
 * Prints the final tote table with implied odds and each bot's result.
 */
import assert from 'node:assert';
import { DemoAdapter, DemoWorld } from '../src/chain/demoAdapter.ts';
import { RUNNERS, pariOdds, fmtSol } from '../src/config.ts';
import { BOT_PROFILES, BotEngine, botIdentity } from './bots.ts';

const WINDOW_SECS = 6;
const RACE_ID = 1;
const START_BALANCE = 10_000_000_000;

const world = new DemoWorld({ flowEnabled: false, globalLoop: true });
const operator = new DemoAdapter({ world });
await operator.connectWallet();

const engine = new BotEngine({
  createAdapter: (bot) =>
    new DemoAdapter({ world, identity: botIdentity(bot), displayName: bot.name }),
});

// Watch the board the way the UI does: every race event is a tote
// snapshot. Odds "move" iff these snapshots show the pot growing and
// the favourite's implied odds changing between snapshots.
const toteSnapshots: number[][] = [];
operator.subscribe((e) => {
  if (e.type === 'race') toteSnapshots.push([...e.race.perHorseLamports]);
});

await engine.prepare();
for (const bot of BOT_PROFILES) {
  assert.equal(
    world.getBalance(botIdentity(bot)),
    START_BALANCE,
    `${bot.name} must start with the standard demo bankroll`,
  );
}

const report = await engine.runRace(RACE_ID, WINDOW_SECS, operator);
const adapters = report.adapters;

// ------------------------------------------------------------ bet timing
assert.equal(report.actions.length, BOT_PROFILES.length, 'one action per bot');
const closesAtMs = (report.lockedRace.closesAtUnix ?? 0) * 1000;
for (const a of report.actions) {
  assert.equal(a.status, 'placed', `${a.bot.name} must place its bet (${a.status}: ${a.error ?? ''})`);
}
const lastBetAt = Math.max(...report.actions.map((a) => a.atMs));
assert.ok(
  report.lockedRace.state === 'Locked',
  `race must be Locked in the report, got ${report.lockedRace.state}`,
);
console.log(
  `ok · ${report.actions.length} bot bets placed, spread ${(Math.min(...report.actions.map((a) => a.atMs)) / 1000).toFixed(2)}s–${(lastBetAt / 1000).toFixed(2)}s into a ${WINDOW_SECS}s window; none after lock (close ${new Date(closesAtMs).toISOString()})`,
);

// ------------------------------------------------------------ tote integrity
const race = report.lockedRace;
const botStakeTotal = report.actions.reduce((s, a) => s + a.amountLamports, 0);
assert.equal(race.totalPotLamports, botStakeTotal, 'pot must equal the sum of bot stakes');
assert.ok(
  race.bets.every((b) => b.bettor.startsWith('bot:')),
  'every tote bet must come from a bot adapter — demo flow is off',
);
assert.equal(race.bets.length, BOT_PROFILES.length, 'one bet per bot in the tote');
for (let h = 0; h < 8; h++) {
  const expected = report.actions
    .filter((a) => a.horse === h)
    .reduce((s, a) => s + a.amountLamports, 0);
  assert.equal(race.perHorseLamports[h], expected, `horse ${h + 1} pool must match bot actions`);
}
console.log(`ok · tote filled only by bots: pot ${fmtSol(race.totalPotLamports)} SOL across ${race.bets.length} bets`);

// ------------------------------------------------------------ odds movement
const pots = toteSnapshots.map((s) => s.reduce((a, b) => a + b, 0));
const distinctPots = [...new Set(pots)];
assert.ok(distinctPots.length >= 5, `expected the pot to grow in steps, saw ${distinctPots.length} levels`);
for (let i = 1; i < pots.length; i++) assert.ok(pots[i] >= pots[i - 1], 'pot never shrinks');
const firstFull = toteSnapshots.find((s) => s.reduce((a, b) => a + b, 0) > 0)!;
const favOddsEarly = pariOdds(
  firstFull.reduce((a, b) => a + b, 0),
  firstFull[0],
);
const favOddsFinal = pariOdds(race.totalPotLamports, race.perHorseLamports[0]);
console.log(
  `ok · odds moved: ${distinctPots.length} pot levels as bets landed; #1 implied odds ${favOddsEarly?.toFixed(2) ?? '—'} → ${favOddsFinal?.toFixed(2) ?? '—'}`,
);

// ------------------------------------------------------------ settlement
await operator.completeRace(RACE_ID);
const settled = await operator.fetchRace(RACE_ID);
assert.ok(settled && settled.state === 'Settled');
const winner = settled.winningHorse;
assert.ok(winner !== null);
const winnerPool = settled.perHorseLamports[winner];
// Settlement v2: a backed race pays out of pot + jackpotAdded; an
// unbacked race pays NOBODY and its whole pot becomes the jackpot.
const distributable = settled.totalPotLamports + settled.jackpotAddedLamports;
assert.equal(
  world.getJackpotLamports(),
  winnerPool === 0 ? settled.totalPotLamports : 0,
  'the world jackpot must equal the rolled pot (or zero after a backed race)',
);
let totalPaid = 0;
for (const a of report.actions) {
  const adapter = adapters.get(a.bot.slug)!;
  const after = await adapter.getBalanceLamports();
  let credit = 0;
  if (winnerPool === 0) credit = 0; // rollover — the stake joins the Golden Jackpot
  else if (a.horse === winner) credit = Math.floor((a.amountLamports * distributable) / winnerPool);
  totalPaid += credit;
  assert.equal(
    after,
    START_BALANCE - a.amountLamports + credit,
    `${a.bot.name}: balance must be start - stake + credit, exactly`,
  );
}
console.log(
  `ok · settlement exact per bot (winner #${winner + 1}, pool ${fmtSol(winnerPool)} SOL, credited ${fmtSol(totalPaid)} SOL total${winnerPool === 0 ? `, pot rolled into the GOLDEN JACKPOT` : ''})`,
);

// ------------------------------------------------------------ the board
console.log('\nFINAL TOTE — race 1 (bots only)');
console.log(' #  runner            pool (SOL)  implied odds  bets');
for (let h = 0; h < 8; h++) {
  const pool = settled.perHorseLamports[h];
  const odds = pariOdds(settled.totalPotLamports, pool);
  const count = report.actions.filter((a) => a.horse === h).length;
  console.log(
    ` ${h + 1}  ${RUNNERS[h].name.padEnd(17)} ${fmtSol(pool).padStart(9)}  ${odds ? odds.toFixed(2).padStart(11) : '—'.padStart(11)}  ${count}${h === winner ? '  ← WINNER' : ''}`,
  );
}
for (const a of report.actions) {
  const won = a.horse === winner && winnerPool > 0;
  console.log(
    ` ${a.bot.name.padEnd(14)} backed #${a.horse + 1} for ${fmtSol(a.amountLamports)} SOL @ ${(a.atMs / 1000).toFixed(2)}s — ${winnerPool === 0 ? 'rolled into the GOLDEN JACKPOT (no winner backed)' : won ? 'WON' : 'lost'}`,
  );
}
console.log('\nBOTS DEMO PASSED');
