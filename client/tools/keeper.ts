/**
 * DEVNET KEEPER — drives the GLOBAL SHARED RACE loop on the deployed
 * dead_heat program: one race at a time, back-to-back, forever, so
 * every visitor to the demo bets into the same live pot.
 *
 *   npm run keeper            (after the program is deployed)
 *
 * Per race it performs the operator flow the program was proven with
 * (Steps 3–7 + 12A, MagicSVM suite):
 *   initialize_race(window) → delegate_race → lock_race at window end
 *   (operator-signed; fires the VRF request) → wait for the seed
 *   reveal → undelegate_race (bets home to base) → settle_race with
 *   the Jackpot PDA + every Bet PDA (settlement v2: the Golden
 *   Jackpot folds into a backed race, or an unbacked pot rolls
 *   into it).
 *
 * DEPLOY NOTE (2026-11-25): the original design locked races via the
 * crank (schedule_lock_race). The live devnet validator (core 2.0.4)
 * rejects signer-carrying scheduled instructions outright —
 * simulation log: "Crank ERR: scheduled crank instructions cannot
 * include signer accounts" — and crank_lock_race requires the crank
 * signer as a Signer, so the crank path cannot run on the live
 * validator with the pinned SDK (0.16.2). lock_race performs the
 * identical lock transition + VRF request and is operator-signed, so
 * the keeper (always online by design) drives the lock itself. It
 * waits out the full betting window first: lock_transition has no
 * clock check, so the keeper is the clock — betting is never cut
 * short.
 *
 * DEPLOY NOTE 2 (2026-11-25) — window sequencing: the window runs in
 * two phases, exactly as the proven MagicSVM suite orders it.
 * open_bet validates the Race as an Anchor Account<> on the BASE
 * layer, so it cannot run once the race is delegated (owner becomes
 * the delegation program — AccountOwnedByWrongProgram). The race
 * therefore stays on base for the opens phase (window minus
 * DH_APPLY_PHASE_SECS, default 30s) while bettors open + delegate
 * their bets; the keeper then delegates the race, and bettors apply
 * their bets inside the ER during the apply phase (the client polls
 * for the race to appear on the ER). Only then does the keeper lock.
 * settle_race is called with exactly the applied bets (it validates
 * count == bets_applied and applied == true for each).
 * And once, at startup: init_jackpot if the singleton does not exist
 * (settle_race requires it).
 *
 * The keeper signs with the operator keypair (builder-keypair.json in
 * the repo root) — the same wallet that deploys the program. It is NOT the player's wallet; players keep
 * their own keys and claim their own payouts (claim_payout) and
 * trophies (claim_trophy) from the client.
 *
 * ACTIVATION (post-deploy only — until then the program does not exist
 * on devnet and every call fails at the RPC, by design):
 *   1. Deploy the program (anchor deploy, devnet) and fund the builder
 *      wallet; substitute the real demo origin for YOUR-DEMO-ORIGIN in
 *      the trophy constants first.
 *   2. cd client && npm run keeper
 *   3. Point the client at DEVNET mode — visitors now share the
 *      keeper's current race; the FORM GUIDE reads the settled Race
 *      accounts the keeper leaves behind.
 *
 * Env knobs: DH_WINDOW_SECS (default 60) · DH_START_RACE (default:
 * highest existing race id + 1) · DH_RPC / DH_ER_RPC (endpoint
 * overrides) · DH_KEYPAIR (keypair path override).
 */
import { AnchorProvider, BN, Program, type Wallet } from '@coral-xyz/anchor';
import {
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_SLOT_HASHES_PUBKEY,
  SystemProgram,
  Transaction,
  type TransactionSignature,
} from '@solana/web3.js';
import { readFileSync } from 'node:fs';
import {
  BASE_RPC,
  CRANK_PROGRAM_ID,
  DELEGATION_PROGRAM_ID,
  ER_ENDPOINT,
  MAGIC_CONTEXT_ID,
  MAGIC_PROGRAM_ID,
  ORACLE_QUEUE,
  PROGRAM_ID,
  VRF_PROGRAM_ID,
} from '../src/config.ts';
// The IDL is read from disk (not imported) so plain Node can run this
// script with type stripping — JSON imports would need attributes.
const idlJson = JSON.parse(
  readFileSync(new URL('../src/idl/dead_heat.json', import.meta.url), 'utf8'),
) as never;

const WINDOW_SECS = Number(process.env.DH_WINDOW_SECS ?? '60');
const APPLY_PHASE_SECS = Number(process.env.DH_APPLY_PHASE_SECS ?? '30');
const BASE = new Connection(process.env.DH_RPC ?? BASE_RPC, 'confirmed');
const ER = new Connection(process.env.DH_ER_RPC ?? ER_ENDPOINT, 'confirmed');

function loadOperator(): Keypair {
  const path =
    process.env.DH_KEYPAIR ??
    new URL('../../builder-keypair.json', import.meta.url).pathname;
  const secret = JSON.parse(readFileSync(path, 'utf8')) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

const operator = loadOperator();
const wallet: Wallet = {
  publicKey: operator.publicKey,
  signTransaction: async <T extends Transaction>(tx: T): Promise<T> => {
    tx.partialSign(operator);
    return tx;
  },
  signAllTransactions: async <T extends Transaction>(txs: T[]): Promise<T[]> => {
    for (const tx of txs) tx.partialSign(operator);
    return txs;
  },
} as Wallet;

function program(conn: Connection): Program {
  return new Program(idlJson, new AnchorProvider(conn, wallet, { commitment: 'confirmed' }));
}

// ------------------------------------------------------------ PDAs (mirror the client adapter)
function racePda(raceId: number): PublicKey {
  const le = Buffer.alloc(8);
  le.writeBigUInt64LE(BigInt(raceId));
  return PublicKey.findProgramAddressSync([Buffer.from('race'), le], PROGRAM_ID)[0];
}
function jackpotPda(): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('jackpot')], PROGRAM_ID)[0];
}
function bufferPda(account: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('buffer'), account.toBuffer()], PROGRAM_ID)[0];
}
function delegationRecordPda(account: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('delegation'), account.toBuffer()],
    DELEGATION_PROGRAM_ID,
  )[0];
}
function delegationMetadataPda(account: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('delegation-metadata'), account.toBuffer()],
    DELEGATION_PROGRAM_ID,
  )[0];
}
function programIdentityPda(): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('identity')], PROGRAM_ID)[0];
}
function crankSignerPda(authority: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('crank-executor'), authority.toBuffer()],
    CRANK_PROGRAM_ID,
  )[0];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (msg: string) => console.log(`[keeper ${new Date().toISOString()}] ${msg}`);

// Anchor's confirm path rides the RPC websocket; where the WS is
// unreachable the transaction still lands but the confirm throws a
// 30s timeout error. On-chain state — read over plain HTTP — is the
// source of truth: fire the send, then poll for the expected
// post-state. The send error is surfaced only if the state never
// advances, so genuine failures (bad simulation, program errors)
// still abort the race for the retry loop.
async function sendAndVerify(
  send: () => Promise<unknown>,
  verify: () => Promise<boolean>,
  label: string,
): Promise<void> {
  let sendErr: unknown = null;
  let sendSettled = false;
  void send()
    .then(() => {
      sendSettled = true;
    })
    .catch((e) => {
      sendErr = e;
      sendSettled = true;
    });
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (await verify()) return;
    if (sendSettled && sendErr) {
      await sleep(3_000);
      if (await verify()) return;
      throw sendErr;
    }
    await sleep(2_000);
  }
  throw new Error(`${label}: expected state not reached within 120s`);
}

// ------------------------------------------------------------ phases
async function ensureJackpot(): Promise<void> {
  const base = program(BASE);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const acc: any = await (base.account as any).jackpot.fetchNullable(jackpotPda());
  if (acc) {
    log(`jackpot exists — balance ${(acc.amount.toNumber() / 1e9).toFixed(3)} SOL`);
    return;
  }
  const sig: TransactionSignature = await base.methods
    .initJackpot()
    .accounts({ jackpot: jackpotPda(), authority: operator.publicKey, systemProgram: SystemProgram.programId })
    .rpc();
  log(`jackpot initialized (${sig.slice(0, 12)}…)`);
}

async function nextRaceId(): Promise<number> {
  if (process.env.DH_START_RACE) return Number(process.env.DH_START_RACE);
  const base = program(BASE);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const races: any[] = await (base.account as any).race.all();
  let max = 0;
  for (const r of races) max = Math.max(max, r.account.raceId.toNumber());
  return max + 1;
}

async function runRace(raceId: number): Promise<void> {
  const base = program(BASE);
  const er = program(ER);
  const race = racePda(raceId);
  const me = operator.publicKey;

  // 0) settled in a previous keeper life — nothing left to do.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const existing: any = await (base.account as any).race.fetchNullable(race);
  if (existing && 'settled' in existing.state) {
    log(`race ${raceId}: already settled — skipping`);
    return;
  }

  // 1) initialize (skip if the account already exists — a restarted
  //    keeper resumes the race it left behind).
  if (!existing) {
    await sendAndVerify(
      () =>
        base.methods
          .initializeRace(new BN(raceId), new BN(WINDOW_SECS))
          .accounts({ race, authority: me, systemProgram: SystemProgram.programId })
          .rpc(),
      async () => !!(await (base.account as any).race.fetchNullable(race)),
      `race ${raceId} initialize`,
    );
    log(`race ${raceId}: initialized with a ${WINDOW_SECS}s window`);
  } else {
    log(`race ${raceId}: already exists — resuming`);
  }

  // 1b) opens phase — the race stays on base until APPLY_PHASE_SECS
  //     before the window closes so bettors can open_bet (deploy
  //     note 2). The deadline comes from the race's own closesAt.
  {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const baseAcc: any = await (base.account as any).race.fetchNullable(race);
    if (baseAcc && 'betting' in baseAcc.state) {
      const delegateAt = baseAcc.bettingClosesAt.toNumber() - APPLY_PHASE_SECS;
      while (Math.floor(Date.now() / 1000) < delegateAt) {
        await sleep(3_000);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const cur: any = await (base.account as any).race.fetchNullable(race);
        if (!cur || !('betting' in cur.state)) break;
      }
    }
  }

  // 2) delegate into the ER (skip if already delegated).
  const info = await BASE.getAccountInfo(race);
  const delegated = !!info && info.owner.equals(DELEGATION_PROGRAM_ID);
  if (!delegated) {
    await sendAndVerify(
      () =>
        base.methods
          .delegateRace(new BN(raceId))
          .accounts({
            payer: me,
            bufferPda: bufferPda(race),
            delegationRecordPda: delegationRecordPda(race),
            delegationMetadataPda: delegationMetadataPda(race),
            pda: race,
            ownerProgram: PROGRAM_ID,
            delegationProgram: DELEGATION_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
          })
          .rpc(),
      async () => {
        const i = await BASE.getAccountInfo(race);
        return !!i && i.owner.equals(DELEGATION_PROGRAM_ID);
      },
      `race ${raceId} delegate`,
    );
    log(`race ${raceId}: delegated into the Ephemeral Rollup`);
  }

  // 3) lock at window end via the operator-signed lock_race (see the
  //    deploy note in the file header for why the crank is not used).
  //    lock_transition performs no clock check, so wait out the full
  //    window here before calling it.
  for (;;) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const acc: any = await (er.account as any).race.fetchNullable(race);
    if (!acc) throw new Error(`race ${raceId}: missing on the ER after delegation`);
    if (acc.seedRevealed || 'locked' in acc.state || 'settled' in acc.state) break;
    const closesAt = acc.bettingClosesAt.toNumber();
    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec < closesAt) {
      await sleep(Math.min((closesAt - nowSec) * 1000 + 500, 15_000));
      continue;
    }
    await sendAndVerify(
      () =>
        er.methods
          .lockRace(new BN(raceId))
          .accounts({
            payer: me,
            race,
            oracleQueue: ORACLE_QUEUE,
            programIdentity: programIdentityPda(),
            vrfProgram: VRF_PROGRAM_ID,
            slotHashes: SYSVAR_SLOT_HASHES_PUBKEY,
            systemProgram: SystemProgram.programId,
          })
          .rpc(),
      async () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const a: any = await (er.account as any).race.fetchNullable(race);
        return !!a && (!('betting' in a.state) || a.seedRevealed);
      },
      `race ${raceId} lock`,
    );
    log(`race ${raceId}: locked — VRF request fired`);
  }

  // 4) wait for the VRF callback to reveal the seed.
  const deadline = Date.now() + (WINDOW_SECS + 240) * 1000;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let acc: any = null;
  while (Date.now() < deadline) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    acc = await (er.account as any).race.fetchNullable(race);
    if (acc && acc.seedRevealed) break;
    await sleep(3000);
  }
  if (!acc || !acc.seedRevealed) {
    throw new Error(`race ${raceId}: seed not revealed before the deadline`);
  }
  log(
    `race ${raceId}: seed revealed — winner #${acc.winningHorse + 1}` +
      `${acc.deadHeat ? ` (DEAD HEAT vs #${acc.tiedRival + 1}, settled by the sprint)` : ''}, ` +
      `pot ${(acc.totalPot.toNumber() / 1e9).toFixed(3)} SOL`,
  );

  // 5) bring the race + its bets home to the base layer.
  //    DEPLOY NOTE 3 (learned live on race 34): the MagicBlock commit
  //    intent caps at 64 account locks (~8 locks per account), so one
  //    undelegate_race call can carry the race + at most 4 bets
  //    (race + 8 bets = 79 locks → "ScheduleCommit ERR: account locks
  //    exceed limit 64"). Undelegate in batches of ≤4 bets: the race
  //    rides in the first call; for later batches the race is
  //    re-delegated first — with NO explicit validator, so it lands
  //    on the default validator like the bets (an explicit-validator
  //    re-delegation strands the race on that validator's rollup) —
  //    and undelegate_race runs again. The loop re-reads ownership
  //    every pass, so a keeper restart mid-undelegate resumes safely.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const betAccs: any[] = await (er.account as any).bet.all([
    { memcmp: { offset: 8, bytes: race.toBase58() } },
  ]);
  const betPdas = betAccs.map((b) => b.publicKey as PublicKey);
  const isHome = async (pk: PublicKey) => {
    const i = await BASE.getAccountInfo(pk);
    return !!i && i.owner.equals(PROGRAM_ID);
  };
  for (;;) {
    const pending: PublicKey[] = [];
    for (const b of betPdas) if (!(await isHome(b))) pending.push(b);
    const raceHome = await isHome(race);
    if (raceHome && pending.length === 0) break;
    if (raceHome) {
      await sendAndVerify(
        () =>
          base.methods
            .delegateRace(new BN(raceId))
            .accounts({
              payer: me,
              bufferPda: bufferPda(race),
              delegationRecordPda: delegationRecordPda(race),
              delegationMetadataPda: delegationMetadataPda(race),
              pda: race,
              ownerProgram: PROGRAM_ID,
              delegationProgram: DELEGATION_PROGRAM_ID,
              systemProgram: SystemProgram.programId,
            })
            .rpc(),
        async () => {
          const i = await BASE.getAccountInfo(race);
          return !!i && i.owner.equals(DELEGATION_PROGRAM_ID);
        },
        `race ${raceId} re-delegate (undelegate batch)`,
      );
      // The freshly delegated race needs ~60s before the validator
      // activates it as writable; give the undelegate a head start.
      await sleep(45_000);
      continue;
    }
    const batch = pending.slice(0, 4);
    await sendAndVerify(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      () =>
        (er.methods.undelegateRace(new BN(raceId)) as any)
          .accounts({ payer: me, race, magicProgram: MAGIC_PROGRAM_ID, magicContext: MAGIC_CONTEXT_ID })
          .remainingAccounts(batch.map((pubkey) => ({ pubkey, isWritable: true, isSigner: false })))
          .rpc(),
      async () =>
        (await isHome(race)) && (await Promise.all(batch.map(isHome))).every(Boolean),
      `race ${raceId} undelegate batch (${batch.length} bets, ${pending.length} pending)`,
    );
  }
  log(`race ${raceId}: undelegated (${betPdas.length} bets)`);

  // 6) settle on base — settlement v2 with the Jackpot PDA.
  //    settle_race validates that the remaining accounts are EXACTLY
  //    the applied bets (count == bets_applied, each applied) —
  //    re-read the bets on base now that they are home and filter.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const baseBets: any[] = await (base.account as any).bet.all([
    { memcmp: { offset: 8, bytes: race.toBase58() } },
  ]);
  const appliedPdas = baseBets
    .filter((b) => b.account.applied)
    .map((b) => b.publicKey as PublicKey);
  await sendAndVerify(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    () =>
      (base.methods.settleRace(new BN(raceId)) as any)
        .accounts({ race, jackpot: jackpotPda(), payer: me })
        .remainingAccounts(appliedPdas.map((pubkey) => ({ pubkey, isWritable: true, isSigner: false })))
        .rpc(),
    async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const a: any = await (base.account as any).race.fetchNullable(race);
      return !!a && 'settled' in a.state;
    },
    `race ${raceId} settle`,
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const settled: any = await (base.account as any).race.fetch(race);
  log(
    `race ${raceId}: SETTLED — winner #${settled.winningHorse + 1}, ` +
      `jackpot_added ${(settled.jackpotAdded.toNumber() / 1e9).toFixed(3)} SOL. ` +
      `Winners now claim_payout / claim_trophy from their own wallets.`,
  );
}

// ------------------------------------------------------------ main loop
async function main(): Promise<void> {
  log(`operator ${operator.publicKey.toBase58()} · program ${PROGRAM_ID.toBase58()}`);
  log(`window ${WINDOW_SECS}s · base ${BASE.rpcEndpoint} · ER ${ER.rpcEndpoint}`);
  await ensureJackpot();
  let raceId = await nextRaceId();
  log(`starting the global loop at race ${raceId}`);
  for (;;) {
    try {
      await runRace(raceId);
      raceId += 1;
    } catch (e) {
      // Never let one bad race kill the festival: log, breathe, retry
      // the SAME race id (every phase above is resume-safe).
      log(`race ${raceId}: ERROR — ${(e as Error).message} — retrying in 10s`);
      await sleep(10_000);
    }
  }
}

void main();
