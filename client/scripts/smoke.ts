/**
 * Smoke checks, run with plain Node (type stripping):  npm run smoke
 *
 * 1. Seed → outcome derivation matches the on-chain program's known
 *    vectors (Step 4 winner vectors + the Step 12A outcome vectors
 *    from state.rs: dead heats, rival adjustment, sprint parity).
 * 2. Race determinism: same seed → identical race; the program's
 *    outcome (deriveRaceOutcome — post-sprint winner, dead-heat flag,
 *    tied rival) matches the sim across 400 seeds in full and 2,000
 *    seeds for the winner + dead-heat frequency; dead-heat races tie
 *    the finalists at the line and order sprint winner, other
 *    finalist, then the rest; positions are monotonic and every horse
 *    covers exactly the track length at its finish time.
 * 3. The demo adapter plays the full loop end-to-end with settlement
 *    v2 accounting: open race → demo flow + player bet land in the pot
 *    → window closes → seed reveals → winner matches the derivation →
 *    completion credits floor(stake × (pot + jackpot) / winning pool)
 *    when the player backed the winner, and rolls the whole pot into
 *    the GOLDEN JACKPOT (no refund) when nobody backed the winner.
 * 4. The GLOBAL LOOP: a settled race opens the next race on its own;
 *    the FORM GUIDE is built from the world's real completed races
 *    (every horse's starts sum to the field size per race), pattern
 *    notes stay honest on thin data, and jackpot + history persist
 *    across world instances sharing one storage.
 */
import assert from 'node:assert';
import { deriveRaceOutcome, winningHorseFromSeed } from '../src/shared/derive.ts';
import {
  positionAt,
  simulateRace,
  sprintPositionAt,
  SPRINT_LENGTH_M,
  TRACK_LENGTH_M,
} from '../src/game/raceSim.ts';
import { DemoAdapter, DemoWorld } from '../src/chain/demoAdapter.ts';
import { buildFormGuide } from '../src/shared/form.ts';

// ---------------------------------------------------------- 1) known vectors
{
  const zero = new Uint8Array(32);
  assert.equal(winningHorseFromSeed(zero), 0);
  const five = new Uint8Array(32);
  five[0] = 5;
  assert.equal(winningHorseFromSeed(five), 5);
  const ff = new Uint8Array(32).fill(0xff);
  assert.equal(winningHorseFromSeed(ff), 7);
  const maxMinus1 = new Uint8Array(32).fill(0xff);
  maxMinus1[0] = 0xfe;
  assert.equal(winningHorseFromSeed(maxMinus1), 6);

  // Step 12A outcome vectors (state.rs `outcome_known_vectors`).
  // All-zero seed: w1 = 0, byte 8 = 0 → dead heat; rival raw 0 == w1,
  // adjusted to (0 + 1 + 0) % 8 = 1; sprint value 0 (even) → w1 wins.
  assert.deepEqual(deriveRaceOutcome(zero), {
    winner: 0,
    primaryWinner: 0,
    deadHeat: true,
    tiedRival: 1,
  });
  // Byte 8 = 3 (3 % 5 != 0): no dead heat, winner is w1 exactly (v1).
  const noTie = new Uint8Array(32);
  noTie[0] = 5;
  noTie[8] = 3;
  const noTieOut = deriveRaceOutcome(noTie);
  assert.equal(noTieOut.deadHeat, false);
  assert.equal(noTieOut.winner, 5);
  // Dead heat, distinct rival: w1 = 2, byte 8 = 10, rival bytes = 3;
  // sprint bytes 17..25 = 0 (even) → w1 takes the sprint.
  const tie = new Uint8Array(32);
  tie[0] = 2;
  tie[8] = 10;
  tie[9] = 3;
  assert.deepEqual(deriveRaceOutcome(tie), {
    winner: 2,
    primaryWinner: 2,
    deadHeat: true,
    tiedRival: 3,
  });
  // Same tie, sprint value odd (byte 17 = 1) → the rival wins it.
  tie[17] = 1;
  assert.deepEqual(deriveRaceOutcome(tie), {
    winner: 3,
    primaryWinner: 2,
    deadHeat: true,
    tiedRival: 3,
  });
  console.log('ok 1 · winningHorseFromSeed + deriveRaceOutcome match the program vectors');
}

// ---------------------------------------------------------- 2) determinism
{
  let photoFinishes = 0;
  let deadHeats = 0;
  for (let i = 0; i < 400; i++) {
    const seed = new Uint8Array(32);
    crypto.getRandomValues(seed);
    const outcome = deriveRaceOutcome(seed);
    const a = simulateRace(seed);
    const b = simulateRace(seed);
    assert.deepEqual(a.finishTimes, b.finishTimes, 'same seed must replay identically');
    assert.deepEqual(a.order, b.order);
    // The sim IS the program's outcome (Step 12A spec, bit-for-bit).
    assert.equal(a.winner, outcome.winner, 'sim winner must be the stored winner');
    assert.equal(a.primaryWinner, outcome.primaryWinner);
    assert.equal(a.deadHeat, outcome.deadHeat, 'dead-heat staging must match the spec');
    assert.equal(a.tiedRival, outcome.tiedRival);
    assert.equal(a.order[0], a.winner, 'program winner must finish first');
    assert.deepEqual(
      [...a.order].sort((x, y) => x - y),
      [0, 1, 2, 3, 4, 5, 6, 7],
      'the order must be a full permutation of the field',
    );
    for (let p = 1; p < 8; p++) assert.ok(a.marginsSec[p] >= a.marginsSec[p - 1]);
    if (a.photoFinish) photoFinishes++;
    if (a.deadHeat) {
      deadHeats++;
      assert.ok(a.sprint, 'a dead heat must carry its sprint');
      // The two finalists are inseparable at the main-race line…
      assert.equal(
        a.finishTimes[outcome.primaryWinner],
        a.finishTimes[outcome.tiedRival],
        'dead-heat finalists must tie at the line',
      );
      // …the sprint winner is the stored winner, the other finalist is
      // second, and the sprint replays to exactly the sprint length.
      const otherFinalist = outcome.winner === outcome.primaryWinner
        ? outcome.tiedRival
        : outcome.primaryWinner;
      assert.equal(a.order[1], otherFinalist, 'the other finalist finishes second');
      assert.equal(a.sprint.winner, outcome.winner);
      assert.equal(a.sprint.loser, otherFinalist);
      const sft = a.sprint.finishTimes[outcome.winner];
      assert.ok(
        Math.abs(sprintPositionAt(a, outcome.winner, sft) - SPRINT_LENGTH_M) < 1e-6,
        'sprint winner covers exactly the sprint length at its finish time',
      );
    } else {
      assert.equal(a.sprint, null, 'an ordinary race has no sprint');
    }
    for (let h = 0; h < 8; h++) {
      const ft = a.finishTimes[h];
      assert.ok(Math.abs(positionAt(a, h, ft) - TRACK_LENGTH_M) < 1e-6, 'finish exactly at the line');
      let prev = 0;
      for (let t = 0; t <= ft; t += 0.37) {
        const p = positionAt(a, h, t);
        assert.ok(p >= prev - 1e-9, 'position must be monotonic');
        prev = p;
      }
    }
  }
  assert.ok(photoFinishes > 40, `expected a healthy share of photo finishes, got ${photoFinishes}/400`);
  assert.ok(deadHeats > 30 && deadHeats < 130, `dead heats should be ≈20% of 400, got ${deadHeats}`);
  console.log(
    `ok 2 · 400 seeds: outcome-exact, deterministic, ${photoFinishes} photo finishes, ${deadHeats} dead heats`,
  );

  // Frequency + winner agreement over a wider sweep (mirrors the
  // program's own 8,000-seed sweep at smoke scale).
  let dh = 0;
  for (let i = 0; i < 2000; i++) {
    const seed = new Uint8Array(32);
    crypto.getRandomValues(seed);
    const outcome = deriveRaceOutcome(seed);
    if (outcome.deadHeat) dh++;
    assert.equal(simulateRace(seed).winner, outcome.winner);
    assert.equal(simulateRace(seed).deadHeat, outcome.deadHeat);
  }
  const freq = dh / 2000;
  assert.ok(freq > 0.14 && freq < 0.26, `dead-heat frequency ${freq} outside the sane band`);
  console.log(`ok 2b · 2,000 seeds: sim always agrees with the derivation; dead heats ${(freq * 100).toFixed(1)}%`);
}

// ---------------------------------------------------------- 3) demo loop
{
  const adapter = new DemoAdapter();
  await adapter.connectWallet();
  let expectedBalance = await adapter.getBalanceLamports();
  let expectedJackpot = 0; // a fresh world starts with an empty jackpot
  const betAmount = 250_000_000;
  let wins = 0;
  let rollovers = 0;
  let racesRun = 0;

  // Play races until the player backs a winner (winner is uniform over the
  // 8 horses, so this terminates quickly; cap is a formality). EVERY race's
  // accounting is asserted exactly, win, lose, or rollover.
  for (let raceId = 1; raceId <= 40 && wins === 0; raceId++) {
    racesRun++;
    await adapter.startRace(raceId, 1); // 1-second window, smoke speed
    await new Promise((r) => setTimeout(r, 350));
    let race = await adapter.fetchRace(raceId);
    assert.ok(race && race.state === 'Betting');
    if (raceId === 1) assert.ok(race.totalPotLamports > 0, 'demo flow should seed the tote');

    // The winner is unknowable pre-lock by design; bet on horse 0.
    await adapter.placeBet(raceId, 0, betAmount);
    expectedBalance -= betAmount;
    assert.equal(await adapter.getBalanceLamports(), expectedBalance);

    // Window closes; the crank-mirror locks the race and reveals the seed.
    // Pools are read AFTER the lock, when they are final.
    await new Promise((r) => setTimeout(r, 1100));
    race = await adapter.fetchRace(raceId);
    assert.ok(race && race.state === 'Locked', `expected Locked, got ${race?.state}`);
    assert.ok(race.seedRevealed && race.seed && race.seed.length === 32);
    const outcome = deriveRaceOutcome(race.seed);
    assert.equal(race.winningHorse, outcome.winner, 'the view winner is the post-sprint winner');
    assert.equal(race.deadHeat, outcome.deadHeat);
    assert.ok(race.perHorseLamports[0] >= betAmount, 'player stake must be in the horse-0 pool');

    // The revealed seed must replay the exact race the UI would show.
    assert.equal(simulateRace(race.seed).winner, race.winningHorse);

    const jackpotBefore = expectedJackpot;
    await adapter.completeRace(raceId);
    race = await adapter.fetchRace(raceId);
    assert.ok(race && race.state === 'Settled');
    const winner = race.winningHorse;
    assert.ok(winner !== null, 'a settled race must have a winner');
    const winnerPool = race.perHorseLamports[winner];
    if (winnerPool === 0) {
      // Settlement v2: nobody backed the winner → NO refund; the whole
      // pot rolls into the Golden Jackpot and stays there.
      rollovers++;
      expectedJackpot += race.totalPotLamports;
      assert.equal(race.jackpotAddedLamports, 0, 'a rolled race adds no jackpot to itself');
    } else {
      // A backed race drains the whole jackpot into its distributable pot.
      assert.equal(
        race.jackpotAddedLamports,
        jackpotBefore,
        'a backed race must record the full jackpot fold-in',
      );
      expectedJackpot = 0;
      if (winner === 0) {
        wins++;
        expectedBalance += Math.floor(
          (betAmount * (race.totalPotLamports + jackpotBefore)) / winnerPool,
        );
      }
    }
    assert.equal(
      await adapter.fetchJackpotLamports!(),
      expectedJackpot,
      `race ${raceId}: jackpot balance must be exact`,
    );
    assert.equal(
      await adapter.getBalanceLamports(),
      expectedBalance,
      `race ${raceId}: balance accounting must be exact`,
    );
  }
  assert.ok(wins > 0, 'expected at least one winning race in the loop');
  console.log(
    `ok 3 · demo loop: ${racesRun} race(s) end-to-end, win payout exact, ${rollovers} rollover(s) into the jackpot`,
  );
}

// ---------------------------------------------------------- 4) global loop + form guide
{
  // Two worlds over ONE storage: jackpot + history must persist across
  // instances, exactly like balances do.
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
  };
  const world = new DemoWorld({
    flowEnabled: false,
    globalLoop: true,
    intermissionSecs: 0.3,
    storage,
  });
  const adapter = new DemoAdapter({ world });
  await adapter.connectWallet();
  await adapter.startRace(1, 1);
  await adapter.placeBet(1, 2, 100_000_000);
  await new Promise((r) => setTimeout(r, 1200));
  let race = await adapter.fetchRace(1);
  assert.ok(race && race.state === 'Locked');
  await adapter.completeRace(1);

  // The keeper opens the next race on its own — nobody clicks anything.
  let current = await adapter.fetchCurrentRace();
  const deadline = Date.now() + 4000;
  while ((!current || current.raceId !== 2 || current.state !== 'Betting') && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    current = await adapter.fetchCurrentRace();
  }
  assert.ok(
    current && current.raceId === 2 && current.state === 'Betting',
    `the global loop must auto-open race 2, got ${current?.raceId}/${current?.state}`,
  );

  // The FORM GUIDE is built from that one real race — and only that race.
  const guide = await adapter.fetchFormGuide!();
  assert.equal(guide.totalRaces, 1);
  assert.equal(guide.history.length, 1);
  assert.equal(guide.history[0].raceId, 1);
  assert.equal(guide.history[0].winner, race.winningHorse);
  const totalStarts = guide.horses.reduce((s, h) => s + h.starts, 0);
  assert.equal(totalStarts, 8, 'one race = one start per horse');
  const totalWins = guide.horses.reduce((s, h) => s + h.wins, 0);
  assert.equal(totalWins, 1, 'exactly one winner per race');
  for (const h of guide.horses) {
    assert.ok(h.lastFive.length === 1, 'one race = one form figure per horse');
    // Thin data stays honest: no pattern claims off a single race.
    assert.ok(
      h.note === null || h.note.startsWith('Still collecting'),
      `no fabricated pattern off one race (got: ${h.note})`,
    );
  }

  // Persistence: a second world over the same storage sees the same
  // jackpot and the same history.
  const world2 = new DemoWorld({ flowEnabled: false, storage });
  assert.equal(world2.getJackpotLamports(), world.getJackpotLamports());
  assert.equal(world2.historyRecords().length, 1);

  // An empty guide is honestly empty — no invented form anywhere.
  const empty = buildFormGuide([], 'demo');
  assert.equal(empty.totalRaces, 0);
  assert.ok(empty.horses.every((h) => h.starts === 0 && h.note === null));
  console.log('ok 4 · global loop auto-opens race 2; form guide is real, thin-data-honest, persisted');
}

// ------------------------------------------------- 5) Step 20: COLLECT ledger
{
  // The human player's adapter opts into MANUAL claims: a win is NOT
  // banked at settle — it waits in the pending ledger (persisted)
  // until claimPending() takes it, payout + trophy together.
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
  };
  const world = new DemoWorld({ flowEnabled: false, storage });
  const adapter = new DemoAdapter({ world, manualClaims: true });
  await adapter.connectWallet();
  const startBalance = await adapter.getBalanceLamports();
  const betAmount = 100_000_000;
  let claimChecked = false;

  for (let raceId = 1; raceId <= 40 && !claimChecked; raceId++) {
    await adapter.startRace(raceId, 1);
    await adapter.placeBet(raceId, 0, betAmount);
    await new Promise((r) => setTimeout(r, 1100));
    let race = await adapter.fetchRace(raceId);
    assert.ok(race && race.state === 'Locked');
    const winner = race.winningHorse;
    assert.ok(winner !== null);
    const winnerPool = race.perHorseLamports[winner];
    await adapter.completeRace(raceId);
    race = await adapter.fetchRace(raceId);
    assert.ok(race && race.state === 'Settled');
    if (winner !== 0 || winnerPool === 0) {
      // Not our win (or a rollover): nothing may be pending for us,
      // and the stake is simply gone.
      assert.equal((await adapter.fetchPendingClaims!()).length, 0);
      continue;
    }
    // Our win: the balance must NOT have moved since the stake left…
    const expectedPayout = Math.floor(
      (betAmount * (race.totalPotLamports + race.jackpotAddedLamports)) / winnerPool,
    );
    assert.equal(
      await adapter.getBalanceLamports(),
      startBalance - betAmount * raceId,
      'a manual-claims win must wait at the counter, not bank itself',
    );
    // …the pending ledger holds the exact payout…
    const pending = await adapter.fetchPendingClaims!();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].raceId, raceId);
    assert.equal(pending[0].payoutLamports, expectedPayout);
    assert.equal(pending[0].trophy, true);
    // …it survives a fresh world over the same storage (reload)…
    const world2 = new DemoWorld({ flowEnabled: false, storage });
    const adapter2 = new DemoAdapter({ world: world2, manualClaims: true });
    assert.equal((await adapter2.fetchPendingClaims!()).length, 1);
    // …and collecting banks it exactly, trophy included, once.
    const res = await adapter.claimPending!();
    assert.equal(res.claimedLamports, expectedPayout);
    assert.equal(res.trophies, 1);
    assert.deepEqual(res.raceIds, [raceId]);
    assert.equal(
      await adapter.getBalanceLamports(),
      startBalance - betAmount * raceId + expectedPayout,
    );
    assert.equal((await adapter.fetchPendingClaims!()).length, 0);
    const again = await adapter.claimPending!();
    assert.equal(again.claimedLamports, 0, 'a second collect finds an empty counter');
    claimChecked = true;
  }
  assert.ok(claimChecked, 'expected a winnable race within the cap');
  console.log('ok 5 · Step 20 COLLECT ledger: win waits, persists across worlds, collects exactly once');
}

console.log('SMOKE PASSED');
